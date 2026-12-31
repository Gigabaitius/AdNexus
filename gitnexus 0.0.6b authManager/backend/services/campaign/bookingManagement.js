const { database } = require('../../config/database');
const execution = require('./execution');
const calendar = require('../platform/calendarService');
const notifications = require('../notification/notificationService');
const objects = require('./adObject');
const { canReport } = require('./adReviewScope');
const offer = require('../../models/platform/publicOffer');
const { NotFoundError, ValidationError } = require('../../utils/errors');

const { tables, visible, canChange, bookingState, conflict, settlementTiming } = require('./bookingScope');
const publication = require('./publicationScope');
const changes = require('./changeWindow');
const reports = require('./reportScope');

async function list(userId, { page, id, role, status, creative, publication: publicationStatus, report, from, to }) {
  const values = [userId];
  const bind = value => '$' + values.push(value);
  const conditions = [visible];
  if (id) conditions.push('b.id = ' + bind(id));
  if (role) conditions.push(role === 'advertiser' ? 'c.user_id = $1' : 'r.recipient_id = $1');
  const effectiveState = `CASE WHEN s.state='failed' THEN 'failed' ELSE ${bookingState} END`;
  if (status) conditions.push(effectiveState + ' = ' + bind(status));
  if (creative) conditions.push("coalesce(ad.status, 'empty') = " + bind(creative));
  if (publicationStatus) conditions.push(publication.state + ' = ' + bind(publicationStatus));
  if (report) conditions.push(reports.state + ' = ' + bind(report));
  if (from) conditions.push('b.end_date >= ' + bind(from));
  if (to) conditions.push('b.start_date <= ' + bind(to));
  const source = `${tables} JOIN placement_proposals t ON t.id = b.proposal_id
    JOIN booking_execution x ON x.booking_id = b.id ${publication.joins} ${reports.join} ${changes.joins}
    WHERE ${conditions.join(' AND ')}`;
  const limit = 10;
  const { total } = await database.get(`SELECT count(*)::int AS total ${source}`, values);
  const data = await database.all(`SELECT b.id, r.id AS request_id, ${objects.snapshot} AS ad_object,
      (${canReport}) IS TRUE AS can_report_page, c.title, p.name AS platform_name,
      CASE WHEN c.user_id = $1 THEN 'advertiser' ELSE 'publisher' END AS role,
      coalesce(ad.status, 'empty') AS creative_status, ${publication.state} AS publication_status,
      ${reports.state} AS report_status,
      b.ad_format, b.agreed_price, b.currency, r.pricing_model, r.metric,
      EXISTS (SELECT FROM reputation_outcomes ro WHERE ro.booking_id=b.id AND ro.reviewable) AS feedback_enabled,
      ${settlementTiming}, s.accepted_amount,
      t.acceptance_basis, t.measurement_source, t.fixed_total, t.calculated_total,
      t.response_days, t.correction_days, t.dispute_days, t.volume, t.platform_url, t.allow_reference, t.position_name,
      x.delay, x.kind AS execution_status, to_char(x.check_due, 'YYYY-MM-DD') AS check_due, t.proof_method, t.acceptance, t.material_days,
      to_char(b.start_date - coalesce(t.material_days, 1), 'YYYY-MM-DD') AS material_due, ${effectiveState} AS status, (${canChange}) AS editable,
      window_rules.published, p.access_lost,
      window_rules.minimum_days AS move_min_days, window_rules.maximum_days AS move_max_days,
      (SELECT json_build_object(
        'status', CASE WHEN p.access_lost THEN 'lost'
                       WHEN t.platform_version IS DISTINCT FROM p.reputation_version
                         OR t.platform_url IS DISTINCT FROM p.url OR r.recipient_id <> p.user_id THEN 'changed'
                       ELSE cv.verification_status END,
        'method', CASE WHEN cv.ownership_verified AND t.platform_version=p.reputation_version
                       AND t.platform_url=p.url AND r.recipient_id=p.user_id AND NOT p.access_lost
                       THEN cv.ownership_method END,
        'valid_until', CASE WHEN cv.ownership_verified AND t.platform_version=p.reputation_version
                       AND t.platform_url=p.url AND r.recipient_id=p.user_id AND NOT p.access_lost
                       THEN v.expires_at AT TIME ZONE 'UTC' END)
        FROM platform_verification v JOIN current_platform_verification cv USING (platform_id)
        WHERE v.platform_id=p.id) AS platform_proof,
      ((${canChange}) AND change_window.can_reschedule) AS can_reschedule,
      to_char(move.first_start,'YYYY-MM-DD') AS move_from,
      to_char(c.start_date, 'YYYY-MM-DD') AS first, to_char(c.end_date, 'YYYY-MM-DD') AS last,
      to_char(b.start_date, 'YYYY-MM-DD') AS start_date, to_char(b.end_date, 'YYYY-MM-DD') AS end_date,
      b.end_date - b.start_date + 1 AS duration, ch.id AS latest_id,
      CASE WHEN ch.status='pending' AND s.state='open' AND b.start_date<=s.today AND ad.status='approved'
        THEN 'expired' ELSE ch.status END AS latest_change_status,
      CASE WHEN ch.status = 'pending' AND (${canChange}) THEN json_build_object(
        'id', ch.id, 'kind', ch.kind, 'mine', ch.author_id = $1, 'note', ch.note,
        'start_date', ch.start_date, 'end_date', ch.end_date,
        'blocked_reason',move.blocked_reason,'due_on',change_window.due_on) END AS pending,
      CASE WHEN c.user_id = $1 THEN (SELECT budget_remaining FROM campaign_budget_summary
        WHERE campaign_id = c.id) END AS budget_remaining
    ${source}
    ORDER BY ((ch.status = 'pending' AND ch.author_id <> $1 AND (${canChange})) IS TRUE) DESC,
      b.id DESC LIMIT ${bind(limit)} OFFSET ${bind((page - 1) * limit)}`, values);
  return { data, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

async function booking(userId, id, lock = false) {
  // Lock the campaign and then the platform as in initial confirmation.
  const row = await database.get(`SELECT b.id, b.platform_id, r.recipient_id, c.user_id AS advertiser,
      c.title, p.name, coalesce(t.material_days, 1) AS material_days, (${canChange}) AS editable, (${offer.tradable} AND c.deleted_at IS NULL) AS published, p.access_lost,
      to_char(b.start_date, 'YYYY-MM-DD') AS start_date, to_char(b.end_date, 'YYYY-MM-DD') AS end_date,
      to_char(c.start_date, 'YYYY-MM-DD') AS first, to_char(c.end_date, 'YYYY-MM-DD') AS last,
      b.end_date - b.start_date + 1 AS duration
    ${tables} JOIN placement_proposals t ON t.id = b.proposal_id JOIN booking_settlement s ON s.booking_id=b.id WHERE ${visible} AND b.id = $2
    ${lock ? 'FOR UPDATE OF c, p, b FOR SHARE OF pm' : ''}`, [userId, id]);
  if (!row) throw new NotFoundError('Booking not found');
  if (lock) await require('./bookingScope').ensureUndisputed(id);
  if (!row.editable) throw conflict('This placement has started, has a payment or is no longer active');
  return row;
}

async function month(userId, id, month) {
  const row = await booking(userId, id);
  // Only a participant can see availability excluding their own booking.
  return calendar.month(row.platform_id, month, row.id);
}

async function checkMove(row, start) {
  if (!row.published) throw conflict('Platform unavailable for rescheduling');
  await offer.lockEligible([row.platform_id]);
  if (start === row.start_date) throw new ValidationError('Choose a different start date');
  const end = new Date(Date.parse(start) + (row.duration - 1) * 86400000).toISOString().slice(0, 10);
  if (start < row.first || start > row.last || end < start || end > row.last) {
    throw new ValidationError('The entire placement must fit within the campaign');
  }
  if (Date.parse(start) - row.material_days * 86400000 < Date.parse(new Date().toISOString().slice(0, 10))) {
    throw conflict('Not enough time for the agreed material deadline');
  }
  await calendar.check(row.platform_id, start, end, row.id);
  return end;
}

async function notify(row, userId, kind, status) {
  const other = row.advertiser === userId ? row.recipient_id : row.advertiser;
  const subject = kind === 'cancel' ? 'Cancellation' : 'Reschedule';
  await notifications.send(other, 'booking_' + kind + '_' + status, subject + ' ' + status,
    'Booking #' + row.id + ' · ' + row.title + ' · ' + row.name, 'bookings/' + row.id);
}

async function requestChange(userId, id, { kind, previous_id, start_date, note }) {
  return database.withTransaction(async () => {
    const row = await booking(userId, id, true);
    // A separate statement sees any decision committed while waiting for the lock.
    const last = await database.get(`SELECT id, status FROM booking_changes
      WHERE booking_id = $1 ORDER BY id DESC LIMIT 1`, [id]);
    if (last?.status === 'pending' || (last?.id ?? null) !== previous_id) {
      throw conflict('Booking changed. Refresh before submitting another request.');
    }
    const end = kind === 'reschedule' ? await checkMove(row, start_date) : null;
    await execution.record(id);
    const change = await database.get(`INSERT INTO booking_changes
        (booking_id, author_id, kind, original_start, original_end, start_date, end_date, note)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, status`,
    [id, userId, kind, row.start_date, row.end_date, start_date, end, note]);
    await notify(row, userId, kind, 'requested');
    return change;
  });
}

async function decide(userId, id, { change_id, decision }) {
  try {
    return await database.withTransaction(async () => {
      const row = await booking(userId, id, true);
      const change = await database.get(`SELECT author_id, kind, to_char(start_date, 'YYYY-MM-DD') AS start_date
        FROM booking_changes WHERE booking_id = $1 AND id = $2 AND status = 'pending'
          AND original_start = $3 AND original_end = $4 FOR UPDATE`,
      [id, change_id, row.start_date, row.end_date]);
      if (!change) throw conflict('This request is no longer pending');
      if ((change.author_id === userId) !== (decision === 'withdrawn')) {
        throw conflict('Only the other party can approve or decline a change');
      }
      await execution.record(id);
      if (decision === 'approved') {
        if (change.kind === 'cancel') {
          await database.run("UPDATE campaign_platforms SET status = 'cancelled' WHERE id = $1", [id]);
        } else {
          const end = await checkMove(row, change.start_date);
          await calendar.releaseFailed(row.platform_id,change.start_date,end);
          await database.run('UPDATE campaign_platforms SET start_date = $2, end_date = $3 WHERE id = $1',
            [id, change.start_date, end]);
        }
      }
      await database.run(`UPDATE booking_changes SET status = $2, decided_by = $3, decided_at = now()
        WHERE id = $1`, [change_id, decision, userId]);
      await notify(row, userId, change.kind, decision);
      return { id: change_id, status: decision };
    });
  } catch (error) {
    if (['23P01', '23505'].includes(error.code)) throw conflict('Dates already booked');
    throw error;
  }
}

module.exports = { list, month, requestChange, decide };
