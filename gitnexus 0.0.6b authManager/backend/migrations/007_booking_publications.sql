-- Each corrected link is a new submission tied to an immutable ad version.
CREATE TABLE booking_publications (
    id serial PRIMARY KEY,
    booking_id integer NOT NULL,
    creative_version integer NOT NULL,
    submitted_by integer NOT NULL REFERENCES users,
    submitted_at timestamptz NOT NULL DEFAULT now(),
    publication_url varchar(2048) NOT NULL CHECK (publication_url ~ '^https?://[^[:space:]]+$'),
    note varchar(500) NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'submitted'
        CHECK (status IN ('submitted', 'changes_requested', 'confirmed')),
    reviewed_by integer REFERENCES users,
    reviewed_at timestamptz,
    comment varchar(1000) NOT NULL DEFAULT '',
    FOREIGN KEY (booking_id, creative_version)
        REFERENCES booking_creatives(booking_id, version) ON DELETE CASCADE,
    CHECK (reviewed_by <> submitted_by),
    CHECK (
        (status = 'submitted' AND reviewed_by IS NULL AND reviewed_at IS NULL AND comment = '') OR
        (status <> 'submitted' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
    ),
    CHECK (status <> 'changes_requested' OR length(trim(comment)) > 0)
);

CREATE UNIQUE INDEX booking_publications_current ON booking_publications(booking_id)
    WHERE status <> 'changes_requested';
CREATE INDEX booking_publications_history ON booking_publications(booking_id, id DESC);
