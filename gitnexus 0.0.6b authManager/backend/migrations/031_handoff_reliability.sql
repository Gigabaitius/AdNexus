-- New calculations only. Preserve historical events, files and decisions.
CREATE OR REPLACE VIEW booking_execution AS
SELECT b.id AS booking_id, b.start_date, b.end_date, b.status, proof.id AS publication_id,
  CASE WHEN b.status = 'approved' AND b.actual_start_date IS NULL THEN
    CASE
      WHEN ad.status = 'approved' AND proof.id IS NULL AND b.end_date < d.today THEN 'proof_late'
      WHEN ad.status = 'approved' THEN NULL
      WHEN paused.id IS NOT NULL AND b.start_date <= d.today THEN 'change_pending'
      WHEN ch.id IS NOT NULL THEN NULL
      WHEN ad.status = 'submitted' AND b.start_date <= d.today THEN 'review_late'
      -- A request to revise an on-time first version does not undo its delivery.
      -- Keep the recovery action when approval is outstanding at placement start.
      WHEN ad.status='changes_requested' AND EXISTS (
        SELECT FROM booking_creatives first_send
        WHERE first_send.booking_id=b.id AND first_send.status<>'draft'
          AND (first_send.submitted_at AT TIME ZONE 'UTC')::date <= b.start_date-coalesce(t.material_days,1)
      ) THEN CASE WHEN b.start_date<=d.today THEN 'review_late' END
      WHEN ad.status IS DISTINCT FROM 'submitted' AND b.start_date - coalesce(t.material_days, 1) < d.today THEN 'material_late'
    END
  END AS delay,
  CASE WHEN proof.status = 'confirmed' AND b.status = 'approved' AND d.today <= b.end_date
      AND b.end_date > b.start_date THEN
    CASE WHEN d.today = b.end_date AND checks.last_check IS DISTINCT FROM b.end_date THEN b.end_date
      WHEN d.today < b.end_date AND midpoint.due < b.end_date
        AND (checks.last_check IS NULL OR checks.last_check < midpoint.due) THEN midpoint.due
      WHEN d.today < b.end_date THEN b.end_date END
  END AS check_due,
  last_event.id AS previous_id, last_event.kind, last_event.actor_id,
  last_event.created_at AS last_at, d.today
FROM campaign_platforms b
JOIN placement_proposals t ON t.id = b.proposal_id
CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE 'UTC')::date AS today) d
CROSS JOIN LATERAL (SELECT b.start_date + (b.end_date - b.start_date + 1) / 2 AS due) midpoint
LEFT JOIN LATERAL (
  SELECT id FROM booking_changes WHERE booking_id = b.id AND original_start = b.start_date
    AND (created_at AT TIME ZONE 'UTC')::date < b.start_date
    AND (decided_at IS NULL OR (decided_at AT TIME ZONE 'UTC')::date >= b.start_date)
  LIMIT 1
) paused ON true
LEFT JOIN booking_changes ch ON ch.booking_id = b.id AND ch.status = 'pending'
LEFT JOIN LATERAL (SELECT status FROM booking_creatives WHERE booking_id = b.id AND status <> 'draft'
  ORDER BY version DESC LIMIT 1) ad ON true
LEFT JOIN LATERAL (SELECT id, status FROM booking_publications WHERE booking_id = b.id
  ORDER BY id DESC LIMIT 1) proof ON true
LEFT JOIN LATERAL (SELECT (created_at AT TIME ZONE 'UTC')::date AS last_check FROM booking_execution_events
  WHERE booking_id = b.id AND publication_id = proof.id AND kind = 'checked' ORDER BY id DESC LIMIT 1) checks ON true
LEFT JOIN LATERAL (SELECT id, kind, actor_id, created_at FROM booking_execution_events
  WHERE booking_id = b.id AND actor_id IS NOT NULL ORDER BY id DESC LIMIT 1) last_event ON true;

CREATE OR REPLACE VIEW placement_facts AS
SELECT o.booking_id, o.platform_id, o.advertiser, o.same_listing, o.final_day,
  CASE WHEN o.fault='advertiser' THEN NULL
    WHEN o.end_date < o.today THEN o.state='fulfilled' END AS fulfilled,
  CASE WHEN result.proof IN ('on_time','late','missing') THEN result.proof='on_time' END AS on_time_proof,
  CASE WHEN result.material IN ('on_time','late','missing') THEN result.material='on_time' END AS on_time_material,
  decisions.timely AS timely_decisions, decisions.total AS decision_count,
  (o.state='failed' AND o.fault IN ('publisher','both')) AS publisher_failure,
  (o.state='failed' AND o.fault IN ('advertiser','both')) AS advertiser_failure,
  result.proof AS proof_result, proof.sent AS proof_sent,
  result.material AS material_result, ad.sent AS material_sent,
  decisions.events AS response_events
FROM reputation_outcomes o
LEFT JOIN booking_disputes original ON original.booking_id=o.booking_id AND original.round=1
CROSS JOIN LATERAL (
  SELECT (original.opened_at AT TIME ZONE 'UTC')::date AS frozen_on,
    o.start_date-coalesce(o.material_days,1) AS material_due
) cutoffs
CROSS JOIN LATERAL (
  SELECT coalesce(bool_or(kind='change_pending'),false) AS change_pending,
    coalesce(bool_or(kind='material_late'),false) AS late_material
  FROM booking_execution_events WHERE booking_id=o.booking_id AND original_start=o.start_date
) events
CROSS JOIN LATERAL (
  SELECT min((submitted_at AT TIME ZONE 'UTC')::date) AS sent, bool_or(status='approved') AS approved
  FROM booking_creatives WHERE booking_id=o.booking_id AND status<>'draft'
) ad
CROSS JOIN LATERAL (
  SELECT min((submitted_at AT TIME ZONE 'UTC')::date) AS sent FROM booking_publications
    WHERE booking_id=o.booking_id AND status='confirmed'
) proof
CROSS JOIN LATERAL (
  SELECT CASE
    WHEN o.fault='advertiser' THEN 'counterparty'
    WHEN o.start_date>=o.today THEN 'not_due'
    -- Count successful submissions. A late handoff excuses a miss only.
    -- Prefer the first actual submission over historical delay markers.
    WHEN proof.sent<=o.start_date THEN 'on_time'
    WHEN ad.sent>cutoffs.material_due OR (ad.sent IS NULL AND events.late_material) THEN 'late_material'
    WHEN events.change_pending THEN 'change_pending'
    WHEN EXISTS (SELECT FROM platform_access_interruptions i
      WHERE i.platform_id=o.platform_id AND i.lost_on<=o.start_date
        AND (i.restored_on IS NULL OR i.restored_on>o.start_date)) THEN 'access_lost'
    WHEN proof.sent IS NOT NULL THEN 'late'
    WHEN cutoffs.frozen_on<=o.start_date THEN 'frozen'
    WHEN o.state='failed' AND o.fault IN ('publisher','both') AND ad.approved THEN 'missing'
    ELSE 'unknown' END AS proof,
  CASE
    WHEN o.fault='publisher' THEN 'counterparty'
    WHEN cutoffs.material_due>=o.today THEN 'not_due'
    WHEN ad.sent<=cutoffs.material_due THEN 'on_time'
    WHEN EXISTS (SELECT FROM platform_access_interruptions i WHERE i.platform_id=o.platform_id
      AND i.lost_on<=cutoffs.material_due
      AND (i.restored_on IS NULL OR i.restored_on>cutoffs.material_due)) THEN 'access_lost'
    WHEN EXISTS (SELECT FROM booking_changes ch WHERE ch.booking_id=o.booking_id AND ch.original_start=o.start_date
      AND (ch.created_at AT TIME ZONE 'UTC')::date<=cutoffs.material_due
      AND (ch.decided_at IS NULL OR (ch.decided_at AT TIME ZONE 'UTC')::date>cutoffs.material_due)) THEN 'change_pending'
    WHEN ad.sent IS NOT NULL THEN 'late'
    WHEN cutoffs.frozen_on<=cutoffs.material_due THEN 'frozen'
    WHEN events.late_material OR (o.state='failed' AND o.fault IN ('advertiser','both')) THEN 'missing'
    ELSE 'unknown' END AS material
) result
CROSS JOIN LATERAL (
  SELECT count(*) FILTER (WHERE decision='on_time') AS timely,
    count(*) FILTER (WHERE decision IN ('on_time','late','missing')) AS total,
    jsonb_agg(jsonb_build_object('metric','decision','kind',kind,'submitted',submitted,
      'due',due,'actual',answered,'result',decision) ORDER BY submitted,kind,id) AS events
  FROM (
    SELECT id, 'publication' AS kind, (submitted_at AT TIME ZONE 'UTC')::date AS submitted,
      (reviewed_at AT TIME ZONE 'UTC')::date AS answered
    FROM booking_publications WHERE booking_id=o.booking_id
    UNION ALL
    SELECT id, 'report', (submitted_at AT TIME ZONE 'UTC')::date, (reviewed_at AT TIME ZONE 'UTC')::date
    FROM booking_reports WHERE booking_id=o.booking_id
  ) responses
  CROSS JOIN LATERAL (SELECT submitted+o.response_days AS due) deadline
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN o.fault='publisher' THEN 'counterparty'
      WHEN due>=o.today THEN 'not_due'
      WHEN answered<=due THEN 'on_time'
      WHEN answered IS NOT NULL THEN 'late'
      WHEN cutoffs.frozen_on<=due THEN 'frozen'
      WHEN o.fault IN ('advertiser','both') AND due<cutoffs.frozen_on THEN 'missing'
      ELSE 'unknown' END AS decision
  ) judged
) decisions
WHERE o.state<>'failed' OR o.fault IN ('publisher','advertiser','both');
