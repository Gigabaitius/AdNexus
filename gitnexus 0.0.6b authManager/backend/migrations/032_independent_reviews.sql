-- Even a withdrawn request records a commercial relationship with a publisher.
CREATE INDEX placement_campaign_recipient ON placement_requests(campaign_id,recipient_id);
CREATE FUNCTION campaign_outsider(campaign_key integer, actor_key integer)
RETURNS boolean LANGUAGE sql STABLE STRICT AS $$
  SELECT EXISTS (SELECT FROM campaigns WHERE id=campaign_key AND user_id<>actor_key)
    AND NOT EXISTS (SELECT FROM placement_requests
      WHERE campaign_id=campaign_key AND recipient_id=actor_key)
$$;

-- Use the same live check for the assignment, queue, evidence and final write.
CREATE FUNCTION independent_reviewer(booking_key integer, round_key integer, actor_key integer)
RETURNS boolean LANGUAGE sql STABLE STRICT AS $$
  SELECT EXISTS (SELECT FROM campaign_platforms b JOIN users u ON u.id=actor_key
    WHERE b.id=booking_key AND u.status='active' AND (u.is_moderator=1 OR u.is_admin=1)
      AND campaign_outsider(b.campaign_id,u.id))
    AND (round_key=1 OR NOT EXISTS (SELECT FROM booking_disputes d
      WHERE d.booking_id=booking_key AND d.round=1 AND d.assigned_to=actor_key))
$$;

-- Keep the original approval intact. One independent review per affected
-- request. A later reviewer joining the campaign can require a new round.
CREATE TABLE ad_order_rechecks (
  request_id integer NOT NULL REFERENCES placement_requests ON DELETE CASCADE,
  review_round integer NOT NULL CHECK (review_round>0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','changes_requested','unavailable')),
  reviewed_by integer REFERENCES users,
  reviewed_at timestamptz,
  retry_at timestamptz,
  review_checks jsonb,
  comment varchar(500) NOT NULL DEFAULT '',
  PRIMARY KEY (request_id, review_round),
  CHECK ((status='pending') = (reviewed_by IS NULL)),
  CHECK ((status='pending') = (reviewed_at IS NULL)),
  CHECK ((status='unavailable') = (retry_at IS NOT NULL))
);

CREATE VIEW current_order_rechecks AS
  SELECT DISTINCT ON (request_id) * FROM ad_order_rechecks ORDER BY request_id,review_round DESC;

CREATE FUNCTION flag_conflicted_orders(campaign_key integer)
RETURNS void LANGUAGE sql VOLATILE AS $$
  INSERT INTO ad_order_rechecks(request_id,review_round)
  SELECT r.id,o.review_round FROM placement_requests r
  JOIN campaign_ad_objects o ON o.campaign_id=r.campaign_id AND o.version=r.object_version
  LEFT JOIN current_order_rechecks q ON q.request_id=r.id
  WHERE r.campaign_id=campaign_key AND r.status IN ('accepted','pending') AND r.closed_at IS NULL
    AND o.status='approved' AND NOT EXISTS (SELECT FROM campaign_platforms b WHERE b.placement_request_id=r.id)
    AND ((q.status='approved' AND NOT campaign_outsider(r.campaign_id,q.reviewed_by))
      OR (q.request_id IS NULL AND (o.reviewed_by=r.recipient_id
        OR EXISTS (SELECT FROM ad_object_reports d WHERE d.campaign_id=r.campaign_id
          AND d.version=r.object_version AND d.reviewer_id=r.recipient_id)
        OR EXISTS (SELECT FROM ad_order_rechecks prior JOIN placement_requests x ON x.id=prior.request_id
          WHERE x.campaign_id=r.campaign_id AND x.object_version=r.object_version AND prior.reviewed_by=r.recipient_id))))
$$;
SELECT flag_conflicted_orders(id) FROM campaigns WHERE planning_only AND settled_at IS NULL;

ALTER TABLE booking_disputes
  ADD COLUMN evidence_revision integer NOT NULL DEFAULT 0,
  ADD COLUMN unassigned_notified_at timestamptz;

-- Only shared facts for this version and this request. The private mandate,
-- other publishers' messages and the identity of a reporter stay outside.
CREATE FUNCTION dispute_page_history(campaign_key integer, version_key integer)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('reason',reason,'at',created_at,
    'state',state,'decided_at',decided_at) ORDER BY id),'[]')
  FROM ad_object_reports WHERE campaign_id=campaign_key AND version=version_key
$$;

CREATE FUNCTION dispute_context(request_key integer)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'ad_object', CASE WHEN o.version IS NOT NULL THEN jsonb_build_object('version',o.version,
      'kind',o.kind,'name',o.name,'offer',o.offer,'destination',o.destination,
      'reviewed_at',o.reviewed_at,'rechecked_at',q.reviewed_at,
      'exact_destination',coalesce(q.review_checks,o.review_checks) #> '{page,confirmed}') END,
    'page_reviews',dispute_page_history(r.campaign_id,r.object_version),
    'messages', (CASE WHEN length(trim(r.message))>0 THEN jsonb_build_array(jsonb_build_object(
      'role','advertiser','at',r.created_at,'body',r.message)) ELSE '[]'::jsonb END)
      || (SELECT coalesce(jsonb_agg(jsonb_build_object('role',CASE WHEN m.author_id=r.recipient_id
        THEN 'publisher' ELSE 'advertiser' END,'at',m.created_at,'body',m.body) ORDER BY m.id),'[]')
        FROM placement_messages m WHERE m.request_id=r.id))
  FROM placement_requests r LEFT JOIN campaign_ad_objects o
    ON o.campaign_id=r.campaign_id AND o.version=r.object_version AND o.status='approved'
  LEFT JOIN current_order_rechecks q ON q.request_id=r.id AND q.status='approved'
  WHERE r.id=request_key
$$;

-- Do not rewrite closed decisions. Open forms must reload the additional facts.
UPDATE booking_disputes d SET evidence=d.evidence || dispute_context(b.placement_request_id),
  evidence_revision=1 FROM campaign_platforms b
  WHERE b.id=d.booking_id AND d.ruled_at IS NULL AND b.placement_request_id IS NOT NULL;

-- A monetary award without a confirmed publication is not a delivery score.
CREATE OR REPLACE VIEW placement_facts AS
SELECT o.booking_id, o.platform_id, o.advertiser, o.same_listing, o.final_day,
  CASE WHEN o.fault='advertiser' THEN NULL
    WHEN o.state IN ('fulfilled','partial') AND proof.sent IS NULL THEN NULL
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
