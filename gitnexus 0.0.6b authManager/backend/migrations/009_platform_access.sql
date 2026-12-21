-- Intake can be paused while a publisher still has orders to fulfil.
ALTER TABLE platforms
  ADD COLUMN orders_paused boolean NOT NULL DEFAULT false,
  ADD COLUMN access_lost boolean NOT NULL DEFAULT false;
ALTER TABLE platform_verification ADD COLUMN renewal_method text
  CHECK (renewal_method IN ('manual', 'dns_record'));

-- Match existing listings without rewriting their URLs or invalidating their proof.
CREATE FUNCTION platform_resource(address text) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE
  addr text := split_part(split_part(regexp_replace(trim(address), '^https?://', '', 'i'), '?', 1), '#', 1);
  host text := split_part(addr, '/', 1);
  path text := btrim(substr(addr, length(host) + 1), '/');
BEGIN
  host := regexp_replace(lower(host), '^www[.]', '');
  host := regexp_replace(host, '[.]?:(80|443)$|[.]$', '');
  IF host IN ('t.me','telegram.me','telegram.dog') THEN
    path := regexp_replace(path, '^s/', '', 'i');
    RETURN 't.me/' || lower(split_part(path, '/', 1));
  END IF;
  RETURN host || '/' || path;
END;
$$;
CREATE INDEX platform_resource_lookup ON platforms(platform_resource(url)) WHERE deleted_at IS NULL;
