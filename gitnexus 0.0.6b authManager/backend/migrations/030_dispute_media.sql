-- Keep the ordered manifest, never duplicate the blobs or capture drafts.
CREATE FUNCTION approved_ad_files(booking integer, ad_version integer) RETURNS jsonb
LANGUAGE sql STABLE STRICT AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'mime', f.mime, 'position', m.position)
    ORDER BY m.position), '[]'::jsonb)
  FROM booking_creative_media m
  JOIN booking_creative_files f ON (f.booking_id, f.id) = (m.booking_id, m.file_id)
  JOIN booking_creatives a ON (a.booking_id, a.version) = (m.booking_id, m.version)
  WHERE m.booking_id = booking AND m.version = ad_version AND a.status = 'approved'
$$;

-- Existing open cases already froze the approved version. Match that version
-- only. Leave historical rulings and cases without an approved ad untouched.
UPDATE booking_disputes d
SET evidence = jsonb_set(d.evidence, '{ads}', (
  SELECT jsonb_agg(CASE WHEN ad->>'status' = 'approved'
    THEN ad || jsonb_build_object('files', approved_ad_files(d.booking_id, (ad->>'version')::integer))
    ELSE ad END ORDER BY pos)
  FROM jsonb_array_elements(d.evidence->'ads') WITH ORDINALITY AS entries(ad, pos)
))
WHERE ruled_at IS NULL AND evidence->'ads' @> '[{"status":"approved"}]'::jsonb;
