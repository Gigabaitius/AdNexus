const { database } = require('../../config/database');
const sweepIds = require('./sweepIds');
const assignments = require('./disputeAssignments');
const { activeReviewer, escalate, assign } = assignments;
const notifications = require('../notification/notificationService');
const { NotFoundError, ValidationError } = require('../../utils/errors');
const { tables, visible, conflict, today, reviewPending, lockReviewPair } = require('./bookingScope');

const rowFields = `s.booking_id, s.state, s.obligation, s.case_id, s.round, s.agreed_price, s.currency,
  s.accepted_amount, s.response_days, s.correction_days, s.dispute_days,
  to_char(s.due_on,'YYYY-MM-DD') AS due_on, to_char(s.dispute_until,'YYYY-MM-DD') AS dispute_until,
  to_char(s.start_date,'YYYY-MM-DD') AS start_date, to_char(s.end_date,'YYYY-MM-DD') AS end_date,
  s.due_on < s.today AS overdue`;
const source = `${tables} JOIN booking_settlement s ON s.booking_id = b.id`;

// All components only increase within a case. Keep the assignment revision
// separate for transfers and for deciding whether the editor can be retained.
// Each participant can append one statement. The opening snapshot is immutable.
function reviewRevision(assignment, statements, evidence) {
  return assignment + statements + evidence;
}

// Share the booking lock with changes, publication and report submission. State
// is read again in a separate statement after any concurrent writer commits.
async function lock(user, id, participant) {
  const values = participant ? [id, user] : [id];
  const row = await database.get(`SELECT c.id AS campaign_id, c.user_id AS advertiser, r.recipient_id AS publisher,
      b.id, c.title ${tables} WHERE b.id = $1 AND c.planning_only AND c.settled_at IS NULL
      AND b.status = 'approved' AND p.user_id = r.recipient_id
      ${participant ? 'AND $2 IN (c.user_id,r.recipient_id)' : ''}
      FOR UPDATE OF c,p,b`, values);
  if (!row) throw new NotFoundError('Active booking not found');
  const current = await database.get(`SELECT ${rowFields}, s.assigned_to, independent_reviewer(s.booking_id,s.round,s.assigned_to) AS independent, s.today > s.end_date AS ended,
      s.today <= s.dispute_until AS in_time FROM booking_settlement s WHERE booking_id = $1`, [id]);
  if (!current) throw new NotFoundError('Placement not found');
  return { ...row, ...current };
}

async function notify(row, title) {
  for (const user of [row.advertiser, row.publisher]) {
    await notifications.send(user, 'booking_dispute', title, 'Booking #' + row.id, 'bookings/' + row.id);
  }
}

async function transfer(user, id, input) {
  return database.withTransaction(async () => {
    const row = await lock(user,id,false);
    return assignments.transfer(user,row,input);
  });
}

async function open(row, user, reason) {
  const round = row.state === 'appealable' ? 2 : 1;
  if (round === 1) await require('./execution').record(row.id);
  const result = await database.get(`INSERT INTO booking_disputes
    (booking_id, round, opened_by, reason, due_on, evidence)
    SELECT b.id, $2, $3, $4, ${today} + t.response_days, jsonb_build_object(
      'terms', (to_jsonb(t) - 'author_id') || jsonb_build_object('metric',coalesce(r.metric,r.pricing_model),'currency',b.currency), 'platform', p.name, 'format', b.ad_format,
      'currency', b.currency, 'start', b.start_date, 'end', b.end_date,
      'ads', (SELECT jsonb_agg((to_jsonb(a) - 'author_id' - 'reviewer_id') ||
        -- An appeal keeps even an unavailable file in the original manifest.
        CASE WHEN a.status='approved' THEN jsonb_build_object('files',coalesce(
          (SELECT d.evidence->'ads'->-1->'files' FROM booking_disputes d
           WHERE d.booking_id=a.booking_id AND d.round=1 AND $2=2
             AND (d.evidence->'ads'->-1) @> jsonb_build_object('status','approved','version',a.version)),
          approved_ad_files(a.booking_id,a.version)))
          ELSE '{}'::jsonb END ORDER BY version)
        FROM booking_creatives a WHERE booking_id=b.id AND status <> 'draft'),
      'publications', (SELECT jsonb_agg(to_jsonb(pub) - 'submitted_by' - 'reviewed_by' ORDER BY id)
        FROM booking_publications pub WHERE booking_id=b.id),
      'reports', (SELECT jsonb_agg(to_jsonb(rep) - 'submitted_by' - 'reviewed_by' ORDER BY id)
        FROM booking_reports rep WHERE booking_id=b.id),
      'checks', (SELECT jsonb_agg(jsonb_build_object('id',id,'kind',kind,'note',note,'at',created_at,
        'observation',observation,'replacement_url',replacement_url,
        'role',CASE WHEN actor_id IS NULL THEN 'system' WHEN actor_id=c.user_id THEN 'advertiser'
          WHEN actor_id=r.recipient_id THEN 'publisher' ELSE 'reviewer' END,
        'start',original_start,'end',original_end,'publication',publication_id) ORDER BY id)
        FROM booking_execution_events WHERE booking_id=b.id),
      'changes', (SELECT jsonb_agg(to_jsonb(ch) - 'author_id' - 'decided_by' ORDER BY id)
        FROM booking_changes ch WHERE booking_id=b.id)) || dispute_context(r.id)
    ${tables} JOIN placement_proposals t ON t.id=b.proposal_id WHERE b.id=$1 RETURNING id, round`,
  [row.id, round, user, reason]);
  await assign(row, result.id, round, { initial:true });
  await notify(row, round === 2 ? 'Appeal opened' :
    !user ? 'Deadline missed. Independent review opened' : 'Placement dispute opened');
  return result;
}

async function submit(user, id, input) {
  return database.withTransaction(async () => {
    const row = await lock(user, id, true);
    if (row.case_id !== input.case_id) throw conflict('Refresh the dispute before responding');
    if (input.action === 'statement' && ['disputed','appeal'].includes(row.state)) {
      const result = await database.get(`INSERT INTO dispute_statements(case_id,author_id,note)
        VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING case_id`, [row.case_id,user,input.note]);
      if (!result) throw conflict('Your statement is already recorded');
      await notify(row, 'New dispute statement');
      if (row.independent) await notifications.send(row.assigned_to,'dispute_statement',
        'New dispute statement','Booking #' + row.id,'review');
      return result;
    }
    if ((input.action === 'open' && row.state === 'open' && row.in_time) ||
        (input.action === 'appeal' && row.state === 'appealable')) {
      if (input.action === 'appeal') {
        await lockReviewPair(row);
        // An appeal can wait on a different placement across midnight.
        const inTime = await database.get(`SELECT 1 FROM booking_disputes
          WHERE id=$1 AND appeal_until >= (clock_timestamp() AT TIME ZONE 'UTC')::date`,[row.case_id]);
        if (!inTime) throw conflict('The appeal period has ended');
      }
      return open(row, user, input.note);
    }
    throw conflict('The settlement is no longer open for this action');
  });
}

// The reviewer attests to the public timestamp, never to a private reference or
// a rejected link. Check the original snapshot as well as the current booking.
async function verifyPublication(row, timing) {
  const match = await database.get(`SELECT 1
    FROM booking_disputes d
    JOIN booking_publications pub ON pub.booking_id=d.booking_id AND pub.id=$2
    JOIN booking_creatives ad ON ad.booking_id=pub.booking_id AND ad.version=pub.creative_version
    WHERE d.id=$1 AND d.booking_id=$3 AND pub.status IN ('submitted','confirmed')
      AND (d.evidence->'publications'-> -1) @> jsonb_build_object(
        'id',pub.id,'creative_version',pub.creative_version,'publication_url',pub.publication_url)
      AND pub.publication_url IS NOT NULL AND ad.status='approved'
      AND $4::timestamptz BETWEEN ad.reviewed_at AND pub.submitted_at`,
  [row.case_id, timing.publication_id, row.booking_id, timing.published_at]);
  if (!match) throw new ValidationError(
    'Check the latest public link. Publication time must be between ad approval and evidence submission.');
}

// The timestamps of checks are observations, not the boundaries of paid time.
// Only a reviewer can enter intervals from records. No fee is inferred from them.
async function deliveryBasis(row, input) {
  const basis = input.delivery_basis;
  const { evidence } = await database.get('SELECT evidence FROM booking_disputes WHERE id=$1',[row.case_id]);
  const removed = evidence.checks?.some(event => event.observation === 'removed');
  const confirmed = evidence.publications?.some(post => post.status === 'confirmed');
  if (input.outcome === 'partial' || (input.outcome === 'fulfilled' && (removed || !confirmed))) {
    if (!basis) throw new ValidationError('Explain which records or agreement support the accepted amount.');
  } else if (basis) {
    throw new ValidationError('Delivery evidence is not applicable to this outcome.');
  }
  if (basis && !confirmed && (!basis.verified || !basis.purpose)) {
    throw new ValidationError('Verify the source and identify the reason for the amount without a confirmed publication.');
  }
  if (basis?.purpose === 'concession' && input.outcome !== 'partial') {
    throw new ValidationError('A price concession requires a reduced amount.');
  }
  if (basis?.verified_volume != null && (!basis.verified || basis.purpose !== 'delivery' || !evidence.terms.volume)) {
    throw new ValidationError('Record a verified volume only for documented delivery against a planned quantity.');
  }
  if (basis?.method !== 'records') return basis;
  const approved = evidence.ads?.find(ad => ad.status === 'approved');
  const approval = Date.parse(approved?.reviewed_at);
  if (!Number.isFinite(approval)) throw new ValidationError('No approved ad in the case record.');
  const start = Date.parse(row.start_date + 'T00:00:00Z');
  const end = Date.parse(row.end_date + 'T00:00:00Z') + 86400000;
  let earliest = Math.max(start,approval,input.publication_time ? Date.parse(input.publication_time.published_at) : start);
  let seconds = 0;
  for (const interval of basis.intervals) {
    const from = Date.parse(interval.from);
    const until = Date.parse(interval.until);
    if (from < earliest || until <= from || until > end) {
      throw new ValidationError('Use ordered, non-overlapping intervals within the booking, after approval and publication.');
    }
    seconds += (until - from) / 1000;
    earliest = until;
  }
  return { ...basis, seconds };
}

async function rule(user, id, input) {
  return database.withTransaction(async () => {
    const row = await lock(user, id, false);
    if (row.assigned_to !== user || !row.independent) {
      throw new NotFoundError('Review not found');
    }
    if (!['disputed','appeal'].includes(row.state) || row.case_id !== input.case_id) {
      throw conflict('Decision already recorded');
    }
    // A case can return to the same person. A pre-transfer form would still
    // have the right case and user IDs, so check the assignment as well.
    const reviewer = await database.get(`SELECT ${assignments.revision('$2')} AS assignment,
        (SELECT count(*)::int FROM dispute_statements WHERE case_id=$2) AS statements,
        (SELECT evidence_revision FROM booking_disputes WHERE id=$2) AS evidence_revision,
        EXISTS (SELECT FROM dispute_assignments WHERE case_id=$2 AND previous_id=$1) AS returning
      FROM users u WHERE u.id=$1 AND ${activeReviewer} FOR SHARE OF u`,[user,row.case_id]);
    if (!reviewer) throw new NotFoundError('Review not found');
    // The booking lock serializes statements, assignments and decisions. Legacy
    // forms without a revision are safe only before any new argument or return.
    const current = reviewRevision(reviewer.assignment, reviewer.statements, reviewer.evidence_revision);
    if ((reviewer.returning || reviewer.statements || reviewer.evidence_revision || input.revision !== undefined) && current !== input.revision) {
      throw conflict('Review changed. Check the current statements and assignment before deciding.');
    }
    const { outcome, amount, fault, note } = input;
    const full = Number(row.agreed_price);
    if (outcome === 'fulfilled' && (!row.ended || amount !== full || fault !== 'none') ||
        outcome === 'partial' && (!row.ended || amount <= 0 || amount >= full) ||
        outcome === 'failed' && (amount !== 0 || fault === 'none')) {
      throw new ValidationError('Check the outcome, placement end, responsibility and accepted amount');
    }
    const timing = input.publication_time;
    if (timing) await verifyPublication(row, timing);
    const delivery = await deliveryBasis(row,input);
    if (row.round === 2) await lockReviewPair(row);
    const result = await database.get(`UPDATE booking_disputes SET ruled_at=clock_timestamp(),
        outcome=$2, accepted_amount=$3, fault=$4, explanation=$5,
        publication_id=$7, published_at=$8, publication_source=$9, delivery_basis=$10,
        appeal_until=CASE WHEN round=1 THEN ${today} + $6::int END
      WHERE id=$1 AND ruled_at IS NULL RETURNING id, outcome, accepted_amount`,
    [row.case_id, outcome, amount, fault, note, row.dispute_days,
      timing?.publication_id, timing?.published_at, timing?.source, delivery]);
    await notify(row, row.round === 1 ? 'Decision available for appeal' : 'Final appeal decision');
    return result;
  });
}

async function read(user, id, reviewer = false) {
  const access = reviewer ? `s.state IN ('disputed','appeal') AND s.assigned_to=$1
    AND independent_reviewer(b.id,s.round,$1)` : visible;
  const data = await database.get(`SELECT ${rowFields}, c.title, p.name,
    ${reviewer ? assignments.revision('s.case_id') + ' AS assignment_revision,' : ''}
    (s.state='open' AND s.today <= s.dispute_until) AS can_open,
    coalesce((SELECT json_agg(json_build_object('id',d.id,'round',d.round,'reason',d.reason,
      'opened_at',d.opened_at,'opened_by',CASE WHEN d.opened_by IS NULL THEN 'system'
        WHEN d.opened_by=c.user_id THEN 'advertiser' ELSE 'publisher' END,
      'assigned',d.ruled_at IS NOT NULL OR coalesce(independent_reviewer(b.id,d.round,d.assigned_to),false),'due_on',d.due_on,'outcome',d.outcome,'amount',d.accepted_amount,
      'fault',d.fault,'explanation',d.explanation,'ruled_at',d.ruled_at,'appeal_until',d.appeal_until,
      'delivery_basis',d.delivery_basis,
      'publication_time',CASE WHEN d.published_at IS NOT NULL THEN json_build_object(
        'publication_id',d.publication_id,'published_at',d.published_at,'source',d.publication_source) END,
      'statements',coalesce((SELECT json_agg(json_build_object('role',CASE WHEN st.author_id=c.user_id
         THEN 'advertiser' ELSE 'publisher' END, 'mine',st.author_id=$1,'note',st.note,'at',st.created_at)
         ORDER BY st.created_at) FROM dispute_statements st WHERE st.case_id=d.id),'[]')) ORDER BY d.round)
      FROM booking_disputes d WHERE d.booking_id=b.id),'[]') AS cases,
    (SELECT evidence_revision FROM booking_disputes WHERE id=s.case_id) AS evidence_revision,
    (SELECT evidence FROM booking_disputes WHERE id=s.case_id) AS evidence
    ${source} WHERE b.id=$2 AND ${access}`, [user,id]);
  if (!data) throw new NotFoundError('Booking not found');
  if (reviewer) data.revision = reviewRevision(data.assignment_revision, data.cases.at(-1).statements.length, data.evidence_revision);
  return data;
}

async function queue(user, page) {
  const limit = 10;
  const data = await database.all(`SELECT ${rowFields}, c.title, p.name, count(*) OVER ()::int AS total
    ${source} WHERE s.state IN ('disputed','appeal') AND s.assigned_to=$1
      AND independent_reviewer(b.id,s.round,$1)
    ORDER BY s.due_on, s.case_id LIMIT $2 OFFSET $3`,[user,limit,(page-1)*limit]);
  const total = data[0]?.total || 0;
  return { data, pagination: { page, limit, total, totalPages: Math.ceil(total/limit) } };
}

async function sweep() {
  return sweepIds('SELECT max(id) AS last FROM campaign_platforms',
    (cursor, last, size) => database.all(`SELECT s.booking_id AS id ${source}
      LEFT JOIN booking_disputes current_case ON current_case.id=s.case_id
      WHERE b.id > $1 AND b.id <= $2 AND b.status='approved'
        AND c.planning_only AND c.settled_at IS NULL AND p.user_id=r.recipient_id
        AND (${reviewPending} OR
          (s.state IN ('appeal','disputed') AND (
            (s.due_on < s.today AND current_case.overdue_notified_at IS NULL)
            OR (s.assigned_to IS NOT NULL AND NOT independent_reviewer(b.id,s.round,s.assigned_to))
            OR (s.assigned_to IS NULL AND (current_case.unassigned_notified_at IS NULL
              OR EXISTS (SELECT FROM users u WHERE ${activeReviewer} AND independent_reviewer(b.id,s.round,u.id))))
          )
        ))
      ORDER BY b.id LIMIT $3`, [cursor, last, size]),
    row => processBooking(row.id));
}

async function processBooking(bookingId) {
  await database.withTransaction(async () => {
    let row;
    try { row = await lock(null, bookingId, false); }
    catch (err) { if (err instanceof NotFoundError) return; throw err; }
    if (row.state === 'open' && row.overdue) {
      await open(row, null, 'Deadline missed · ' + row.obligation + ' · ' + row.due_on + ' UTC');
    } else if (['disputed','appeal'].includes(row.state)) {
      if (!row.independent) await assign(row, row.case_id, row.round);
      if (row.overdue) {
        const late = await database.get(`UPDATE booking_disputes SET overdue_notified_at=now()
          WHERE id=$1 AND overdue_notified_at IS NULL RETURNING assigned_to`,[row.case_id]);
        if (late) {
          await escalate(row,true);
          await notify(row, 'Review overdue. The full amount remains reserved');
          if (late.assigned_to) await notifications.send(late.assigned_to, 'dispute_overdue',
            'Placement decision overdue','Booking #' + row.id,'review');
        }
      }
    }
  });
}

// Called under the campaign lock. Keep the opening snapshot and append the
// current history separately. A decision based on an older copy must fail.
async function pageChanged(campaign, version, state) {
  const cases = await database.all(`UPDATE booking_disputes d SET
      evidence=d.evidence || jsonb_build_object('latest_page_reviews',dispute_page_history($1,$2)),
      evidence_revision=d.evidence_revision+1
    FROM campaign_platforms b JOIN placement_requests r ON r.id=b.placement_request_id
    WHERE b.id=d.booking_id AND r.campaign_id=$1 AND r.object_version=$2 AND d.ruled_at IS NULL
    RETURNING d.booking_id,d.assigned_to,independent_reviewer(d.booking_id,d.round,d.assigned_to) AS independent`,
  [campaign,version]);
  for (const item of cases) {
    if (item.independent) await notifications.send(item.assigned_to,'dispute_evidence',
      'Advertising page evidence changed','Booking #' + item.booking_id,'review');
  }
  // An allegation alone never uses the parties' single appeal. A confirmed
  // change can reopen a provisional decision while the full reserve is held.
  if (!['redirect','changed_offer'].includes(state)) return;
  const provisional = await database.all(`SELECT b.id ${source}
    WHERE c.id=$1 AND r.object_version=$2 AND s.state='appealable' ORDER BY b.id`,[campaign,version]);
  for (const {id} of provisional) {
    const row = await lock(null,id,false);
    await lockReviewPair(row);
    const valid = await database.get(`SELECT 1 FROM booking_disputes WHERE id=$1
      AND appeal_until >= (clock_timestamp() AT TIME ZONE 'UTC')::date`,[row.case_id]);
    if (valid) await open(row,null,'Advertising page review confirmed ' + state.replaceAll('_',' '));
  }
}

// A declined or withdrawn request also locks the draft. It needs a terminal path.
const closable = `EXISTS (SELECT FROM placement_requests r WHERE r.campaign_id=campaigns.id)
    AND NOT EXISTS (SELECT FROM booking_settlement s WHERE s.campaign_id=campaigns.id AND s.accepted_amount IS NULL)
    AND NOT EXISTS (SELECT FROM placement_requests r WHERE r.campaign_id=campaigns.id
      AND r.status IN ('accepted','pending') AND r.closed_at IS NULL
      AND NOT EXISTS (SELECT FROM campaign_platforms b WHERE b.placement_request_id=r.id))`;

async function closeCampaign(user, id) {
  return database.withTransaction(async () => {
    const row = await database.get(`SELECT id FROM campaigns WHERE id=$1 AND user_id=$2
      AND planning_only AND deleted_at IS NULL FOR UPDATE`, [id,user]);
    if (!row) throw new NotFoundError('Campaign not found');
    const result = await database.get(`UPDATE campaigns SET settled_at=clock_timestamp()
      WHERE id=$1 AND settled_at IS NULL AND ${closable} RETURNING id,settled_at`, [id]);
    if (!result) throw conflict('Campaign closed or placements still outstanding');
    await database.run('DELETE FROM campaign_selections WHERE campaign_id=$1',[id]);
    await database.run(`UPDATE ad_object_reports SET state='archived', decided_at=clock_timestamp()
      WHERE campaign_id=$1 AND state='pending'`, [id]);
    return result;
  });
}

module.exports = { read, submit, queue, rule, attention: assignments.attention, transfer, sweep, pageChanged, closable, closeCampaign };
