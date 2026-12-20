const { database } = require('../../config/database');
const { NotFoundError } = require('../../utils/errors');

const visible = `user_id = $1 AND channel = 'in_app' AND status <> 'failed'
  AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)`;

// Use the caller's transaction so a rollback also removes any related notifications.
async function send(userId, type, title, message, section) {
  await database.run(`INSERT INTO notifications
    (user_id, type, title, message, action_url, status, sent_at)
    VALUES ($1, $2, $3, $4, $5, 'delivered', now())`,
  [userId, type, title, message, section ? '/pages/account.html#' + section : null]);
}

async function counts(userId) {
  return database.get(`SELECT count(*)::int AS total,
    count(*) FILTER (WHERE status <> 'read')::int AS unread
    FROM notifications WHERE ${visible}`, [userId]);
}

async function list(userId, page) {
  const limit = 10;
  const { total, unread } = await counts(userId);
  const data = await database.all(`SELECT id, type, title, message, action_url,
    status = 'read' AS read, created_at AT TIME ZONE current_setting('TIMEZONE') AS created_at
    FROM notifications WHERE ${visible} ORDER BY id DESC LIMIT $2 OFFSET $3`,
  [userId, limit, (page - 1) * limit]);
  return { data, unread, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

async function markRead(userId, id) {
  const result = await database.run(`UPDATE notifications SET status = 'read',
    read_at = COALESCE(read_at, now()) WHERE ${visible} AND id = $2`, [userId, id]);
  if (!result.changes) throw new NotFoundError('Notification not found');
  return counts(userId);
}

async function readAll(userId) {
  await database.run(`UPDATE notifications SET status = 'read', read_at = now()
    WHERE ${visible} AND status <> 'read'`, [userId]);
  return counts(userId);
}

async function moderation(userId, name, decision, notes, kind = 'platform') {
  const label = { approved: 'approved', rejected: 'rejected', requires_changes: 'needs changes' }[decision];
  const title = (kind === 'platform' ? 'Platform ' : 'Campaign ') + label;
  await send(userId, kind + '_moderation', title, [name, notes].filter(Boolean).join(' — '),
    kind === 'platform' ? 'platforms' : null);
}

module.exports = { send, counts, list, markRead, readAll, moderation };
