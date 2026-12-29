const { AppError, NotFoundError, AuthorizationError } = require('../../utils/errors');
const { database } = require('../../config/database');

// All booking actions must enforce the same participants.
const today = "(now() AT TIME ZONE 'UTC')::date";
const conflict = message => new AppError(message, 409);
const undisputed = 'NOT EXISTS (SELECT FROM booking_disputes dispute WHERE dispute.booking_id=b.id)';
// A ruling still open to appeal holds both the dates and the full price.
const failed = "EXISTS (SELECT FROM booking_settlement final WHERE final.booking_id=b.id AND final.state='failed')";
// The deadline is inclusive in UTC. The gap before the next worker sweep
// must not expose actions that the write-side settlement check already rejects.
const reviewPending = "(s.state='open' AND s.due_on < s.today)";
// The card and either review panel must identify the same next actor and cutoff.
const settlementTiming = `s.state AS settlement_status, ${reviewPending} AS review_pending,
  s.obligation, to_char(s.due_on,'YYYY-MM-DD') AS settlement_due`;
const settlementLocked = `(s.case_id IS NOT NULL OR ${reviewPending})`;
const canChange = `NOT ${settlementLocked} AND b.status = 'approved' AND (b.start_date > ${today} OR (
    NOT EXISTS (SELECT FROM booking_creatives bc WHERE bc.booking_id = b.id AND bc.status = 'approved')
    AND NOT EXISTS (SELECT FROM booking_publications bp WHERE bp.booking_id = b.id)))
  AND b.payment_status = 'pending' AND b.paid_amount = 0 AND b.actual_start_date IS NULL`;
const bookingState = `CASE WHEN b.status = 'cancelled' THEN 'cancelled'
  WHEN ch.status = 'pending' AND (${canChange}) THEN 'pending'
  WHEN b.end_date < ${today} THEN 'past'
  WHEN b.start_date <= ${today} THEN 'ongoing'
  ELSE 'confirmed' END`;

const tables = `FROM campaign_platforms b
  JOIN placement_requests r ON r.id = b.placement_request_id
    AND r.platform_id = b.platform_id AND r.campaign_id = b.campaign_id
  JOIN campaigns c ON c.id = b.campaign_id
  JOIN platforms p ON p.id = b.platform_id
  JOIN platform_moderation pm ON pm.platform_id = p.id`;
const visible = `c.planning_only AND p.user_id = r.recipient_id
  AND $1 IN (c.user_id, r.recipient_id)`;

const creativeOpen = `${undisputed} AND NOT p.access_lost AND b.status = 'approved' AND b.start_date > ${today}
  AND b.actual_start_date IS NULL AND p.deleted_at IS NULL AND c.deleted_at IS NULL`;

async function ensureUndisputed(id) {
  if (await database.get(`SELECT 1 FROM booking_settlement s WHERE booking_id=$1 AND ${settlementLocked}`, [id])) {
    throw conflict('Placement locked for settlement. Refresh the booking.');
  }
}

// A pair may finish several bookings on different campaigns or trade roles.
// Serialize final decisions and feedback after the booking lock, before
// recording the time or reading the pair's history in a fresh statement.
async function lockReviewPair({advertiser,publisher}) {
  await database.get('SELECT pg_advisory_xact_lock($1::int,$2::int)',
    [Math.min(advertiser,publisher),Math.max(advertiser,publisher)]);
}

async function lockParticipant(userId, bookingId, role) {
  const values = [userId, bookingId];
  const row = await database.get(`SELECT c.user_id AS advertiser, r.recipient_id AS publisher,
      b.id, c.title, p.name ${tables} WHERE ${visible} AND b.id = $2
      FOR UPDATE OF c, p, b FOR SHARE OF pm`, values);
  if (!row) throw new NotFoundError('Booking not found');
  if (row[role] !== userId) throw new AuthorizationError('This action belongs to the other party');
  await ensureUndisputed(bookingId);
  return row;
}

module.exports = { failed, reviewPending, settlementLocked, settlementTiming, ensureUndisputed, lockParticipant, lockReviewPair, today, tables, visible, canChange, bookingState, creativeOpen, conflict };
