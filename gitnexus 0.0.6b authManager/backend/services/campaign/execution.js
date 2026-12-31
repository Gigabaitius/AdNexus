const { activeReviewer, lockReviewer } = require('../user/reviewerAccess');
const { database } = require('../../config/database');
const incidentFor = require('./placementIncident');
const { checkChannel } = require('./publicationService');
// A positive recheck also completes the scheduled check for the current day.
const observations = { removed:'issue', republished:'reply', live_again:'checked' };
const sweepIds = require('./sweepIds');
const notifications = require('../notification/notificationService');
const { NotFoundError } = require('../../utils/errors');
const { tables, visible, conflict, reviewPending } = require('./bookingScope');

const labels = {
  material_late: 'Advertiser material missing at deadline',
  review_late: 'Creative approval pending at placement start',
  change_pending: 'Change unresolved at placement start',
  proof_late: 'Publisher proof missing at placement end',
  issue: 'Placement problem reported', reply: 'Response to placement problem',
  escalated: 'Independent review requested', assessment: 'Reviewer assessment received',
  checked: 'Placement checked', unreachable: 'Placement temporarily inaccessible',
  resolved: 'Placement problem resolved'
};

async function notify(row, kind, actor) {
  for (const recipient of [row.advertiser, row.publisher]) {
    if (recipient !== actor) await notifications.send(recipient, 'execution_' + kind, labels[kind],
      'Booking #' + row.booking_id, 'bookings/' + row.booking_id);
  }
}

// Called inside the same transaction as the action that could erase a delay.
async function record(bookingId) {
  const event = await database.get(`INSERT INTO booking_execution_events
      (booking_id, original_start, original_end, kind)
    SELECT booking_id, start_date, end_date, delay FROM booking_execution
    WHERE booking_id = $1 AND delay IS NOT NULL
      AND NOT EXISTS (SELECT FROM booking_disputes WHERE booking_id=$1) ON CONFLICT DO NOTHING RETURNING kind`, [bookingId]);
  if (!event) return;
  const row = await database.get(`SELECT c.user_id AS advertiser, r.recipient_id AS publisher,
    b.id AS booking_id ${tables} WHERE b.id = $1`, [bookingId]);
  await notify(row, event.kind);
}

async function sweep() {
  return sweepIds('SELECT max(id) AS last FROM campaign_platforms',
    (cursor, last, size) => database.all(`SELECT booking_id AS id FROM booking_execution x
      WHERE booking_id > $1 AND booking_id <= $2 AND delay IS NOT NULL
        AND NOT EXISTS (SELECT FROM booking_disputes WHERE booking_id=x.booking_id)
        AND NOT EXISTS (SELECT FROM booking_execution_events e
          WHERE e.booking_id = x.booking_id AND e.original_start = x.start_date AND e.kind = x.delay)
      ORDER BY booking_id LIMIT $3`, [cursor, last, size]),
    ({ id }) => database.withTransaction(async () => {
      if (await database.get('SELECT id FROM campaign_platforms WHERE id = $1 FOR UPDATE SKIP LOCKED', [id])) {
        await record(id);
      }
    }));
}

function actions(row, user) {
  if (row.frozen || row.kind === 'escalated') return [];
  if (['issue','reply'].includes(row.kind)) {
    const allowed = row.kind === 'issue'
      ? (row.actor_id === user ? ['resolved','escalated'] : ['reply','escalated'])
      : (row.actor_id === user ? ['escalated'] : ['resolved','escalated']);
    if (row.in_period && row.incident?.events[0].observation === 'removed') {
      if (allowed.includes('reply') && row.publisher === user && !row.access_lost) allowed.push('republished');
      if (allowed.includes('resolved') && row.advertiser === user) allowed.push('live_again');
    }
    return allowed;
  }
  if (row.status !== 'approved') return [];
  const allowed = ['issue'];
  if (row.confirmed && row.advertiser === user) allowed.push('removed');
  if (row.delay && row.kind !== 'assessment') allowed.push('escalated');
  if (row.check_now && row.advertiser === user) allowed.unshift('checked', 'unreachable');
  return allowed;
}

async function read(user, id, page = 1, reviewer = false) {
  const limit = 10;
  const row = await database.get(`SELECT b.id AS booking_id, c.user_id AS advertiser, r.recipient_id AS publisher,
      b.status, EXISTS (SELECT FROM booking_settlement s WHERE s.booking_id=b.id AND (s.state <> 'open' OR ${reviewPending})) AS frozen, x.kind, x.actor_id, x.previous_id, x.publication_id, x.delay,
      to_char(b.start_date,'YYYY-MM-DD') AS start_date, to_char(b.end_date,'YYYY-MM-DD') AS end_date,
      to_char(x.check_due,'YYYY-MM-DD') AS check_due, x.check_due <= x.today AS check_now,
      x.today BETWEEN b.start_date AND b.end_date AS in_period,
      p.access_lost, post.status='confirmed' AS confirmed, post.publication_url,
      coalesce(post.platform_url,(SELECT platform_url FROM placement_proposals WHERE id=b.proposal_id),p.url) AS platform_url,
      ${incidentFor('x.publication_id')} AS incident,
      (SELECT count(*)::int FROM booking_execution_events WHERE booking_id = b.id) AS total,
      coalesce((SELECT json_agg(entry ORDER BY id DESC) FROM (
        SELECT e.id, e.kind, e.observation, e.replacement_url, e.note, e.created_at, e.original_start, e.original_end, e.publication_id,
          CASE WHEN e.actor_id IS NULL THEN 'system' WHEN e.actor_id = c.user_id THEN 'advertiser'
            WHEN e.actor_id = r.recipient_id THEN 'publisher' ELSE 'reviewer' END AS role
        FROM booking_execution_events e WHERE e.booking_id = b.id ORDER BY id DESC LIMIT $3 OFFSET $4
      ) entry), '[]') AS data
    ${tables} JOIN booking_execution x ON x.booking_id = b.id
    LEFT JOIN booking_publications post ON post.booking_id=b.id AND post.id=x.publication_id
    WHERE b.id = $2 AND ${reviewer ? `x.kind = 'escalated' AND $1 NOT IN (c.user_id,r.recipient_id)
      AND EXISTS (SELECT FROM users u WHERE u.id=$1 AND ${activeReviewer})` : visible}`,
  [user, id, limit, (page - 1) * limit]);
  if (!row || (reviewer && row.frozen)) throw new NotFoundError('Booking not found');
  const { advertiser, publisher, actor_id, total, check_now, access_lost, ...result } = row;
  return { ...result, actions: reviewer ? ['assessment'] : actions(row, user),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

async function post(user, id, input, reviewer = false) {
  return database.withTransaction(async () => {
    const row = await database.get(`SELECT b.id AS booking_id, c.user_id AS advertiser, r.recipient_id AS publisher
      ${tables} WHERE b.id = $2 AND ${reviewer ? '$1 NOT IN (c.user_id,r.recipient_id)' : visible}
      FOR UPDATE OF c, p, b`, [user, id]);
    if (!row) throw new NotFoundError('Booking not found');
    if (reviewer) await lockReviewer(user);
    await require('./bookingScope').ensureUndisputed(id);
    const state = await read(user, id, 1, reviewer);
    if (!state.actions.includes(input.kind) || input.previous_id !== state.previous_id ||
        state.publication_id !== input.publication_id || input.start_date !== state.start_date) {
      throw conflict('Placement changed. Refresh the booking before responding.');
    }
    const observation = Object.hasOwn(observations,input.kind) ? input.kind : null;
    const kind = observation ? observations[observation] : input.kind;
    if (observation === 'republished') {
      if (!!state.publication_url !== !!input.replacement_url) {
        throw conflict('Use the original evidence type. Provide the public link or describe the private evidence.');
      }
      if (input.replacement_url) await checkChannel(state.platform_url,input.replacement_url);
    }
    await record(id);
    const event = await database.get(`INSERT INTO booking_execution_events
      (booking_id, actor_id, kind, note, original_start, original_end, publication_id, observation, replacement_url)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, kind, observation`,
    [id, user, kind, input.note, state.start_date, state.end_date, state.publication_id, observation, input.replacement_url]);
    await notify(row, kind, user);
    return event;
  });
}

async function queue(user, page) {
  const limit = 10;
  const rows = await database.all(`SELECT b.id, c.title, p.name, x.last_at, t.position_name, t.acceptance,
      t.proof_method, proof.publication_url, proof.evidence_reference, proof.platform_url,
      proof.creative_version, count(*) OVER ()::int AS total
    ${tables} JOIN booking_execution x ON x.booking_id = b.id
    JOIN placement_proposals t ON t.id = b.proposal_id
    LEFT JOIN booking_publications proof ON proof.id = x.publication_id
    WHERE x.kind = 'escalated' AND EXISTS (SELECT FROM booking_settlement s WHERE s.booking_id=b.id AND s.state='open' AND NOT ${reviewPending}) AND $1 NOT IN (c.user_id,r.recipient_id)
      AND EXISTS (SELECT FROM users u WHERE u.id=$1 AND ${activeReviewer})
    ORDER BY x.last_at, b.id LIMIT $2 OFFSET $3`, [user, limit, (page - 1) * limit]);
  const total = rows[0]?.total || 0;
  return { data: rows, pagination: { page, total, limit, totalPages: Math.ceil(total / limit) } };
}

module.exports = { record, sweep, read, post, queue };
