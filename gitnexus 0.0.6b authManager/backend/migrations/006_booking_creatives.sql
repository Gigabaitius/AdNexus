-- A campaign may have different ads and reviewers on different platforms.
-- Version numbers change only on resubmission. Revisions also detect stale draft edits.
CREATE TABLE booking_creatives (
    booking_id integer NOT NULL REFERENCES campaign_platforms ON DELETE CASCADE,
    version integer NOT NULL CHECK (version > 0),
    revision integer NOT NULL CHECK (revision >= version),
    author_id integer NOT NULL REFERENCES users,
    headline varchar(120) NOT NULL CHECK (length(trim(headline)) > 0),
    body varchar(2000) NOT NULL,
    cta varchar(40) NOT NULL,
    landing_url varchar(2048) NOT NULL,
    status text NOT NULL CHECK (status IN ('draft','submitted','changes_requested','approved')),
    updated_at timestamptz NOT NULL DEFAULT now(),
    submitted_at timestamptz,
    reviewed_at timestamptz,
    reviewer_id integer REFERENCES users,
    review_comment varchar(1000) NOT NULL DEFAULT '',
    PRIMARY KEY (booking_id, version),
    UNIQUE (booking_id, revision),
    CHECK ((status = 'draft') = (submitted_at IS NULL)),
    CHECK (status = 'draft' OR (body <> '' AND cta <> '' AND landing_url <> '')),
    CHECK ((status IN ('approved','changes_requested')) = (reviewed_at IS NOT NULL)),
    CHECK ((reviewer_id IS NULL) = (reviewed_at IS NULL)),
    CHECK (reviewer_id <> author_id),
    CHECK (status <> 'changes_requested' OR length(trim(review_comment)) > 0)
);
CREATE UNIQUE INDEX booking_creative_current ON booking_creatives(booking_id)
    WHERE status <> 'changes_requested';

-- Files are private to a booking. Unchanged media is shared between versions.
CREATE TABLE booking_creative_files (
    id serial PRIMARY KEY,
    booking_id integer NOT NULL REFERENCES campaign_platforms ON DELETE CASCADE,
    mime text NOT NULL CHECK (mime IN ('image/webp','audio/mpeg','audio/wav','video/mp4','video/webm')),
    bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 16777216),
    UNIQUE (booking_id, id)
);
CREATE TABLE booking_creative_media (
    booking_id integer NOT NULL,
    version integer NOT NULL,
    position smallint NOT NULL CHECK (position BETWEEN 1 AND 5),
    file_id integer NOT NULL,
    PRIMARY KEY (booking_id, version, position),
    FOREIGN KEY (booking_id, version) REFERENCES booking_creatives ON DELETE CASCADE,
    FOREIGN KEY (booking_id, file_id) REFERENCES booking_creative_files(booking_id, id) ON DELETE CASCADE
);
