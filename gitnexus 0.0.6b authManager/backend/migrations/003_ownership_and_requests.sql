ALTER TABLE campaigns ADD COLUMN draft_version integer NOT NULL DEFAULT 1;
ALTER TABLE placement_requests DROP CONSTRAINT placement_requests_status_check;
ALTER TABLE placement_requests ADD CONSTRAINT placement_requests_status_check
    CHECK (status IN ('pending', 'accepted', 'declined', 'withdrawn'));

CREATE INDEX notifications_inbox ON notifications (user_id, id DESC) WHERE channel = 'in_app';

ALTER TABLE platform_verification
    ADD COLUMN ownership_method text CHECK (ownership_method IN ('manual', 'dns_record')),
    ADD COLUMN challenge_id uuid,
    ADD COLUMN proof_expires_at timestamptz,
    ADD COLUMN proof_submitted_at timestamptz,
    ADD COLUMN proof_note text,
    ADD COLUMN dns_checked_at timestamptz;

-- Older success flags came from placeholder checks. Preserve the underlying data,
-- but show a badge only when an actual ownership check has succeeded.
CREATE VIEW current_platform_verification AS
SELECT platform_id, ownership_method, analytics_verified, audience_verified, payment_verified,
    ownership_method IS NOT NULL AND ownership_verified IS TRUE AND verification_status = 'verified'
      AND expires_at > (now() AT TIME ZONE 'UTC') AS ownership_verified,
    CASE WHEN ownership_method IS NULL THEN 'unverified'
         WHEN verification_status = 'pending' AND proof_expires_at <= now() THEN 'expired'
         WHEN verification_status = 'verified' AND ownership_verified IS NOT TRUE THEN 'unverified'
         WHEN verification_status = 'verified' AND (expires_at IS NULL OR expires_at <= (now() AT TIME ZONE 'UTC')) THEN 'expired'
         ELSE verification_status END AS verification_status,
    CASE WHEN ownership_method IS NULL OR verification_status <> 'verified'
           OR ownership_verified IS NOT TRUE OR expires_at IS NULL OR expires_at <= (now() AT TIME ZONE 'UTC')
         THEN 0 ELSE verification_level END AS verification_level
FROM platform_verification;

CREATE FUNCTION reset_platform_ownership() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE platform_verification SET verification_status = 'unverified',
        verification_code = NULL, ownership_method = NULL, challenge_id = NULL,
        proof_expires_at = NULL, proof_submitted_at = NULL, proof_note = NULL,
        ownership_verified = false, verified_by = NULL, verification_level = 0, expires_at = NULL,
        verification_attempts = 0, dns_checked_at = NULL, last_verification_at = NULL
    WHERE platform_id = NEW.id;
    RETURN NEW;
END;
$$;

CREATE TRIGGER platform_identity_changed AFTER UPDATE OF url, type, user_id, deleted_at ON platforms
    FOR EACH ROW WHEN (OLD.url IS DISTINCT FROM NEW.url OR OLD.type IS DISTINCT FROM NEW.type
        OR OLD.user_id IS DISTINCT FROM NEW.user_id OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
    EXECUTE FUNCTION reset_platform_ownership();
