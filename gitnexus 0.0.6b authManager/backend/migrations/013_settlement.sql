ALTER TABLE campaigns ADD COLUMN settled_at timestamptz;
ALTER TABLE placement_proposals
  ADD COLUMN response_days integer NOT NULL DEFAULT 3 CHECK (response_days BETWEEN 1 AND 30),
  ADD COLUMN correction_days integer NOT NULL DEFAULT 3 CHECK (correction_days BETWEEN 1 AND 30),
  ADD COLUMN dispute_days integer NOT NULL DEFAULT 7 CHECK (dispute_days BETWEEN 1 AND 30);

-- Existing offers did not specify deadlines. Give participants a week after
-- upgrade before an old unresolved placement can enter the automatic queue.
ALTER TABLE placement_proposals ADD COLUMN grace_until date DEFAULT ((now() AT TIME ZONE 'UTC')::date + 7);
ALTER TABLE placement_proposals ALTER COLUMN grace_until DROP DEFAULT;

ALTER TABLE booking_reports
  ADD COLUMN source varchar(200) NOT NULL DEFAULT 'Publisher declaration' CHECK (length(trim(source)) > 0),
  ADD COLUMN proposed_amount numeric(12,2) CHECK (proposed_amount > 0);

-- A ruling is never overwritten by an appeal. Keep the evidence available even
-- after a listing is edited. Exclude private ad drafts and account data.
CREATE TABLE booking_disputes (
  id serial PRIMARY KEY,
  booking_id integer NOT NULL REFERENCES campaign_platforms ON DELETE CASCADE,
  round integer NOT NULL CHECK (round IN (1,2)),
  opened_by integer REFERENCES users,
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reason varchar(1500) NOT NULL CHECK (length(trim(reason)) > 0),
  evidence jsonb NOT NULL,
  assigned_to integer REFERENCES users,
  due_on date NOT NULL,
  overdue_notified_at timestamptz,
  ruled_at timestamptz,
  outcome text CHECK (outcome IN ('fulfilled','partial','failed')),
  accepted_amount numeric(12,2) CHECK (accepted_amount >= 0),
  fault text CHECK (fault IN ('advertiser','publisher','both','unknown','none')),
  explanation varchar(1500),
  appeal_until date,
  UNIQUE (booking_id, round),
  CHECK (assigned_to <> opened_by),
  CHECK ((ruled_at IS NULL AND outcome IS NULL AND accepted_amount IS NULL AND fault IS NULL
          AND explanation IS NULL AND appeal_until IS NULL) OR
         (ruled_at IS NOT NULL AND outcome IS NOT NULL AND accepted_amount IS NOT NULL
          AND assigned_to IS NOT NULL AND fault IS NOT NULL AND explanation IS NOT NULL
          AND (round = 1) = (appeal_until IS NOT NULL)))
);
CREATE INDEX booking_dispute_queue ON booking_disputes(due_on, id) WHERE ruled_at IS NULL;
CREATE TABLE dispute_statements (
  case_id integer NOT NULL REFERENCES booking_disputes ON DELETE CASCADE,
  author_id integer NOT NULL REFERENCES users,
  note varchar(1500) NOT NULL CHECK (length(trim(note)) > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (case_id, author_id)
);

-- All dates are inclusive UTC calendar dates. Silence only changes who must act.
CREATE VIEW booking_settlement AS
SELECT b.id AS booking_id, b.campaign_id, b.agreed_price, b.currency, b.start_date, b.end_date,
  t.response_days, t.correction_days, t.dispute_days, d.today,
  dispute.id AS case_id, dispute.round, dispute.assigned_to, dispute.fault,
  dispute.appeal_until, dispute.outcome AS ruling, dispute.accepted_amount AS ruling_amount,
  CASE WHEN b.status = 'cancelled' THEN 'cancelled'
       WHEN dispute.id IS NOT NULL THEN
         CASE WHEN dispute.ruled_at IS NULL THEN CASE WHEN dispute.round = 2 THEN 'appeal' ELSE 'disputed' END
              WHEN dispute.appeal_until >= d.today THEN 'appealable' ELSE dispute.outcome END
       WHEN report.status = 'confirmed' THEN
         CASE WHEN report.proposed_amount < b.agreed_price THEN 'partial' ELSE 'fulfilled' END
       ELSE 'open' END AS state,
  CASE WHEN b.status = 'cancelled' THEN 0::numeric
       WHEN dispute.id IS NOT NULL THEN
         CASE WHEN dispute.ruled_at IS NOT NULL AND (dispute.round = 2 OR dispute.appeal_until < d.today)
              THEN dispute.accepted_amount END
       WHEN report.status = 'confirmed' THEN coalesce(report.proposed_amount, b.agreed_price) END AS accepted_amount,
  CASE WHEN b.status = 'cancelled' THEN NULL
       WHEN dispute.id IS NOT NULL THEN CASE WHEN dispute.ruled_at IS NULL THEN dispute.due_on
         WHEN dispute.appeal_until >= d.today THEN dispute.appeal_until END
       WHEN report.status = 'confirmed' THEN NULL
       ELSE greatest(obligation.due_on, t.grace_until) END AS due_on,
  CASE WHEN dispute.id IS NULL AND b.status = 'approved' AND report.status IS DISTINCT FROM 'confirmed'
       THEN greatest(b.end_date + t.dispute_days, obligation.due_on, t.grace_until) END AS dispute_until,
  CASE WHEN dispute.id IS NOT NULL THEN CASE WHEN dispute.ruled_at IS NULL THEN 'moderator'
         WHEN dispute.appeal_until >= d.today THEN 'appeal' END
       WHEN b.status = 'cancelled' OR report.status = 'confirmed' THEN NULL
       WHEN report.status = 'submitted' THEN 'review_report'
       WHEN report.status = 'changes_requested' THEN 'correct_report'
       WHEN proof.status = 'confirmed' THEN 'submit_report'
       WHEN proof.status = 'submitted' THEN 'review_publication'
       WHEN proof.status = 'changes_requested' THEN 'correct_publication'
       ELSE 'missing_proof' END AS obligation
FROM campaign_platforms b
JOIN placement_proposals t ON t.id = b.proposal_id
CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE 'UTC')::date AS today) d
LEFT JOIN LATERAL (SELECT * FROM booking_disputes WHERE booking_id = b.id ORDER BY round DESC LIMIT 1) dispute ON true
LEFT JOIN LATERAL (SELECT * FROM booking_publications WHERE booking_id = b.id ORDER BY id DESC LIMIT 1) proof ON true
LEFT JOIN LATERAL (SELECT * FROM booking_reports WHERE booking_id = b.id ORDER BY version DESC LIMIT 1) report ON true
CROSS JOIN LATERAL (
  SELECT CASE
    WHEN report.status = 'confirmed' THEN NULL
    WHEN report.status = 'submitted' THEN (report.submitted_at AT TIME ZONE 'UTC')::date + t.response_days
    WHEN report.status = 'changes_requested' THEN (report.reviewed_at AT TIME ZONE 'UTC')::date + t.correction_days
    WHEN proof.status = 'confirmed' THEN greatest(b.end_date, (proof.reviewed_at AT TIME ZONE 'UTC')::date) + t.response_days
    WHEN proof.status = 'submitted' THEN (proof.submitted_at AT TIME ZONE 'UTC')::date + t.response_days
    WHEN proof.status = 'changes_requested' THEN (proof.reviewed_at AT TIME ZONE 'UTC')::date + t.correction_days
    ELSE b.end_date + t.dispute_days
  END AS due_on
) obligation;

-- Keep the full reserve during the appeal window. Both the budget display and
-- the transactional booking check use this view, with no additive refund writes.
CREATE OR REPLACE VIEW campaign_budget_summary AS
SELECT c.id AS campaign_id, totals.booked_total,
  c.budget_total - totals.booked_total AS budget_remaining
FROM campaigns c
CROSS JOIN LATERAL (
  SELECT coalesce(sum(coalesce(s.accepted_amount, b.agreed_price)), 0.00) AS booked_total
  FROM campaign_platforms b LEFT JOIN booking_settlement s ON s.booking_id = b.id
  WHERE b.campaign_id = c.id AND b.status NOT IN ('cancelled', 'rejected')
) totals WHERE c.planning_only;
