const { database } = require('../../config/database');
const notifications = require('../notification/notificationService');
const { NotFoundError, AuthorizationError } = require('../../utils/errors');
const { tables, visible, conflict } = require('./bookingScope');
const { joins, state } = require('./publicationScope');

const approvedVersion = "CASE WHEN ad.status = 'approved' THEN ad.version END";
const scope = `${tables} ${joins} WHERE ${visible} AND b.id = $2`;

async function list(userId, bookingId, page) {
  const limit = 10;
  // Read eligibility and the journal in one snapshot, including on an empty page.
  const row = await database.get(`SELECT ${state} AS publication_status, ${approvedVersion} AS creative_version,
      CASE WHEN c.user_id = $1 THEN 'advertiser' ELSE 'publisher' END AS role,
      p.url AS platform_url, to_char(b.start_date, 'YYYY-MM-DD') AS start_date,
      to_char(b.end_date, 'YYYY-MM-DD') AS end_date,
      (SELECT count(*)::int FROM booking_publications WHERE booking_id = b.id) AS total,
      COALESCE((SELECT json_agg(entry ORDER BY id DESC) FROM (
        SELECT id, creative_version, publication_url, note, submitted_at, status, comment, reviewed_at
        FROM booking_publications WHERE booking_id = b.id ORDER BY id DESC LIMIT $3 OFFSET $4
      ) entry), '[]') AS data
    ${scope}`, [userId, bookingId, limit, (page - 1) * limit]);
  if (!row) throw new NotFoundError('Booking not found');
  const { total, ...result } = row;
  return { ...result, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

async function lock(userId, bookingId, role) {
  const values = [userId, bookingId];
  const row = await database.get(`SELECT c.user_id AS advertiser, r.recipient_id AS publisher,
      b.id, c.title, p.name ${tables} WHERE ${visible} AND b.id = $2
      FOR UPDATE OF c, p, b FOR SHARE OF pm`, values);
  if (!row) throw new NotFoundError('Booking not found');
  if (row[role] !== userId) throw new AuthorizationError('This action belongs to the other party');
  // A concurrent submission or review may have committed while we waited.
  const latest = await database.get(`SELECT ${state} AS status, ${approvedVersion} AS creative_version,
      proof.id AS latest_id ${scope}`, values);
  if (!latest) throw new NotFoundError('Booking not found');
  return { ...row, ...latest };
}

async function notify(row, recipient, status, title) {
  await notifications.send(recipient, 'publication_' + status, title,
    'Booking #' + row.id + ' · ' + row.title + ' · ' + row.name + ' · Ad version ' + row.creative_version,
    'bookings/' + row.id);
}

async function submit(userId, bookingId, { previous_id, creative_version, publication_url, note }) {
  return database.withTransaction(async () => {
    const row = await lock(userId, bookingId, 'publisher');
    if (!['ready', 'changes_requested'].includes(row.status)) {
      throw conflict('This booking is not accepting a publication link. Refresh bookings to check its status.');
    }
    if (previous_id !== row.latest_id || creative_version !== row.creative_version) {
      throw conflict('The submission or ad changed. Refresh bookings before sending.');
    }
    const result = await database.get(`INSERT INTO booking_publications
        (booking_id, creative_version, submitted_by, publication_url, note)
      VALUES ($1,$2,$3,$4,$5) RETURNING id, status`,
    [bookingId, row.creative_version, userId, publication_url, note]);
    await notify(row, row.advertiser, result.status, 'Publication ready for review');
    return result;
  });
}

async function review(userId, bookingId, { submission_id, decision, comment }) {
  return database.withTransaction(async () => {
    const row = await lock(userId, bookingId, 'advertiser');
    if (row.status !== 'submitted' || row.latest_id !== submission_id) {
      throw conflict('This submission is no longer awaiting review. Refresh bookings.');
    }
    const result = await database.get(`UPDATE booking_publications
      SET status = $3, reviewed_by = $4, reviewed_at = now(), comment = $5
      WHERE booking_id = $1 AND id = $2 AND status = 'submitted' AND creative_version = $6
      RETURNING id, status`, [bookingId, submission_id, decision, userId, comment, row.creative_version]);
    if (!result) throw conflict('This submission cannot be reviewed');
    await notify(row, row.publisher, decision,
      decision === 'confirmed' ? 'Publication confirmed' : 'Publication corrections requested');
    return result;
  });
}

module.exports = { list, submit, review };
