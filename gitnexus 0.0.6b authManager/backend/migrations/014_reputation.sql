-- A return to a previous URL or owner must not revive another listing's score.
ALTER TABLE platforms ADD COLUMN reputation_version integer NOT NULL DEFAULT 1;
CREATE FUNCTION next_reputation_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.reputation_version := OLD.reputation_version + 1;
  RETURN NEW;
END;
$$;
CREATE TRIGGER platform_reputation_changed BEFORE UPDATE OF url, user_id, type, deleted_at ON platforms
  FOR EACH ROW WHEN (OLD.user_id IS DISTINCT FROM NEW.user_id OR OLD.type IS DISTINCT FROM NEW.type
    OR OLD.url IS DISTINCT FROM NEW.url OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
  EXECUTE FUNCTION next_reputation_version();

CREATE TABLE placement_identities (
  booking_id integer PRIMARY KEY REFERENCES campaign_platforms ON DELETE CASCADE,
  platform_id integer NOT NULL REFERENCES platforms,
  platform_version integer NOT NULL,
  advertiser integer NOT NULL REFERENCES users,
  publisher integer NOT NULL REFERENCES users,
  CHECK (advertiser <> publisher)
);
CREATE INDEX identity_platform ON placement_identities(platform_id,platform_version);
CREATE INDEX identity_advertiser ON placement_identities(advertiser);
-- Do not infer identity for historical placements lacking an agreed resource.
INSERT INTO placement_identities
SELECT b.id, p.id, p.reputation_version, c.user_id, r.recipient_id
FROM campaign_platforms b
JOIN platforms p ON p.id=b.platform_id
JOIN campaigns c ON c.id=b.campaign_id AND c.planning_only
JOIN placement_requests r ON r.id=b.placement_request_id AND r.campaign_id=c.id AND r.platform_id=p.id
JOIN placement_proposals t ON t.id=b.proposal_id AND t.request_id=r.id
WHERE t.platform_url=p.url AND p.user_id=r.recipient_id AND c.user_id<>p.user_id;

CREATE FUNCTION remember_placement_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO placement_identities
    SELECT NEW.id,p.id,p.reputation_version,c.user_id,r.recipient_id
    FROM placement_requests r JOIN campaigns c ON c.id=r.campaign_id AND c.planning_only
    JOIN platforms p ON p.id=r.platform_id AND p.user_id=r.recipient_id
    JOIN placement_proposals t ON t.request_id=r.id AND t.id=NEW.proposal_id
    WHERE r.id=NEW.placement_request_id AND r.platform_id=NEW.platform_id AND c.id=NEW.campaign_id
      AND c.user_id<>r.recipient_id AND t.platform_url=p.url;
  RETURN NEW;
END;
$$;
CREATE TRIGGER remember_placement_identity AFTER INSERT ON campaign_platforms
  FOR EACH ROW WHEN (NEW.placement_request_id IS NOT NULL) EXECUTE FUNCTION remember_placement_identity();

CREATE TABLE placement_feedback (
  id serial PRIMARY KEY,
  booking_id integer NOT NULL REFERENCES placement_identities ON DELETE CASCADE,
  author_id integer NOT NULL REFERENCES users,
  score smallint NOT NULL CHECK (score BETWEEN 1 AND 5),
  owner_score smallint CHECK (owner_score BETWEEN 1 AND 5),
  body varchar(500) NOT NULL CHECK (length(trim(body))>0),
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  moderation text NOT NULL CHECK (moderation IN ('normal','held','reported','hidden','approved','appeal')),
  revision integer NOT NULL DEFAULT 1,
  UNIQUE (booking_id,author_id)
);
CREATE INDEX feedback_queue ON placement_feedback(moderation,id);
CREATE TABLE feedback_actions (
  feedback_id integer NOT NULL REFERENCES placement_feedback ON DELETE CASCADE,
  revision integer NOT NULL,
  actor_id integer NOT NULL REFERENCES users,
  action text NOT NULL CHECK (action IN ('reported','hidden','approved','appeal')),
  reason varchar(500) NOT NULL CHECK (length(trim(reason))>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (feedback_id,revision)
);

-- Exactly one current outcome per placement, including the final round of appeal.
CREATE VIEW reputation_outcomes AS
SELECT i.*, s.state, s.today, s.fault, s.start_date, s.end_date, s.response_days,
  b.ad_format, t.material_days, d.opened_at, d.assigned_to,
  p.reputation_version=i.platform_version AND p.user_id=i.publisher AS same_listing,
  finish.final_day,
  finish.final_day + 14 AS review_until,
  s.state IN ('fulfilled','partial') AND s.accepted_amount>0 AND s.end_date<s.today
    AND EXISTS (SELECT FROM booking_publications pr WHERE pr.booking_id=b.id AND pr.status='confirmed') AS reviewable
FROM placement_identities i JOIN booking_settlement s ON s.booking_id=i.booking_id
JOIN campaign_platforms b ON b.id=i.booking_id
JOIN placement_proposals t ON t.id=b.proposal_id
JOIN platforms p ON p.id=i.platform_id
LEFT JOIN booking_disputes d ON d.id=s.case_id
LEFT JOIN booking_reports rep ON rep.booking_id=b.id AND rep.status='confirmed'
CROSS JOIN LATERAL (
  SELECT CASE WHEN d.round=1 THEN d.appeal_until+1
    WHEN d.round=2 THEN (d.ruled_at AT TIME ZONE 'UTC')::date
    ELSE (rep.reviewed_at AT TIME ZONE 'UTC')::date END AS final_day
) finish
WHERE s.state IN ('fulfilled','partial','failed');

-- A single side's submission stays private until both have submitted or time runs out.
CREATE VIEW feedback_visibility AS
SELECT f.*, o.advertiser, o.publisher, o.platform_id, o.same_listing, o.review_until,
  (o.reviewable AND (o.today>o.review_until OR EXISTS (
    SELECT FROM placement_feedback partner WHERE partner.booking_id=f.booking_id
      AND partner.author_id<>f.author_id))) AS released
FROM placement_feedback f JOIN reputation_outcomes o USING (booking_id);

-- Each nullable fact is an observed success or failure. NULL is never a failure.
CREATE VIEW placement_facts AS
SELECT o.booking_id, o.platform_id, o.advertiser, o.same_listing, o.final_day,
  CASE WHEN events.interrupted OR o.fault='advertiser' THEN NULL
    WHEN o.end_date < o.today THEN o.state='fulfilled' END AS fulfilled,
  CASE WHEN events.interrupted OR o.fault='advertiser' OR events.late_material
      OR ad.sent>o.start_date-coalesce(o.material_days,1) OR o.start_date>=o.today THEN NULL
    WHEN proof.sent IS NOT NULL THEN proof.sent<=o.start_date
    WHEN o.state='failed' AND o.fault IN ('publisher','both') AND ad.approved THEN false END AS on_time_proof,
  CASE WHEN events.interrupted OR o.fault='publisher' OR o.start_date-coalesce(o.material_days,1)>=o.today THEN NULL
    WHEN ad.sent IS NOT NULL THEN ad.sent<=o.start_date-coalesce(o.material_days,1)
    WHEN events.late_material OR (o.state='failed' AND o.fault IN ('advertiser','both')) THEN false END AS on_time_material,
  CASE WHEN events.interrupted OR o.fault='publisher' THEN 0 ELSE decisions.timely END AS timely_decisions,
  CASE WHEN events.interrupted OR o.fault='publisher' THEN 0 ELSE decisions.total END AS decision_count,
  (o.state='failed' AND o.fault IN ('publisher','both')) AS publisher_failure,
  (o.state='failed' AND o.fault IN ('advertiser','both')) AS advertiser_failure
FROM reputation_outcomes o
CROSS JOIN LATERAL (
  SELECT coalesce(bool_or(kind IN ('unreachable','change_pending')),false) AS interrupted,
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
    AND due < (o.opened_at AT TIME ZONE 'UTC')::date))
) decisions
-- An interruption removes timing data. It cannot erase an independent finding of fault.
WHERE (NOT events.interrupted AND o.state<>'failed') OR
  (o.state='failed' AND o.fault IN ('publisher','advertiser','both'));
