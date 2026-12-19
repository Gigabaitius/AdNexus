-- Existing campaigns keep their original funding workflow. Planning drafts never hold funds.
ALTER TABLE campaigns ADD COLUMN planning_only boolean NOT NULL DEFAULT false;
ALTER TABLE campaigns ADD CONSTRAINT planning_campaign_stays_draft
    CHECK (NOT planning_only OR (status IS NOT DISTINCT FROM 'draft' AND visibility IS NOT DISTINCT FROM 'private'));

-- campaign_platforms fires booking notifications and changes delivery statistics.
-- A request for the owner's consideration is a separate, non-financial operation.
CREATE TABLE placement_requests (
    id serial PRIMARY KEY,
    campaign_id integer NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    platform_id integer NOT NULL REFERENCES platforms(id) ON DELETE CASCADE,
    recipient_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ad_format text NOT NULL CHECK (ad_format IN ('banner','native','video','audio','carousel','stories')),
    pricing_model text NOT NULL CHECK (pricing_model IN ('cpm','cpc','cpa')),
    unit_price numeric(10,2) NOT NULL CHECK (unit_price > 0),
    currency text NOT NULL CHECK (currency IN ('USD','EUR','GBP','RUB')),
    message varchar(1000) NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined')),
    created_at timestamptz NOT NULL DEFAULT now(),
    decided_at timestamptz,
    CHECK ((status = 'pending') = (decided_at IS NULL)),
    UNIQUE (campaign_id, platform_id)
);
CREATE INDEX placement_requests_inbox ON placement_requests (recipient_id, id DESC);
CREATE INDEX placement_requests_platform ON placement_requests (platform_id);
