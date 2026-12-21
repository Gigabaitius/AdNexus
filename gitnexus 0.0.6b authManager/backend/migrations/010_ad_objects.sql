-- Submitted content is versioned independently from the campaign's planning fields.
CREATE TABLE campaign_ad_objects (
    campaign_id integer NOT NULL REFERENCES campaigns ON DELETE CASCADE,
    version integer NOT NULL CHECK (version > 0),
    kind text NOT NULL CHECK (kind IN ('product','service','website','channel','app')),
    name varchar(120) NOT NULL,
    offer varchar(1000) NOT NULL,
    destination varchar(2048) NOT NULL,
    represented_by text NOT NULL CHECK (represented_by IN ('self','client')),
    principal varchar(150) NOT NULL,
    evidence varchar(2000) NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','changes_requested','unavailable')),
    submitted_at timestamptz NOT NULL DEFAULT now(),
    reviewed_by integer REFERENCES users,
    reviewed_at timestamptz,
    retry_at timestamptz,
    comment varchar(500) NOT NULL DEFAULT '',
    PRIMARY KEY (campaign_id, version),
    CHECK ((status = 'pending') = (reviewed_at IS NULL)),
    CHECK ((status = 'pending') = (reviewed_by IS NULL)),
    CHECK ((status = 'unavailable') = (retry_at IS NOT NULL)),
    CHECK (represented_by <> 'client' OR length(trim(evidence)) > 0)
);

CREATE INDEX ad_object_queue ON campaign_ad_objects(submitted_at) WHERE status IN ('pending','unavailable');

-- Existing orders have no historical verification. Do not assign them a later review.
ALTER TABLE placement_requests ADD COLUMN object_version integer,
    ADD FOREIGN KEY (campaign_id, object_version) REFERENCES campaign_ad_objects(campaign_id, version);
