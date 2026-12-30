-- Each TXT token belongs to one owner and one immutable version. A renewal
-- leaves the prior proof in force until its original expiry.
CREATE TABLE ad_domain_proofs (
  campaign_id integer NOT NULL,
  version integer NOT NULL,
  owner_id integer NOT NULL REFERENCES users,
  host text NOT NULL,
  challenge_id uuid,
  code text,
  challenge_until timestamptz,
  retry_at timestamptz,
  result text CHECK (result IN ('checking','unavailable','missing')),
  verified_at timestamptz,
  valid_until timestamptz,
  PRIMARY KEY (campaign_id,version),
  FOREIGN KEY (campaign_id,version) REFERENCES campaign_ad_objects ON DELETE CASCADE,
  CHECK ((challenge_id IS NULL) = (code IS NULL)),
  CHECK ((challenge_id IS NULL) = (challenge_until IS NULL)),
  CHECK ((verified_at IS NULL) = (valid_until IS NULL))
);

-- Do not infer the results of individual checks for historical approvals.
-- NULL evidence is reserved for explicit erasure, never a new submission.
ALTER TABLE campaign_ad_objects ADD COLUMN review_checks jsonb,
  ADD COLUMN evidence_removed_at timestamptz,
  ALTER COLUMN evidence DROP NOT NULL,
  ADD CONSTRAINT evidence_erasure CHECK ((evidence IS NULL) = (evidence_removed_at IS NOT NULL));
