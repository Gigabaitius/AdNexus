-- Planning orders share the campaigns table but never enter the funded
-- campaign workflow. Archiving only changes visibility for the advertiser.
ALTER TABLE campaigns DROP CONSTRAINT planning_campaign_stays_draft,
  DROP CONSTRAINT campaigns_status_check,
  ADD COLUMN archived_at timestamptz,
  ADD CONSTRAINT campaigns_status_check CHECK (
    status IN ('draft','pending_approval','active','paused','completed','rejected','archived')
    OR (planning_only AND status IN ('closing','cancelled')));

CREATE OR REPLACE TRIGGER award_loyalty_points_on_campaign_complete
  AFTER UPDATE OF status ON campaigns FOR EACH ROW WHEN (NOT NEW.planning_only)
  EXECUTE FUNCTION award_loyalty_points_on_campaign_complete();

-- The first request starts the campaign even if it was later withdrawn.
-- Preserve the actual dates instead of attributing old activity to the upgrade.
WITH history AS (
  SELECT c.id, min(r.created_at) AS started
  FROM campaigns c LEFT JOIN placement_requests r ON r.campaign_id=c.id
  WHERE c.planning_only GROUP BY c.id
)
UPDATE campaigns c SET
  status=CASE WHEN c.settled_at IS NOT NULL THEN 'completed'
              WHEN h.started IS NULL THEN 'draft'
              WHEN c.end_date < (now() AT TIME ZONE 'UTC')::date THEN 'closing'
              ELSE 'active' END,
  launched_at=h.started AT TIME ZONE 'UTC',
  completed_at=c.settled_at AT TIME ZONE 'UTC'
FROM history h WHERE c.id=h.id;

ALTER TABLE campaigns ADD CONSTRAINT planning_campaign_state CHECK (
  NOT planning_only OR (visibility IS NOT DISTINCT FROM 'private' AND status IS NOT NULL
    AND status IN ('draft','active','paused','closing','completed','cancelled')
    AND (settled_at IS NOT NULL)=(status IN ('completed','cancelled'))
    AND (archived_at IS NULL OR settled_at IS NOT NULL)));

CREATE INDEX planning_expiry ON campaigns(end_date,id)
  WHERE planning_only AND deleted_at IS NULL AND status IN ('active','paused');
CREATE INDEX planning_advertiser_list ON campaigns(user_id,id DESC)
  WHERE planning_only AND deleted_at IS NULL;

-- The read model and the final close guard use exactly the same obligations.
-- A provisional decision holds the full reserve through the appeal window.
CREATE VIEW campaign_commitments AS
SELECT r.campaign_id,r.id AS request_id,NULL::integer AS booking_id,r.platform_id,
  CASE WHEN w.last_day<d.today THEN 'expiry'
       WHEN c.status='closing' THEN CASE WHEN r.status='pending' THEN 'withdraw' ELSE 'end_terms' END
       WHEN c.status='paused' THEN 'resume_or_end'
       WHEN EXISTS (SELECT FROM ad_object_reports i WHERE i.campaign_id=r.campaign_id
         AND i.version=r.object_version AND i.state='pending') THEN 'page_review'
       WHEN EXISTS (SELECT FROM ad_object_reports i WHERE i.campaign_id=r.campaign_id
         AND i.version=r.object_version AND i.state IN ('changed_offer','redirect'))
         OR q.status='changes_requested' THEN CASE WHEN r.status='pending' THEN 'withdraw' ELSE 'end_terms' END
       WHEN q.status IN ('pending','unavailable') THEN 'object_recheck'
       WHEN r.status='pending' THEN 'request'
       WHEN w.author_id IS NULL THEN 'propose'
       WHEN w.author_id=c.user_id THEN 'publisher_terms'
       ELSE 'advertiser_terms' END AS reason,
  least(w.offer_until,w.last_day) AS due_on
FROM placement_requests r JOIN campaigns c ON c.id=r.campaign_id
JOIN negotiation_windows w ON w.request_id=r.id
LEFT JOIN current_order_rechecks q ON q.request_id=r.id
CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE 'UTC')::date AS today) d
WHERE c.planning_only AND r.status IN ('pending','accepted') AND r.closed_at IS NULL
  AND NOT EXISTS (SELECT FROM campaign_platforms b WHERE b.placement_request_id=r.id)
UNION ALL
SELECT s.campaign_id,b.placement_request_id,b.id,b.platform_id,
  CASE WHEN s.state IN ('disputed','appeal') AND NOT coalesce(
              independent_reviewer(b.id,s.round,s.assigned_to),false) THEN 'assign_reviewer'
       WHEN s.state<>'open' THEN s.state
       WHEN s.due_on<s.today THEN 'automatic_review'
       WHEN ch.status='pending' AND ch.author_id=c.user_id THEN 'publisher_change'
       WHEN ch.status='pending' THEN 'advertiser_change'
       WHEN x.kind='escalated' THEN 'assessment'
       WHEN x.kind IN ('issue','reply') AND x.actor_id=c.user_id THEN 'publisher_reply'
       WHEN x.kind IN ('issue','reply') THEN 'advertiser_reply'
       WHEN s.obligation<>'missing_proof' THEN s.obligation
       WHEN s.end_date<s.today THEN 'missing_proof'
       WHEN s.start_date<=s.today AND ad.status IS DISTINCT FROM 'approved' THEN 'missed_material'
       WHEN ad.status='submitted' THEN 'review_material'
       WHEN ad.status IS DISTINCT FROM 'approved' THEN 'prepare_material'
       ELSE 'publish' END AS reason,
  s.due_on
FROM booking_settlement s JOIN campaign_platforms b ON b.id=s.booking_id
JOIN campaigns c ON c.id=s.campaign_id
LEFT JOIN booking_execution x ON x.booking_id=b.id
LEFT JOIN LATERAL (SELECT status,author_id FROM booking_changes WHERE booking_id=b.id ORDER BY id DESC LIMIT 1) ch ON true
LEFT JOIN LATERAL (SELECT status FROM booking_creatives WHERE booking_id=b.id ORDER BY version DESC LIMIT 1) ad ON true
WHERE c.planning_only AND s.accepted_amount IS NULL;
