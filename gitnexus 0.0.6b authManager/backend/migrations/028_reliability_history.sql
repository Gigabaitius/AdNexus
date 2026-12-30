-- Keep the existing public columns and derive the explanation and count from
-- one decision per obligation. The first dispute freezes further submissions.
-- A later ruling of fault still counts independently of the missed deadlines.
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
    WHEN events.late_material OR ad.sent>cutoffs.material_due THEN 'late_material'
    WHEN proof.sent<=o.start_date THEN 'on_time'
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
