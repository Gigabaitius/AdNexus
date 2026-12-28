const { database } = require('../../config/database');
const sweepIds = require('./sweepIds');
const notifications = require('../notification/notificationService');
const { today, conflict } = require('./bookingScope');
const { NotFoundError } = require('../../utils/errors');
const { discussable, lockCampaign } = require('./requestScope');

const deadlineReason = 'No time remains for a placement within the campaign dates.';
const link = (row, user) => (row.advertiser === user ? 'requests-sent/' : 'requests/') + row.id;

// Re-read the booking and most recent offer after acquiring the same locks as book().
async function lock(user, id) {
  await lockCampaign(id, user);
  const row = await database.get(`SELECT r.id, r.status, r.closed_at, r.recipient_id, (${discussable}) AS discuss,
      c.user_id AS advertiser, c.title, p.name
    FROM placement_requests r JOIN campaigns c ON c.id = r.campaign_id
    JOIN platforms p ON p.id = r.platform_id
    WHERE r.id = $1 AND c.planning_only
      AND (c.user_id = $2 OR (r.recipient_id = $2 AND p.user_id = $2)) FOR UPDATE OF p, r`, [id, user]);
  if (!row) throw new NotFoundError('Request not found');
  const state = await database.get(`SELECT w.proposal_id, w.last_day < ${today} AS expired,
    EXISTS (SELECT FROM campaign_platforms WHERE placement_request_id = $1) AS booked
    FROM negotiation_windows w WHERE request_id = $1`, [id]);
  return { ...row, ...state };
}

async function message(user, id, { client_id, body }) {
  return database.withTransaction(async () => {
    const row = await lock(user, id);
    const previous = await database.get(`SELECT id, body FROM placement_messages
      WHERE request_id = $1 AND author_id = $2 AND client_id = $3`, [id, user, client_id]);
    if (previous) {
      if (previous.body !== body) throw conflict('Message ID already used');
      return { id: previous.id };
    }
    if (!row.discuss || !['pending','accepted'].includes(row.status) || row.closed_at || row.booked || row.expired) {
      throw conflict('Discussion is closed');
    }
    const result = await database.get(`INSERT INTO placement_messages(request_id, author_id, client_id, body)
      VALUES ($1,$2,$3,$4) RETURNING id`, [id, user, client_id, body]);
    const other = user === row.advertiser ? row.recipient_id : row.advertiser;
    await notifications.send(other, 'placement_message', 'New negotiation message',
      row.title + ' · ' + row.name, link(row, other));
    return result;
  });
}

async function finish(row, user, reason) {
  await database.run(`UPDATE placement_requests SET closed_at = clock_timestamp(), closed_by = $2,
    close_reason = $3 WHERE id = $1`, [row.id, user, reason]);
  for (const recipient of [row.advertiser, row.recipient_id]) {
    await notifications.send(recipient, 'negotiation_closed', 'Negotiation closed without booking',
      row.title + ' · ' + row.name, link(row, recipient));
  }
}

async function close(user, id, { proposal_id, reason }) {
  return database.withTransaction(async () => {
    const row = await lock(user, id);
    if (row.status !== 'accepted' || row.closed_at || row.booked || row.proposal_id !== proposal_id) {
      throw conflict('Negotiation changed. Refresh requests.');
    }
    await finish(row, row.expired ? null : user, row.expired ? deadlineReason : reason);
    return { status: 'closed' };
  });
}

// The periodic worker and an inbox refresh can race. Only the lock holder notifies.
async function expire(participant = null) {
  return sweepIds('SELECT max(id) AS last FROM placement_requests',
    (cursor, last, size) => database.all(`SELECT r.id, c.user_id
    FROM placement_requests r JOIN campaigns c ON c.id = r.campaign_id
    JOIN negotiation_windows w ON w.request_id = r.id
    WHERE r.id > $2 AND r.id <= $3 AND r.status IN ('accepted','pending') AND r.closed_at IS NULL AND c.planning_only
      AND ($1::int IS NULL OR $1 IN (r.recipient_id, c.user_id)) AND w.last_day < ${today}
      AND NOT EXISTS (SELECT FROM campaign_platforms WHERE placement_request_id = r.id)
    ORDER BY r.id LIMIT $4`, [participant, cursor, last, size]),
    item => database.withTransaction(async () => {
      const row = await lock(item.user_id, item.id);
      if (row.expired && !row.booked && !row.closed_at && ['pending','accepted'].includes(row.status)) {
        await finish(row, null, deadlineReason);
      }
    }));
}

module.exports = { message, close, expire };
