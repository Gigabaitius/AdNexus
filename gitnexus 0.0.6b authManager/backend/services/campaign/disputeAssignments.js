const { database } = require('../../config/database');
const notifications = require('../notification/notificationService');
const { NotFoundError, AuthorizationError } = require('../../utils/errors');
const { tables, today, conflict } = require('./bookingScope');

const { activeReviewer } = require('../user/reviewerAccess');

// A manual transfer cannot circulate an overdue case among the same reviewers.
// Role recovery by the worker must still work when a former reviewer returns.
const candidate = alias => `${activeReviewer}
  AND independent_reviewer(${alias}.booking_id,${alias}.round,u.id)
  AND u.id IS DISTINCT FROM ${alias}.assigned_to
  AND (NOT ${alias}.active OR NOT EXISTS (SELECT FROM dispute_assignments a
    WHERE a.case_id=${alias}.case_id AND a.previous_id=u.id))`;
const revision = caseId => `coalesce((SELECT a.id FROM dispute_assignments a
  WHERE a.case_id=${caseId} ORDER BY a.id DESC LIMIT 1),0)`;

async function attention(admin, { page, filter }) {
  const limit = 10;
  // Count cases once even when both flags apply. Read counts and one page from
  // a single snapshot. This endpoint never returns evidence or participant names.
  const result = await database.get(`WITH pending AS (
      SELECT d.booking_id,d.id AS case_id,d.round,d.due_on,d.due_on < ${today} AS overdue,
        d.assigned_to,u.id IS NOT NULL AS active
      ${tables} JOIN booking_disputes d ON d.booking_id=b.id AND d.ruled_at IS NULL
      LEFT JOIN users u ON u.id=d.assigned_to AND independent_reviewer(b.id,d.round,u.id)
      WHERE b.status='approved' AND c.planning_only AND c.settled_at IS NULL AND p.user_id=r.recipient_id
        AND campaign_outsider(c.id,$1) AND (u.id IS NULL OR d.due_on < ${today})
    ), filtered AS (
      SELECT * FROM pending WHERE $2='all' OR ($2='unassigned' AND NOT active) OR ($2='overdue' AND overdue)
    ), items AS (
      SELECT * FROM filtered ORDER BY due_on,case_id LIMIT $3 OFFSET $4
    )
    SELECT count(*)::int AS total, count(*) FILTER (WHERE overdue)::int AS overdue,
      count(*) FILTER (WHERE NOT active)::int AS unassigned,
      (SELECT count(*)::int FROM filtered) AS matched,
      (SELECT coalesce(json_agg(json_build_object(
        'booking_id',x.booking_id,'case_id',x.case_id,'round',x.round,
        'due_on',to_char(x.due_on,'YYYY-MM-DD'),'overdue',x.overdue,'revision',${revision('x.case_id')},
        'status',CASE WHEN x.active THEN 'assigned' WHEN x.assigned_to IS NULL THEN 'unassigned' ELSE 'unavailable' END,
        'can_assign',EXISTS (SELECT FROM users u WHERE ${candidate('x')})
      ) ORDER BY x.due_on,x.case_id),'[]') FROM items x) AS data
    FROM pending`,[admin,filter,limit,(page-1)*limit]);
  const { data, matched, ...counts } = result;
  return { data, counts, pagination:{ page,limit,total:matched,totalPages:Math.ceil(matched/limit) } };
}

// Administrators can arrange cover even when they decided the first round.
// Send only operational information, never evidence or participant names.
async function escalate(row, late) {
  const admins = await database.all(`SELECT id FROM users WHERE status='active' AND is_admin=1
    AND campaign_outsider($1,id)`,[row.campaign_id]);
  for (const {id} of admins) {
    await notifications.send(id,'dispute_staffing',late ? 'Review deadline passed' : 'Independent reviewer needed',
      'Booking #' + row.id + ' · Check review assignments.', 'review');
  }
}

// Caller holds the booking lock. Lock the selected user's role until commit.
async function assign(row, caseId, round, { initial=false, admin=null, active=false } = {}) {
  const previous = initial ? null : row.assigned_to;
  const reviewer = await database.get(`SELECT u.id FROM users u CROSS JOIN
      (SELECT $1::int AS booking_id,$2::int AS round,$3::int AS assigned_to,
        $4::int AS case_id,$5::boolean AS active) x
    WHERE ${candidate('x')}
    ORDER BY (SELECT count(*) FROM booking_disputes d WHERE d.assigned_to=u.id AND d.ruled_at IS NULL), u.id
    LIMIT 1 FOR SHARE OF u`,[row.id,round,previous,caseId,active]);
  if (!reviewer && admin) throw conflict('No eligible independent reviewer. The current assignment was kept.');
  const next = reviewer?.id ?? null;
  if (!next) {
    const waiting = await database.get(`UPDATE booking_disputes SET unassigned_notified_at=now()
      WHERE id=$1 AND unassigned_notified_at IS NULL RETURNING id`,[caseId]);
    if (waiting) await escalate(row,false);
  }
  if (previous === next) return;
  await database.run(`UPDATE booking_disputes SET assigned_to=$1,
    unassigned_notified_at=CASE WHEN $1::int IS NULL THEN unassigned_notified_at END WHERE id=$2`,[next,caseId]);
  if (!initial) {
    await database.run(`INSERT INTO dispute_assignments(case_id,previous_id,reviewer_id,changed_by)
      VALUES ($1,$2,$3,$4)`,[caseId,previous,next,admin]);
  }
  if (next) await notifications.send(next,'dispute_assigned','Placement dispute assigned','Booking #' + row.id,'review');
  if (active) await notifications.send(previous,'dispute_reassigned','Placement dispute reassigned','Booking #' + row.id,'review');
}

async function transfer(admin, row, input) {
  if (!await database.get('SELECT 1 WHERE campaign_outsider($1,$2)',[row.campaign_id,admin])) throw new NotFoundError('Review not found');
  const actor = await database.get("SELECT id FROM users WHERE id=$1 AND status='active' AND is_admin=1 FOR SHARE",[admin]);
  if (!actor) throw new AuthorizationError();
  if (row.case_id !== input.case_id || !['disputed','appeal'].includes(row.state)) {
    throw conflict('The case has changed. Check the queue.');
  }
  const seen = await database.get(`SELECT ${revision('d.id')} AS revision
    FROM booking_disputes d WHERE d.id=$1`,[row.case_id]);
  const active = Boolean(row.assigned_to && await database.get(
    `SELECT u.id FROM users u WHERE u.id=$1 AND ${activeReviewer}
      AND independent_reviewer($2,$3,u.id) FOR SHARE`,[row.assigned_to,row.id,row.round]));
  if (seen.revision !== input.revision || (active && !row.overdue)) {
    throw conflict('Assignment changed or a reviewer is already within the deadline.');
  }
  await assign(row,row.case_id,row.round,{admin,active});
  return { case_id:row.case_id };
}

module.exports = { activeReviewer, escalate, revision, attention, assign, transfer };
