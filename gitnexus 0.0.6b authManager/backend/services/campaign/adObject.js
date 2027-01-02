const { database } = require('../../config/database');
const { requireVerified } = require('../user/accountAccess');
const { NotFoundError } = require('../../utils/errors');
const { conflict } = require('./bookingScope');
const { eligible, checkReviewer, hold } = require('./adReviewScope');
const domain = require('./adDomain');
const notifications = require('../notification/notificationService');

// Explicit allowlist for both participants. Evidence and moderator comments stay private.
const snapshot = `(SELECT json_build_object('version', a.version, 'kind', a.kind, 'name', a.name,
  'offer', a.offer, 'destination', a.destination, 'represented_by', a.represented_by,
  'principal', a.principal, 'reviewed_at', a.reviewed_at, 'checks', a.review_checks, 'page_review', ${hold('a.campaign_id','a.version')})
  FROM campaign_ad_objects a WHERE a.campaign_id = r.campaign_id
  AND a.version = r.object_version AND a.status = 'approved')`;

const latest = `(SELECT json_build_object('campaign_id', o.campaign_id, 'version', o.version,
  'kind', o.kind, 'name', o.name, 'offer', o.offer, 'destination', o.destination,
  'represented_by', o.represented_by, 'principal', o.principal,
  'status', CASE WHEN campaigns.settled_at IS NOT NULL AND o.status IN ('pending','unavailable')
                 THEN 'withdrawn' ELSE o.status END,
  'comment', o.comment, 'reviewed_at', o.reviewed_at, 'checks', o.review_checks, 'submitted_at', o.submitted_at,
  'retry_at', CASE WHEN campaigns.settled_at IS NULL THEN o.retry_at END,
  'page_review', ${hold('o.campaign_id','o.version')})
  FROM campaign_ad_objects o
  WHERE o.campaign_id = campaigns.id ORDER BY o.version DESC LIMIT 1)`;

async function submit(user, id, input) {
  return database.withTransaction(async () => {
    const draft = await database.get(`SELECT id,status,settled_at,end_date<(now() AT TIME ZONE 'UTC')::date AS expired
      FROM campaigns WHERE id = $1 AND user_id = $2
      AND planning_only AND deleted_at IS NULL FOR UPDATE`, [id, user]);
    if (!draft) throw new NotFoundError('Campaign not found');
    if (draft.settled_at || draft.status==='closing' || draft.expired) {
      throw conflict('The campaign is no longer accepting new advertising objects.');
    }
    await requireVerified(user);
    const previous = await database.get(`SELECT version, status FROM campaign_ad_objects
      WHERE campaign_id = $1 ORDER BY version DESC LIMIT 1`, [id]);
    if (previous?.status === 'pending' || (previous?.version ?? 0) !== input.previous_version) {
      throw conflict('Object changed or already pending. Refresh the campaign.');
    }
    await database.run(`DELETE FROM ad_domain_proofs WHERE campaign_id=$1`, [id]);
    const { kind, name, offer, destination, represented_by, principal, evidence } = input;
    return database.get(`INSERT INTO campaign_ad_objects
      (campaign_id, version, kind, name, offer, destination, represented_by, principal, evidence)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      RETURNING campaign_id, version, kind, name, offer, destination, represented_by, principal, status, submitted_at`,
    [id, input.previous_version + 1, kind, name, offer, destination, represented_by, principal, evidence]);
  });
}

// Call under the same campaign lock as submit(), before any request is written.
async function approved(id, version) {
  const row = await database.get(`SELECT version, status, ${hold('o.campaign_id','o.version')} AS page_review
    FROM campaign_ad_objects o WHERE campaign_id = $1 ORDER BY version DESC LIMIT 1`, [id]);
  if (row?.status !== 'approved' || row.version !== version) {
    throw conflict('Select the latest approved advertising object before sending.');
  }
  if (row.page_review) throw conflict('Advertising page flagged. Refresh the campaign to check the review.');
}

const awaitingRecheck = `r.campaign_id=o.campaign_id AND r.object_version=o.version
  AND r.status IN ('accepted','pending') AND r.closed_at IS NULL
  AND (q.status='pending' OR (q.status='unavailable' AND q.retry_at<=now()))`;
const due = `(((o.status = 'pending' OR (o.status = 'unavailable' AND o.retry_at <= now()))
  AND NOT EXISTS (SELECT 1 FROM campaign_ad_objects newer
    WHERE newer.campaign_id = o.campaign_id AND newer.version > o.version))
  OR (o.status='approved' AND EXISTS (SELECT FROM current_order_rechecks q
    JOIN placement_requests r ON r.id=q.request_id WHERE ${awaitingRecheck})))`;

async function queue(user, page) {
  const limit = 10;
  const source = `FROM campaign_ad_objects o JOIN campaigns c ON c.id = o.campaign_id
    JOIN users u ON u.id = c.user_id WHERE ${eligible} AND ${due}`;
  const { total } = await database.get(`SELECT count(*)::int AS total ${source}`, [user]);
  const data = await database.all(`SELECT o.campaign_id,o.version,o.review_round,o.kind,o.name,o.offer,
    o.destination,o.represented_by,o.principal,o.status,o.status='approved' AS recheck,o.comment,o.retry_at,o.submitted_at,
    coalesce(length(o.evidence)>0,false) AS has_evidence,c.title,u.username,c.user_id AS owner_id
    ${source} ORDER BY coalesce(o.retry_at, o.submitted_at), o.campaign_id LIMIT $2 OFFSET $3`,
  [user, limit, (page - 1) * limit]);
  const proofs = await domain.forReview(data);
  for (const [index, item] of data.entries()) {
    item.domain = proofs[index];
    item.domain_verified = item.domain.verified;
    delete item.owner_id;
  }
  return { data, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } };
}

async function lockReview(user, id) {
  const draft = await database.get(`SELECT user_id, title, settled_at FROM campaigns WHERE id = $1
    AND planning_only AND deleted_at IS NULL FOR UPDATE`, [id]);
  if (!draft) throw new NotFoundError('Campaign not found');
  if (draft.settled_at) throw conflict('Campaign is closed');
  await checkReviewer(user, id);
  return draft;
}

async function evidence(user, id, { version, review_round }) {
  return database.withTransaction(async () => {
    await lockReview(user, id);
    const item = await database.get(`SELECT o.evidence FROM campaign_ad_objects o WHERE o.campaign_id=$1
      AND o.version=$2 AND o.review_round=$3 AND length(o.evidence)>0 AND ${due}`, [id, version, review_round]);
    if (!item) throw conflict('Evidence no longer available. Refresh the queue.');
    await database.run(`INSERT INTO ad_evidence_views(campaign_id,version,review_round,reviewer_id)
      VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[id,version,review_round,user]);
    return item;
  });
}

async function decide(user, id, { version, review_round, decision, comment }) {
  return database.withTransaction(async () => {
    const draft = await lockReview(user, id);
    const object = await database.get(`SELECT campaign_id,version,kind,destination,represented_by,status
      FROM campaign_ad_objects o WHERE campaign_id=$1 AND version=$2 AND review_round=$3 AND ${due}`,
    [id,version,review_round]);
    if (!object) throw conflict('Review changed. Refresh the queue before deciding.');
    if (decision === 'approved') {
      const unopened = await database.get(`SELECT 1 FROM campaign_ad_objects o
        WHERE o.campaign_id=$1 AND o.version=$2 AND o.review_round=$3 AND o.represented_by='client'
          AND NOT EXISTS (SELECT FROM ad_evidence_views v WHERE v.campaign_id=o.campaign_id
            AND v.version=o.version AND v.review_round=o.review_round AND v.reviewer_id=$4)`,
      [id,version,review_round,user]);
      if (unopened) throw conflict('Open the current proof of authority before approving this client.');
    }
    const proof = await domain.current(draft.user_id, object);
    const { checked_at } = await database.get('SELECT now() AS checked_at');
    const manual = source => ({ source, checked_at, confirmed: decision === 'approved' ? true : null });
    const checks = {
      domain: { ...proof, checked_at },
      page: manual('manual_page'),
      offer: manual('manual_offer'),
      authority: manual(object.represented_by === 'client' ? 'private_evidence' : 'self_declaration')
    };
    if (object.status === 'approved') {
      // The campaign lock covers arrivals and withdrawals. Advance the round
      // so neither an old form nor an old authority view can be reused.
      const orders = await database.all(`UPDATE ad_order_rechecks x SET status=$3,reviewed_by=$4,
          reviewed_at=now(),review_checks=$6::jsonb,comment=$5,
          retry_at=CASE WHEN $3='unavailable' THEN now()+interval '1 hour' END
        FROM campaign_ad_objects o, current_order_rechecks q JOIN placement_requests r ON r.id=q.request_id
        WHERE o.campaign_id=$1 AND o.version=$2 AND ${awaitingRecheck}
          AND x.request_id=q.request_id AND x.review_round=q.review_round
        RETURNING r.recipient_id,x.request_id,x.status,x.reviewed_at,x.retry_at`,
      [id,version,decision,user,comment,JSON.stringify(checks)]);
      if (!orders.length) throw conflict('Request closed. Refresh the review queue.');
      await database.run(`UPDATE campaign_ad_objects SET review_round=review_round+1
        WHERE campaign_id=$1 AND version=$2`,[id,version]);
      const title = 'Independent order review · ' + decision.replaceAll('_',' ');
      for (const order of orders) {
        await notifications.send(order.recipient_id,'ad_order_review',title,draft.title,'requests/'+order.request_id);
        await notifications.send(draft.user_id,'ad_order_review',title,comment || draft.title,'requests-sent/'+order.request_id);
      }
      const {status,reviewed_at,retry_at} = orders[0];
      return {version,status,reviewed_at,retry_at};
    }
    const result = await database.get(`UPDATE campaign_ad_objects o SET status = $3, reviewed_by = $4,
      reviewed_at = now(), review_checks = $7::jsonb, comment = $5, review_round = review_round + 1,
      retry_at = CASE WHEN $3 = 'unavailable' THEN now() + interval '1 hour' END
      WHERE campaign_id = $1 AND version = $2 AND review_round = $6 AND ${due}
      RETURNING version, status, reviewed_at, retry_at`, [id, version, decision, user, comment, review_round, JSON.stringify(checks)]);
    if (!result) throw conflict('Review changed. Refresh the queue before deciding.');
    await notifications.send(draft.user_id, 'ad_object_review', 'Advertising object ' + decision.replaceAll('_', ' '),
      'Version ' + version + ' · ' + draft.title, 'campaigns');
    return result;
  });
}

module.exports = { snapshot, latest, submit, approved, queue, evidence, decide };
