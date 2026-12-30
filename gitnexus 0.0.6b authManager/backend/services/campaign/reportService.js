const { database } = require('../../config/database');
const notifications = require('../notification/notificationService');
const { NotFoundError } = require('../../utils/errors');
const { tables, visible, conflict, lockParticipant, lockReviewPair, settlementTiming } = require('./bookingScope');
const publication = require('./publicationScope');
const { state, join } = require('./reportScope');
const incidentFor = require('./placementIncident');
const metrics = require('./reportMetrics');

const scope = `${tables} JOIN placement_proposals t ON t.id=b.proposal_id ${publication.joins} ${join} WHERE ${visible} AND b.id = $2`;
const publicationId = "CASE WHEN proof.status = 'confirmed' THEN proof.id END";

async function list(userId, bookingId, page) {
  const limit = 10;
  // The target comes from the terms both parties accepted, not the current listing.
  const row = await database.get(`SELECT ${state} AS report_status, ${settlementTiming}, b.agreed_price, b.currency,
      to_char(b.end_date+1,'YYYY-MM-DD') AS report_from, ${publicationId} AS publication_id,
      CASE WHEN c.user_id = $1 THEN 'advertiser' ELSE 'publisher' END AS role,
      ${incidentFor('proof.id')} AS incident,
      r.pricing_model, r.metric, t.volume, t.measurement_source, t.acceptance_basis, t.fixed_total, t.calculated_total,
      to_char(b.start_date,'YYYY-MM-DD') AS start_date, to_char(b.end_date,'YYYY-MM-DD') AS end_date,
      (SELECT count(*)::int FROM booking_reports WHERE booking_id = b.id) AS total,
      COALESCE((SELECT json_agg(entry ORDER BY version DESC) FROM (
        SELECT id, version, impressions, clicks, conversions, source, proposed_amount, note, submitted_at, status, comment, reviewed_at,
          acceptance_checked, acceptance_event_id
        FROM booking_reports WHERE booking_id = b.id ORDER BY version DESC LIMIT $3 OFFSET $4
      ) entry), '[]') AS data
    ${scope}`, [userId, bookingId, limit, (page - 1) * limit]);
  if (!row) throw new NotFoundError('Booking not found');
  const { total, data, pricing_model, metric, volume, ...result } = row;
  const plan = metrics.plan(pricing_model, metric, volume);
  return { ...result, metric: metric ?? pricing_model, volume, plan, data: data.map(entry => metrics.compare(entry, plan)),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

async function current(userId, bookingId, role) {
  const row = await lockParticipant(userId, bookingId, role);
  // Re-read after acquiring the lock so concurrent reviews cannot both succeed.
  const latest = await database.get(`SELECT ${state} AS status, ${publicationId} AS publication_id,
      b.agreed_price, report.proposed_amount, r.pricing_model, r.metric, t.volume, t.acceptance_basis, t.measurement_source,
      report.impressions, report.clicks, report.conversions, s.due_on < s.today AS overdue,
      ${incidentFor('proof.id')} AS incident,
      (SELECT kind IN ('issue','reply','escalated') FROM booking_execution WHERE booking_id=b.id) AS unresolved, report.id AS latest_id, report.version ${scope}`, [userId, bookingId]);
  if (!latest) throw new NotFoundError('Booking not found');
  if (latest.overdue) throw conflict('Deadline passed. Independent review is required.');
  return { ...row, ...latest };
}

async function notify(row, recipient, result, title) {
  await notifications.send(recipient, 'report_' + result.status, title,
    'Booking #' + row.id + ' · ' + row.title + ' · ' + row.name + ' · Report ' + result.version,
    'bookings/' + row.id);
}

async function submit(userId, bookingId, input) {
  const { publication_id, previous_id, impressions, clicks, conversions, note } = input;
  return database.withTransaction(async () => {
    const row = await current(userId, bookingId, 'publisher');
    if (!['ready', 'changes_requested'].includes(row.status) ||
        publication_id !== row.publication_id || previous_id !== row.latest_id) {
      throw conflict('This report cannot be submitted. Refresh bookings to check the publication and latest report.');
    }
    const amount = input.proposed_amount ?? Number(row.agreed_price);
    if (amount > Number(row.agreed_price) || (amount < Number(row.agreed_price) && !note)) {
      throw conflict('A lower amount requires an explanation. The amount cannot exceed the booking.');
    }
    const source = input.source ?? 'Publisher declaration';
    if (row.acceptance_basis === 'volume' && source !== row.measurement_source) {
      throw conflict('Use the agreed source of figures for the volume commitment.');
    }
    if (amount < Number(row.agreed_price) && source.toLowerCase() === 'publisher declaration') {
      throw conflict('For a reduced amount, identify the supporting records or agreement in Source of figures.');
    }
    const result = await database.get(`INSERT INTO booking_reports
        (booking_id, publication_id, version, impressions, clicks, conversions, note, submitted_by, source, proposed_amount)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, version, status`,
    [bookingId, row.publication_id, (row.version ?? 0) + 1, impressions, clicks, conversions, note, userId, source, amount]);
    await notify(row, row.advertiser, result, 'Report ready for review');
    return result;
  });
}

async function review(userId, bookingId, { submission_id, decision, comment, acceptance }) {
  return database.withTransaction(async () => {
    const row = await current(userId, bookingId, 'advertiser');
    if (row.status !== 'submitted' || row.latest_id !== submission_id) {
      throw conflict('This report is no longer awaiting review. Refresh bookings.');
    }
    if (decision === 'confirmed' && row.unresolved) {
      throw conflict('Resolve the placement problem or open a dispute before final acceptance.');
    }
    const amount = Number(row.proposed_amount ?? row.agreed_price);
    const eventId = row.incident?.event_id ?? null;
    // Evaluate the locked report and the accepted proposal, never a client
    // percentage, a previous revision or a later listing price.
    const plan = metrics.plan(row.pricing_model, row.metric, row.volume);
    const shortfall = plan && row[plan.field] < plan.target;
    if (decision === 'confirmed' && shortfall && !comment?.trim()) {
      throw conflict('Explain why you accept this amount despite the shortfall, request corrections or open a dispute.');
    }
    if (decision === 'confirmed' && (shortfall || acceptance || eventId || amount < Number(row.agreed_price)) &&
        (!acceptance?.reviewed || acceptance.amount !== amount || acceptance.event_id !== eventId)) {
      throw conflict('Review the current amount and placement history before accepting this report.');
    }
    if (decision === 'confirmed') await lockReviewPair(row);
    const result = await database.get(`UPDATE booking_reports
      SET status = $3, reviewed_by = $4, reviewed_at = clock_timestamp(), comment = $5,
        acceptance_checked=$7, acceptance_event_id=$8
      WHERE booking_id = $1 AND id = $2 AND status = 'submitted' AND publication_id = $6
      RETURNING id, version, status`, [bookingId, submission_id, decision, userId, comment, row.publication_id,
        !!acceptance, acceptance?.event_id]);
    if (!result) throw conflict('This report cannot be reviewed');
    if (decision === 'confirmed') {
      // Only the agreed figures reach the booking. Never increment on corrections.
      await database.run(`UPDATE campaign_platforms b
        SET impressions = rep.impressions, clicks = rep.clicks, conversions = rep.conversions
        FROM booking_reports rep WHERE rep.id = $1 AND b.id = rep.booking_id`, [submission_id]);
    }
    await notify(row, row.publisher, result,
      decision === 'confirmed' ? 'Report confirmed' : 'Report corrections requested');
    return result;
  });
}

module.exports = { list, submit, review };
