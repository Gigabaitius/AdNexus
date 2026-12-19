-- The original offer remains immutable. Keep the dates of each proposed change
-- even when a later move or cancellation supersedes them.
CREATE TABLE booking_changes (
    id serial PRIMARY KEY,
    booking_id integer NOT NULL REFERENCES campaign_platforms ON DELETE CASCADE,
    author_id integer NOT NULL REFERENCES users,
    kind text NOT NULL CHECK (kind IN ('reschedule', 'cancel')),
    original_start date NOT NULL,
    original_end date NOT NULL CHECK (original_end >= original_start),
    start_date date,
    end_date date,
    note varchar(500) NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'withdrawn')),
    decided_by integer REFERENCES users,
    decided_at timestamptz,
    CHECK (
        (kind = 'cancel' AND start_date IS NULL AND end_date IS NULL) OR
        (kind = 'reschedule' AND start_date IS NOT NULL AND end_date IS NOT NULL
            AND start_date <> original_start AND end_date - start_date = original_end - original_start)
    ),
    CHECK (
        (status = 'pending' AND decided_by IS NULL AND decided_at IS NULL) OR
        (status <> 'pending' AND decided_by IS NOT NULL AND decided_at IS NOT NULL
            AND (status = 'withdrawn') = (decided_by = author_id))
    )
);
CREATE UNIQUE INDEX booking_changes_pending ON booking_changes (booking_id) WHERE status = 'pending';
CREATE INDEX booking_changes_recent ON booking_changes (booking_id, id DESC);

-- Derive the available budget from the same rows checked at confirmation.
-- No balance or reservation is written to the payment tables.
CREATE VIEW campaign_budget_summary AS
    SELECT c.id AS campaign_id, totals.booked_total,
        c.budget_total - totals.booked_total AS budget_remaining
    FROM campaigns c
    CROSS JOIN LATERAL (
        SELECT COALESCE(sum(b.agreed_price), 0.00) AS booked_total FROM campaign_platforms b
        WHERE b.campaign_id = c.id AND b.status NOT IN ('cancelled', 'rejected')
    ) totals
    WHERE c.planning_only;
