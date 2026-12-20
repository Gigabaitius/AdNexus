-- Keep every submission and its decision. A report refers to the publication
-- for this booking, even when an earlier link was sent back for corrections.
ALTER TABLE booking_publications ADD UNIQUE (booking_id, id);

CREATE TABLE booking_reports (
    id serial PRIMARY KEY,
    booking_id integer NOT NULL,
    publication_id integer NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    impressions integer NOT NULL CHECK (impressions >= 0),
    clicks integer NOT NULL CHECK (clicks BETWEEN 0 AND impressions),
    conversions integer NOT NULL CHECK (conversions BETWEEN 0 AND clicks),
    note varchar(500) NOT NULL DEFAULT '',
    submitted_by integer NOT NULL REFERENCES users,
    submitted_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'submitted'
        CHECK (status IN ('submitted', 'changes_requested', 'confirmed')),
    reviewed_by integer REFERENCES users,
    reviewed_at timestamptz,
    comment varchar(1000) NOT NULL DEFAULT '',
    FOREIGN KEY (booking_id, publication_id)
        REFERENCES booking_publications(booking_id, id) ON DELETE CASCADE,
    UNIQUE (booking_id, version),
    CHECK (reviewed_by <> submitted_by),
    CHECK (
        (status = 'submitted' AND reviewed_by IS NULL AND reviewed_at IS NULL AND comment = '') OR
        (status <> 'submitted' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
    ),
    CHECK (status <> 'changes_requested' OR length(trim(comment)) > 0)
);

CREATE UNIQUE INDEX booking_reports_current ON booking_reports(booking_id)
    WHERE status <> 'changes_requested';
