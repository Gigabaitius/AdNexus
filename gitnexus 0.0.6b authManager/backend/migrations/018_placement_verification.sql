-- The listing revision from 014 also changes on a return to the same URL or owner.
-- Only infer the initial revision for an unchanged listing. Older requests for
-- a replaced listing stay unbound until both parties agree on a new proposal.
ALTER TABLE placement_requests
  ADD COLUMN platform_version integer CHECK (platform_version > 0),
  ADD COLUMN requested_url text;
ALTER TABLE placement_proposals ADD COLUMN platform_version integer CHECK (platform_version > 0);

UPDATE placement_requests r SET platform_version = 1, requested_url = p.url
FROM platforms p WHERE r.platform_id = p.id AND r.recipient_id = p.user_id
  AND p.reputation_version = 1
  AND NOT EXISTS (SELECT FROM placement_proposals t WHERE t.request_id = r.id
    AND t.platform_url IS DISTINCT FROM p.url);
UPDATE placement_proposals t SET platform_version = 1
FROM placement_requests r WHERE t.request_id = r.id AND r.platform_version = 1
  AND t.platform_url = r.requested_url;

-- A retry reopens the same object version. A decision from a previous
-- queue entry must not be replayed after the one-hour delay.
ALTER TABLE campaign_ad_objects ADD COLUMN review_round integer NOT NULL DEFAULT 1 CHECK (review_round > 0);
UPDATE campaign_ad_objects SET review_round = 2 WHERE status = 'unavailable';
