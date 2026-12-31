const { database } = require('../../config/database');
const { available, requestTables } = require('./requestScope');
const { tables, visible, today, creativeOpen, canChange, reviewPending } = require('./bookingScope');
const publication = require('./publicationScope');
const reports = require('./reportScope');
const changes = require('./changeWindow');

const participantRole = "CASE WHEN c.user_id = $1 THEN 'advertiser' ELSE 'publisher' END";

// Give the advertiser the first reminder after acceptance. Either party can still
// propose terms. From then on only the recipient of the latest offer needs to act.
const requests = `SELECT r.id AS request_id, NULL::int AS booking_id, c.title, p.name AS platform_name,
    ${participantRole} AS role, r.status, w.offer_until, w.last_day AS propose_until
  ${requestTables}
  WHERE c.planning_only AND (${available})
    AND NOT EXISTS (SELECT FROM campaign_platforms WHERE placement_request_id = r.id)
    AND ((r.status = 'pending' AND r.recipient_id = $1)
      OR (r.status = 'accepted' AND $1 IN (r.recipient_id, c.user_id)
        AND ((w.author_id IS NULL AND c.user_id = $1) OR w.author_id <> $1)))`;

// Use the same visibility, locks and effective states as the corresponding forms.
// A pending change blocks ad work for both parties until a decision is made.
const bookings = `SELECT r.id AS request_id, b.id AS booking_id, c.title, p.name AS platform_name,
    ${participantRole} AS role, b.start_date, b.end_date, x.check_due, s.due_on AS settlement_due, b.start_date - coalesce(t.material_days, 1) AS material_due,
    window_rules.respond_by, change_window.due_on AS change_due, ad.version AS creative_version,
    s.state = 'open' AND ${reviewPending} IS NOT TRUE
      AND x.kind IN ('issue','reply') AND x.actor_id <> $1 AS respond,
    CASE
      WHEN s.state = 'appealable' AND c.settled_at IS NULL THEN 'settlement_appeal'
      WHEN s.state <> 'open' OR ${reviewPending} THEN NULL
      WHEN ch.status = 'pending' AND (${canChange}) THEN
        CASE WHEN move.blocked_reason IS NOT NULL THEN
          CASE WHEN ch.author_id=$1 THEN 'change_withdraw' ELSE 'change_decline' END
          WHEN ch.author_id <> $1 THEN 'change_' || ch.kind END
      WHEN p.access_lost AND coalesce(proof.status,'') NOT IN ('submitted','confirmed')
        AND coalesce(x.kind,'') NOT IN ('issue','reply','escalated') THEN
        CASE WHEN (${canChange}) THEN 'change_access' ELSE 'publication_access' END
      WHEN x.delay IN ('material_late','review_late','change_pending') AND b.start_date <= ${today}
        AND x.kind IS DISTINCT FROM 'escalated' AND (${canChange}) THEN
        CASE WHEN change_window.can_reschedule THEN 'change_recover' ELSE 'change_cancel_only' END
      WHEN x.delay = 'proof_late' AND coalesce(x.kind,'') NOT IN ('escalated','assessment','issue','reply','resolved') THEN 'publication_missing'
      WHEN c.user_id = $1 AND x.check_due <= ${today}
        AND coalesce(x.kind,'') NOT IN ('issue','reply','escalated') THEN 'publication_check'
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
  ${tables} JOIN booking_execution x ON x.booking_id = b.id JOIN placement_proposals t ON t.id = b.proposal_id ${publication.joins} ${reports.join} ${changes.joins}
  CROSS JOIN LATERAL (
    SELECT ${publication.state} AS publication, ${reports.state} AS report
  ) states
  WHERE ${visible} AND b.status = 'approved'`;

const actions = `WITH requests AS (${requests}), bookings AS (${bookings}),
    actions AS (
      SELECT request_id, booking_id, title, platform_name, role,
        CASE WHEN status = 'pending' THEN 'request_review'
          WHEN offer_until IS NULL THEN 'terms_propose'
          WHEN offer_until < ${today} THEN 'terms_revise'
          ELSE 'terms_review' END AS action,
        CASE WHEN status = 'pending' THEN propose_until
          WHEN offer_until >= ${today} THEN offer_until ELSE propose_until END AS due_on, NULL::jsonb AS proof_window
      FROM requests WHERE status = 'pending' OR propose_until >= ${today}
      UNION ALL
      SELECT request_id, booking_id, title, platform_name, role, action,
        CASE WHEN action = 'publication_check' THEN check_due
          WHEN action IN ('change_reschedule','change_cancel') THEN change_due
          WHEN action IN ('change_recover','change_cancel_only','publication_access') THEN settlement_due
          WHEN action IN ('change_access','change_withdraw','change_decline') THEN respond_by
          WHEN action IN ('creative_review','creative_revise')
            OR (action = 'creative_finish' AND creative_version > 1) THEN start_date - 1
          WHEN action IN ('creative_prepare','creative_finish') THEN material_due
          WHEN action = 'publication_submit' THEN CASE WHEN start_date = ${today} THEN start_date ELSE end_date END
          WHEN action IN ('publication_review','publication_revise','report_review','report_revise','report_submit','settlement_appeal') THEN settlement_due END,
        CASE WHEN action = 'publication_submit' THEN
          jsonb_build_object('on_time_by', start_date, 'submit_until', end_date) END
      FROM bookings WHERE action IS NOT NULL
      UNION ALL
      -- Responding to an incident does not suspend a separate agreed deadline.
      SELECT request_id, booking_id, title, platform_name, role, 'publication_respond', NULL, NULL
      FROM bookings WHERE respond
    )`;

// Both counters and the requested page must reflect the same committed decisions.
// Only the first publication link has a cutoff. Later corrections and reviews
// remain actionable after the booking ends, as do the performance reports.
async function accountTasks(userId, { page, role, stage }) {
  const limit = 10;
  const result = await database.get(`${actions}, matching AS (
      SELECT *, split_part(action, '_', 1) AS stage FROM actions
      WHERE $2::text IS NULL OR split_part(action, '_', 1) = $2
    )
    SELECT to_char(${today}, 'YYYY-MM-DD') AS today,
      count(*) FILTER (WHERE role = 'advertiser')::int AS advertiser,
      count(*) FILTER (WHERE role = 'publisher')::int AS publisher,
      coalesce((SELECT json_agg(CASE WHEN proof_window IS NULL THEN to_jsonb(item) - 'proof_window'
        ELSE to_jsonb(item) END ORDER BY due_on NULLS LAST, request_id, action) FROM (
        SELECT * FROM matching WHERE $3::text IS NULL OR role = $3
        ORDER BY due_on NULLS LAST, request_id, action LIMIT $4 OFFSET $5
      ) item), '[]') AS data
    FROM matching`, [userId, stage, role, limit, (page - 1) * limit]);
  const { advertiser, publisher, today: date, data } = result;
  const counts = { advertiser, publisher, all: advertiser + publisher };
  const total = counts[role || 'all'];
  return { data, today: date, counts, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

module.exports = accountTasks;

// Evaluate the dashboard rules for participants, including tasks beyond page one.
// Bind the actor to the outer row instead of a single logged-in user.
const perActor = actions.replaceAll('$1', 'actor.id');
module.exports.reminders = `SELECT a.request_id, actor.id AS user_id, a.action, a.role,
    a.booking_id, coalesce(w.proposal_id, 0) AS revision, a.due_on, a.proof_window, actor.email
  FROM users actor
  CROSS JOIN LATERAL (${perActor} SELECT * FROM actions
    WHERE due_on BETWEEN ${today} AND ${today} + 1
      AND (action <> 'settlement_appeal' OR due_on = ${today})) a
  JOIN negotiation_windows w ON w.request_id = a.request_id
  WHERE actor.email_verified AND actor.status = 'active'`;
