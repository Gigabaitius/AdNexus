const { database } = require('../../config/database');
const { periodDays } = require('../../models/platform/publicOffer');
const { available, requestTables } = require('./requestScope');
const { tables, visible, today, creativeOpen, canChange } = require('./bookingScope');
const publication = require('./publicationScope');
const reports = require('./reportScope');

const participantRole = "CASE WHEN c.user_id = $1 THEN 'advertiser' ELSE 'publisher' END";

// Give the advertiser the first reminder after acceptance. Either party can still
// propose terms. From then on only the recipient of the latest offer needs to act.
const requests = `SELECT r.id AS request_id, NULL::int AS booking_id, c.title, p.name AS platform_name,
    ${participantRole} AS role, r.status, t.start_date - timing.lead_days AS offer_until,
    c.end_date AS campaign_end,
    c.end_date - timing.lead_days + 1 - timing.period *
      ((timing.minimum + timing.period - 1) / timing.period) AS propose_until
  ${requestTables}
  JOIN platform_availability av ON av.platform_id = p.id
  JOIN platform_pricing pp ON pp.platform_id = p.id
  CROSS JOIN LATERAL (
    SELECT coalesce(av.advance_booking_days, 1) AS lead_days,
      greatest(pp.minimum_duration_days, 1) AS minimum,
      CASE r.price_period WHEN 'weekly' THEN ${periodDays.weekly}
        WHEN 'monthly' THEN ${periodDays.monthly} ELSE 1 END AS period
  ) timing
  LEFT JOIN LATERAL (
    SELECT start_date, author_id FROM placement_proposals
    WHERE request_id = r.id ORDER BY id DESC LIMIT 1
  ) t ON true
  WHERE c.planning_only AND (${available})
    AND NOT EXISTS (SELECT FROM campaign_platforms WHERE placement_request_id = r.id)
    AND ((r.status = 'pending' AND r.recipient_id = $1)
      OR (r.status = 'accepted' AND $1 IN (r.recipient_id, c.user_id)
        AND ((t.author_id IS NULL AND c.user_id = $1) OR t.author_id <> $1)))`;

// Use the same visibility, locks and effective states as the corresponding forms.
// A pending change blocks ad work for both parties until a decision is made.
const bookings = `SELECT r.id AS request_id, b.id AS booking_id, c.title, p.name AS platform_name,
    ${participantRole} AS role, b.start_date, b.end_date,
    CASE
      WHEN ch.status = 'pending' AND (${canChange}) THEN
        CASE WHEN ch.author_id <> $1 THEN 'change_' || ch.kind END
      WHEN (${creativeOpen}) AND ch.status IS DISTINCT FROM 'pending' THEN
        CASE
          WHEN c.user_id = $1 AND ad.status IS NULL THEN 'creative_prepare'
          WHEN c.user_id = $1 AND ad.status = 'draft' THEN 'creative_finish'
          WHEN c.user_id = $1 AND ad.status = 'changes_requested' THEN 'creative_revise'
          WHEN r.recipient_id = $1 AND ad.status = 'submitted' THEN 'creative_review'
        END
      WHEN r.recipient_id = $1 THEN
        CASE
          WHEN states.publication = 'ready' THEN 'publication_submit'
          WHEN states.publication = 'changes_requested' THEN 'publication_revise'
          WHEN states.report = 'ready' THEN 'report_submit'
          WHEN states.report = 'changes_requested' THEN 'report_revise'
        END
      WHEN states.publication = 'submitted' THEN 'publication_review'
      WHEN states.report = 'submitted' THEN 'report_review'
    END AS action
  ${tables} ${publication.joins} ${reports.join}
  CROSS JOIN LATERAL (
    SELECT ${publication.state} AS publication, ${reports.state} AS report
  ) states
  WHERE ${visible} AND b.status = 'approved'`;

// Both counters and the requested page must reflect the same committed decisions.
// Only the first publication link has a cutoff. Later corrections and reviews
// remain actionable after the booking ends, as do the performance reports.
async function accountTasks(userId, { page, role, stage }) {
  const limit = 10;
  const result = await database.get(`WITH requests AS (${requests}), bookings AS (${bookings}),
    actions AS (
      SELECT request_id, booking_id, title, platform_name, role,
        CASE WHEN status = 'pending' THEN 'request_review'
          WHEN offer_until IS NULL THEN 'terms_propose'
          WHEN offer_until < ${today} THEN 'terms_revise'
          ELSE 'terms_review' END AS action,
        CASE WHEN status = 'pending' THEN campaign_end
          WHEN offer_until >= ${today} THEN offer_until ELSE propose_until END AS due_on
      FROM requests WHERE status = 'pending' OR propose_until >= ${today}
      UNION ALL
      SELECT request_id, booking_id, title, platform_name, role, action,
        CASE WHEN split_part(action, '_', 1) IN ('change','creative') THEN start_date - 1
          WHEN action = 'publication_submit' THEN end_date END
      FROM bookings WHERE action IS NOT NULL
    ), matching AS (
      SELECT *, split_part(action, '_', 1) AS stage FROM actions
      WHERE $2::text IS NULL OR split_part(action, '_', 1) = $2
    )
    SELECT to_char(${today}, 'YYYY-MM-DD') AS today,
      count(*) FILTER (WHERE role = 'advertiser')::int AS advertiser,
      count(*) FILTER (WHERE role = 'publisher')::int AS publisher,
      coalesce((SELECT json_agg(item ORDER BY due_on NULLS LAST, request_id) FROM (
        SELECT * FROM matching WHERE $3::text IS NULL OR role = $3
        ORDER BY due_on NULLS LAST, request_id LIMIT $4 OFFSET $5
      ) item), '[]') AS data
    FROM matching`, [userId, stage, role, limit, (page - 1) * limit]);
  const { advertiser, publisher, today: date, data } = result;
  const counts = { advertiser, publisher, all: advertiser + publisher };
  const total = counts[role || 'all'];
  return { data, today: date, counts, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

module.exports = accountTasks;
