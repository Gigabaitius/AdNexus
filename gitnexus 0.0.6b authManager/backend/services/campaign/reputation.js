const { database } = require('../../config/database');
const { NotFoundError, ValidationError, AuthorizationError } = require('../../utils/errors');
const { today, tables, visible, conflict, lockReviewPair } = require('./bookingScope');
const { activeReviewer, lockReviewer } = require('../user/reviewerAccess');

const since = `${today}-364`;
// A complaint alone cannot suppress a published review.
const published = "released AND moderation IN ('normal','approved','reported')";

// One query per page. Only the public comment and scores leave the aggregate.
async function summaries(ids, platform) {
  if (!ids.length) return new Map();
  const key = platform ? 'platform_id' : 'advertiser';
  const columns = platform ? `
      count(fulfilled)::int AS completed_total, count(*) FILTER (WHERE fulfilled)::int AS completed,
      count(on_time_proof)::int AS proof_total, count(*) FILTER (WHERE on_time_proof)::int AS proof,
      count(*) FILTER (WHERE publisher_failure)::int AS failures` : `
      count(on_time_material)::int AS material_total, count(*) FILTER (WHERE on_time_material)::int AS material,
      sum(decision_count)::int AS decision_total, sum(timely_decisions)::int AS decision,
      count(*) FILTER (WHERE advertiser_failure)::int AS failures`;
  const rows = await database.all(`WITH wanted AS (SELECT DISTINCT unnest($1::int[]) AS subject),
    facts AS (
      SELECT ${key} AS subject, ${columns}
      FROM placement_facts
      WHERE ${key}=ANY($1) AND ${platform ? 'same_listing AND' : ''}
        final_day BETWEEN ${since} AND ${today}
      GROUP BY 1
    ), ranked AS (
      SELECT ${key} AS subject, score, owner_score, body,
        row_number() OVER (PARTITION BY ${key} ORDER BY submitted_at DESC,id DESC) AS position
      FROM feedback_visibility
      WHERE ${key}=ANY($1) AND ${published}
        AND author_id=${platform ? 'advertiser AND same_listing' : 'publisher'}
    ), reviews AS (
      SELECT subject, round(avg(score),2)::float8 AS rating, round(avg(owner_score),2)::float8 AS owner_rating,
        count(*)::int AS count, json_agg(json_build_object('score',score,'owner_score',owner_score,'body',body)
          ORDER BY position) FILTER (WHERE position<=5) AS latest
      FROM ranked GROUP BY subject
    )
    SELECT w.subject, rating, owner_rating, coalesce(count,0) AS count, coalesce(latest,'[]') AS latest,
      to_char(${since},'YYYY-MM-DD') AS since, to_char(${today},'YYYY-MM-DD') AS until,
      coalesce(to_jsonb(f)-'subject','{}') AS facts
    FROM wanted w LEFT JOIN reviews USING(subject) LEFT JOIN facts f USING(subject)`, [ids]);
  return new Map(rows.map(({subject,...summary}) => [subject,summary]));
}

async function attachPlatforms(items) {
  const values = await summaries(items.map(item => item.id), true);
  for (const item of items) {
    item.reputation = values.get(item.id);
    const {rating,count} = item.reputation;
    Object.assign(item.metrics, {rating, reviews_count:count});
  }
}

async function attachAdvertisers(items) {
  const values = await summaries(items.map(item => item.reputation_user_id), false);
  for (const item of items) {
    item.advertiser_reputation = values.get(item.reputation_user_id);
    delete item.reputation_user_id;
  }
}

// A removed or transferred listing cannot receive new feedback. The original
// participants still need to see and contest reviews from their own booking.
async function outcome(user, id, includeArchive=false) {
  const row = await database.get(`SELECT advertiser, publisher, advertiser=$1 AS buyer, NOT same_listing AS archived,
    to_char(review_until,'YYYY-MM-DD') AS deadline,
    (clock_timestamp() AT TIME ZONE 'UTC')::date<=review_until AS active
    FROM reputation_outcomes WHERE booking_id=$2 AND $1 IN (advertiser,publisher)
      AND reviewable AND (same_listing OR $3)`, [user,id,includeArchive]);
  if (!row) throw new NotFoundError('No eligible placement');
  return row;
}

const noAction = action => `NOT EXISTS (SELECT FROM feedback_actions a WHERE a.feedback_id=f.id
  AND a.action='${action}')`;

async function read(user, id) {
  const {buyer,deadline,active,archived} = await outcome(user,id,true);
  const rows = await database.all(`SELECT id, revision, score, owner_score, body, moderation,
    author_id=$2 AS mine, released,
    CASE WHEN author_id=$2 AND moderation IN ('hidden','appeal') THEN (
      SELECT reason FROM feedback_actions a WHERE a.feedback_id=f.id AND a.action='hidden'
      ORDER BY a.revision DESC LIMIT 1) END AS removal_reason,
    moderation='hidden' AND ${noAction('appeal')} AS can_appeal,
    moderation IN ('normal','approved') AND ${noAction('reported')} AS can_report
    FROM feedback_visibility f WHERE booking_id=$1 AND (author_id=$2 OR (${published}))`,
  [id,user]);
  const own = rows.find(row => row.mine);
  const received = rows.find(row => !row.mine);
  return {buyer, deadline, archived, can_submit:!archived && active && !own, own, received};
}

// Count placements, including those with no feedback. A future acceptance
// on the same UTC day must never change how we screen an earlier one.
// Simultaneous decisions (e.g. expiry of appeals) tie-break by booking ID.
const requiredPriorPlacements = 2;
const previous = `FROM reputation_outcomes prior
  WHERE prior.reviewable AND prior.ad_format=o.ad_format
    AND (prior.advertiser,prior.publisher) IN ((o.advertiser,o.publisher),(o.publisher,o.advertiser))
    AND prior.final_day BETWEEN o.final_day-6 AND o.final_day
    AND (prior.final_at,prior.booking_id)<(o.final_at,o.booking_id)`;

async function submit(user, id, {score,owner_score,body}) {
  await database.withTransaction(async () => {
    const lock = await database.get(`SELECT c.user_id AS advertiser, r.recipient_id AS publisher
      ${tables} WHERE ${visible} AND b.id=$2
      FOR UPDATE OF c,p,b`,[user,id]);
    if (!lock) throw new NotFoundError('Booking not found');
    await lockReviewPair(lock);
    const {buyer,active} = await outcome(user,id);
    if (!active) throw conflict('Review period has ended');
    if (buyer !== (owner_score !== undefined)) {
      throw new ValidationError('Only advertisers must rate the owner');
    }
    // Stop looking as soon as the second earlier placement is found.
    const result = await database.get(`INSERT INTO placement_feedback
      (booking_id,author_id,score,owner_score,body,moderation)
      SELECT o.booking_id,$2,$3,$4,$5,CASE WHEN EXISTS (
        SELECT 1 ${previous} OFFSET ${requiredPriorPlacements-1})
        THEN 'held' ELSE 'normal' END FROM reputation_outcomes o WHERE o.booking_id=$1
      ON CONFLICT (booking_id,author_id) DO NOTHING RETURNING id`,[id,user,score,owner_score,body]);
    if (!result) throw conflict('You have already reviewed this placement');
  });
  return read(user,id);
}

// Moderators cannot handle their own placements. An appeal requires a second reviewer.
const independent = `campaign_outsider((SELECT campaign_id FROM campaign_platforms WHERE id=f.booking_id),$1) AND (f.moderation<>'appeal' OR NOT EXISTS
  (SELECT FROM feedback_actions a WHERE a.feedback_id=f.id AND a.action='hidden' AND a.actor_id=$1))`;
const pending = `f.released AND f.moderation IN ('held','reported','appeal') AND ${independent}`;

async function queue(user,page) {
  const limit = 10;
  const rows = await database.all(`SELECT f.id,f.revision,f.score,f.owner_score,f.body,f.moderation,
    count(*) OVER()::int AS total,
    (SELECT json_build_object('placements',count(*)+1,
        'reversed',count(*) FILTER (WHERE prior.advertiser=o.publisher))
      ${previous} HAVING count(*)>=${requiredPriorPlacements} OR f.moderation='held') AS repeat,
    (SELECT json_agg(json_build_object('action',a.action,'reason',a.reason) ORDER BY a.revision)
      FROM feedback_actions a WHERE a.feedback_id=f.id) AS history
    FROM feedback_visibility f JOIN reputation_outcomes o USING (booking_id)
    WHERE ${pending} AND EXISTS (SELECT FROM users u WHERE u.id=$1 AND ${activeReviewer})
    ORDER BY f.id LIMIT $2 OFFSET $3`,
  [user,limit,(page-1)*limit]);
  const total = rows[0]?.total || 0;
  return {data:rows.map(({total,...item}) => item),pagination:{page,limit,total,totalPages:Math.ceil(total/limit)}};
}

async function act(user,id,{action,revision,reason},reviewer=false) {
  return database.withTransaction(async () => {
    if (reviewer) {
      // The HTTP role check may predate a wait on this feedback row.
      await database.get(`SELECT c.id FROM placement_feedback f JOIN campaign_platforms b ON b.id=f.booking_id
        JOIN campaigns c ON c.id=b.campaign_id WHERE f.id=$1 FOR UPDATE OF c,f`,[id]);
      await lockReviewer(user);
    }
    const item = await database.get(`SELECT f.revision,f.author_id,f.moderation,
      ${pending} AS eligible, $1 IN (f.advertiser,f.publisher) AS participant,
      (${published}) AND ${noAction('reported')} AS reportable,
      f.moderation='hidden' AND ${noAction('appeal')} AS appealable
      FROM feedback_visibility f WHERE f.id=$2 AND f.released`,[user,id]);
    if (!item || !(reviewer ? item.eligible : item.participant)) throw new NotFoundError('Review unavailable');
    if (revision !== item.revision) throw conflict('Review changed. Refresh first.');
    const allowed = reviewer ? ['hidden','approved'].includes(action) :
      (action==='reported' && item.author_id!==user && item.reportable) ||
      (action==='appeal' && item.author_id===user && item.appealable);
    if (!allowed) throw new AuthorizationError('Action unavailable');
    const updated = await database.get(`UPDATE placement_feedback SET moderation=$2,revision=revision+1
      WHERE id=$1 AND revision=$3 RETURNING revision`,[id,action,revision]);
    if (!updated) throw conflict('Review changed. Refresh first.');
    await database.run(`INSERT INTO feedback_actions(feedback_id,revision,actor_id,action,reason)
      VALUES ($1,$2,$3,$4,$5)`,[id,updated.revision,user,action,reason]);
    return updated;
  });
}

module.exports = { published, since, attachPlatforms, attachAdvertisers, read, submit, queue, act };
