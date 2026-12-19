-- Existing metric-only requests keep their original price and currency.
ALTER TABLE placement_requests
    DROP CONSTRAINT placement_requests_pricing_model_check,
    ADD COLUMN price_period text CHECK (price_period IN ('daily','weekly','monthly')),
    ADD COLUMN metric text CHECK (metric IN ('cpm','cpc','cpa')),
    ADD COLUMN metric_rate numeric(10,2) CHECK (metric_rate > 0),
    ADD CONSTRAINT placement_tariff CHECK (
        pricing_model IN ('cpm','cpc','cpa','flat_rate','hybrid')
        AND (pricing_model IN ('flat_rate','hybrid')) = (price_period IS NOT NULL)
        AND (pricing_model = 'hybrid') = (metric IS NOT NULL)
        AND (pricing_model = 'hybrid') = (metric_rate IS NOT NULL)
    );

CREATE TABLE placement_proposals (
    id serial PRIMARY KEY,
    request_id integer NOT NULL REFERENCES placement_requests ON DELETE CASCADE,
    author_id integer NOT NULL REFERENCES users,
    start_date date NOT NULL,
    end_date date NOT NULL CHECK (end_date >= start_date),
    volume integer CHECK (volume > 0),
    calculated_total numeric(10,2) NOT NULL CHECK (calculated_total > 0),
    agreed_price numeric(10,2) NOT NULL CHECK (agreed_price > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (request_id, id)
);

CREATE TABLE platform_blocked_days (
    platform_id integer NOT NULL REFERENCES platforms ON DELETE CASCADE,
    day date NOT NULL,
    PRIMARY KEY (platform_id, day)
);

-- A booking references the exact terms both parties saw. Legacy rows remain untouched.
-- Single-element integer ranges allow a GiST constraint without installing btree_gist.
ALTER TABLE campaign_platforms
    ADD COLUMN placement_request_id integer UNIQUE,
    ADD COLUMN proposal_id integer,
    ADD FOREIGN KEY (placement_request_id, proposal_id)
        REFERENCES placement_proposals(request_id, id) MATCH FULL ON DELETE CASCADE,
    ADD CONSTRAINT placement_no_overlap EXCLUDE USING gist (
        int8range(platform_id::bigint, platform_id::bigint, '[]') WITH &&,
        daterange(start_date, end_date, '[]') WITH &&
    ) WHERE (placement_request_id IS NOT NULL AND status NOT IN ('cancelled','rejected'));
