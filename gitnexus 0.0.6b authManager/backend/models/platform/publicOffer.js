// The catalog and the placement transaction must agree about publication and the current rate.
const formats = ['banner', 'native', 'video', 'audio', 'carousel', 'stories'];
const formatList = `array_remove(ARRAY[${formats.map(name =>
  `CASE WHEN af.supports_${name} THEN '${name}' END`).join(', ')}], NULL)`;

const rate = `CASE pp.pricing_model
  WHEN 'cpm' THEN pp.price_cpm
  WHEN 'cpc' THEN pp.price_cpc
  WHEN 'cpa' THEN pp.price_cpa
END`;

const joins = `FROM platforms p
  JOIN platform_moderation pm ON pm.platform_id = p.id
  JOIN platform_pricing pp ON pp.platform_id = p.id
  JOIN platform_ad_formats af ON af.platform_id = p.id`;
const published = `p.deleted_at IS NULL AND p.visibility = 'public'
  AND p.status = 'active' AND pm.moderation_status = 'approved'`;

module.exports = { formats, formatList, rate, joins, published };
