-- Append the instant when a decision became final. Unappealed rulings take
-- effect at midnight UTC after the last appeal day. Preserve existing feedback,
-- moderation decisions and the column order used by dependent views.
CREATE OR REPLACE VIEW reputation_outcomes AS
SELECT i.*, s.state, s.today, s.fault, s.start_date, s.end_date, s.response_days,
  b.ad_format, t.material_days, d.opened_at, d.assigned_to,
  p.reputation_version=i.platform_version AND p.user_id=i.publisher AS same_listing,
  finish.final_day,
  finish.final_day + 14 AS review_until,
  s.state IN ('fulfilled','partial') AND s.accepted_amount>0 AND s.end_date<s.today
    AND EXISTS (SELECT FROM booking_publications pr WHERE pr.booking_id=b.id AND pr.status='confirmed') AS reviewable,
  decision.final_at
FROM placement_identities i JOIN booking_settlement s ON s.booking_id=i.booking_id
JOIN campaign_platforms b ON b.id=i.booking_id
JOIN placement_proposals t ON t.id=b.proposal_id
JOIN platforms p ON p.id=i.platform_id
LEFT JOIN booking_disputes d ON d.id=s.case_id
LEFT JOIN booking_reports rep ON rep.booking_id=b.id AND rep.status='confirmed'
CROSS JOIN LATERAL (
  SELECT CASE WHEN d.round=1 THEN (d.appeal_until+1)::timestamp AT TIME ZONE 'UTC'
    WHEN d.round=2 THEN d.ruled_at
    ELSE rep.reviewed_at END AS final_at
) decision
CROSS JOIN LATERAL (
  SELECT (decision.final_at AT TIME ZONE 'UTC')::date AS final_day
) finish
WHERE s.state IN ('fulfilled','partial','failed');
