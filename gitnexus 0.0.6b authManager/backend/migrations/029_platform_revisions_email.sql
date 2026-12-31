-- A missing revision from a legacy client means exactly version one.
-- We cannot infer what such a client saw before this upgrade.
ALTER TABLE platform_moderation ADD COLUMN review_round integer NOT NULL DEFAULT 2 CHECK (review_round >= 0);
ALTER TABLE platform_moderation ALTER COLUMN review_round SET DEFAULT 0;
ALTER TABLE platform_pricing ADD COLUMN pricing_revision integer NOT NULL DEFAULT 2 CHECK (pricing_revision > 0);
ALTER TABLE platform_pricing ALTER COLUMN pricing_revision SET DEFAULT 1;

-- Preserve the mailbox and original address (also used by outstanding tokens).
-- Use Unicode lowercasing independent of the database server's OS locale.
CREATE FUNCTION account_email_key(address text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE WHEN strpos(address, '@') = 0 THEN address
    ELSE left(address, strpos(address, '@')) ||
         lower(substr(address, strpos(address, '@') + 1) COLLATE pg_c_utf8) END
$$;

-- Stop the whole migration before serving requests with ambiguous account keys.
-- Give the operator IDs only. Never merge accounts or choose a winner.
LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE collisions text;
BEGIN
  SELECT string_agg(ids, ', ' ORDER BY ids) INTO collisions FROM (
    SELECT array_agg(id ORDER BY id)::text AS ids FROM users
    GROUP BY account_email_key(email) HAVING count(*) > 1
  ) groups_by_email;
  IF collisions IS NOT NULL THEN
    RAISE EXCEPTION 'Conflicting email domains for user ID groups %. Verify mailbox ownership and resolve duplicates before retrying.', collisions;
  END IF;
END $$;
CREATE UNIQUE INDEX users_email_key_unique ON users (account_email_key(email));
