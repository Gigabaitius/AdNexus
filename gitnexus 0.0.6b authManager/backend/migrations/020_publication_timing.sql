-- Each ruling can attest to one original public post in its evidence snapshot.
-- Old rulings and cases without an independently readable timestamp stay unknown.
ALTER TABLE booking_disputes
  ADD COLUMN publication_id integer,
  ADD COLUMN published_at timestamptz,
  ADD COLUMN publication_source varchar(500),
  ADD FOREIGN KEY (booking_id,publication_id) REFERENCES booking_publications(booking_id,id),
  ADD CONSTRAINT publication_time_evidence CHECK (
    (publication_id IS NULL AND published_at IS NULL AND publication_source IS NULL) OR
    (publication_id IS NOT NULL AND published_at IS NOT NULL AND publication_source IS NOT NULL
      AND length(trim(publication_source))>0 AND ruled_at IS NOT NULL AND published_at<=ruled_at)
  );

-- Each nullable fact is an observed success or failure. NULL is never a failure.
CREATE OR REPLACE VIEW placement_facts AS
SELECT o.booking_id, o.platform_id, o.advertiser, o.same_listing, o.final_day,
  CASE WHEN o.fault='advertiser' THEN NULL
    WHEN o.end_date < o.today THEN o.state='fulfilled' END AS fulfilled,
  CASE WHEN o.fault='advertiser' OR events.late_material
      OR ad.sent>o.start_date-coalesce(o.material_days,1) OR o.start_date>=o.today THEN NULL
    WHEN proof.sent<=o.start_date THEN true
    WHEN events.change_pending OR EXISTS (SELECT FROM platform_access_interruptions i
      WHERE i.platform_id=o.platform_id AND i.lost_on<=o.start_date
        AND (i.restored_on IS NULL OR i.restored_on>o.start_date)) THEN NULL
    WHEN proof.sent IS NOT NULL THEN false
    WHEN o.state='failed' AND o.fault IN ('publisher','both') AND ad.approved THEN false END AS on_time_proof,
  CASE WHEN o.fault='publisher' OR o.start_date-coalesce(o.material_days,1)>=o.today THEN NULL
    WHEN ad.sent<=o.start_date-coalesce(o.material_days,1) THEN true
    -- A blocked handoff at the UTC cutoff is not a missed obligation.
    WHEN EXISTS (SELECT FROM platform_access_interruptions i WHERE i.platform_id=o.platform_id
      AND i.lost_on<=o.start_date-coalesce(o.material_days,1)
      AND (i.restored_on IS NULL OR i.restored_on>o.start_date-coalesce(o.material_days,1))) THEN NULL
    WHEN EXISTS (SELECT FROM booking_changes ch WHERE ch.booking_id=o.booking_id AND ch.original_start=o.start_date
      AND (ch.created_at AT TIME ZONE 'UTC')::date<=o.start_date-coalesce(o.material_days,1)
      AND (ch.decided_at IS NULL OR (ch.decided_at AT TIME ZONE 'UTC')::date>o.start_date-coalesce(o.material_days,1))) THEN NULL
    WHEN ad.sent IS NOT NULL THEN false
    WHEN events.late_material OR (o.state='failed' AND o.fault IN ('advertiser','both')) THEN false END AS on_time_material,
  CASE WHEN o.fault='publisher' THEN 0 ELSE decisions.timely END AS timely_decisions,
  CASE WHEN o.fault='publisher' THEN 0 ELSE decisions.total END AS decision_count,
  (o.state='failed' AND o.fault IN ('publisher','both')) AS publisher_failure,
  (o.state='failed' AND o.fault IN ('advertiser','both')) AS advertiser_failure
FROM reputation_outcomes o
-- A case freezes responses. An appeal cannot extend the time in which a party could respond.
LEFT JOIN booking_disputes original ON original.booking_id=o.booking_id AND original.round=1
CROSS JOIN LATERAL (
  SELECT coalesce(bool_or(kind='change_pending' AND original_start=o.start_date),false) AS change_pending,
    coalesce(bool_or(kind='material_late' AND original_start=o.start_date),false) AS late_material
  FROM booking_execution_events WHERE booking_id=o.booking_id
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
  SELECT count(*) FILTER (WHERE answered<=due) AS timely, count(*) AS total
  FROM (
    SELECT (submitted_at AT TIME ZONE 'UTC')::date + o.response_days AS due,
      (reviewed_at AT TIME ZONE 'UTC')::date AS answered
    FROM booking_publications WHERE booking_id=o.booking_id
    UNION ALL
    SELECT (submitted_at AT TIME ZONE 'UTC')::date + o.response_days,
      (reviewed_at AT TIME ZONE 'UTC')::date FROM booking_reports WHERE booking_id=o.booking_id
  ) responses
  WHERE due < o.today AND (answered IS NOT NULL OR (o.fault IN ('advertiser','both')
    AND due < (original.opened_at AT TIME ZONE 'UTC')::date))
) decisions
-- A manual observation about the public post cannot erase previously recorded handoffs.
WHERE o.state<>'failed' OR o.fault IN ('publisher','advertiser','both');
