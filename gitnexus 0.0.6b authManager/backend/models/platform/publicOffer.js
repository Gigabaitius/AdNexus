// The catalog and the placement transaction must agree about publication and the current rate.
const periodDays = { daily: 1, weekly: 7, monthly: 30 };
const fixedFields = Object.keys(periodDays).map(period => 'flat_' + period);
const metrics = ['cpm', 'cpc', 'cpa'];
const priceFields = [...fixedFields, ...metrics];

const formats = ['banner', 'native', 'video', 'audio', 'carousel', 'stories'];
const formatList = `array_remove(ARRAY[${formats.map(name =>
  `CASE WHEN af.supports_${name} THEN '${name}' END`).join(', ')}], NULL)`;

const period = `CASE WHEN pp.pricing_model IN ('flat_rate','hybrid') THEN CASE
  WHEN pp.price_flat_daily > 0 THEN 'daily'
  WHEN pp.price_flat_weekly > 0 THEN 'weekly'
  WHEN pp.price_flat_monthly > 0 THEN 'monthly' END END`;
const metric = `CASE WHEN pp.pricing_model = 'hybrid' THEN CASE
  WHEN pp.price_cpm > 0 THEN 'cpm'
  WHEN pp.price_cpc > 0 THEN 'cpc'
  WHEN pp.price_cpa > 0 THEN 'cpa' END END`;
const metricRate = `CASE ${metric}
  WHEN 'cpm' THEN pp.price_cpm WHEN 'cpc' THEN pp.price_cpc WHEN 'cpa' THEN pp.price_cpa END`;
const rate = `CASE pp.pricing_model
  WHEN 'cpm' THEN pp.price_cpm
  WHEN 'cpc' THEN pp.price_cpc
  WHEN 'cpa' THEN pp.price_cpa
  ELSE CASE WHEN pp.pricing_model <> 'hybrid' OR (${metric}) IS NOT NULL THEN CASE ${period}
    WHEN 'daily' THEN pp.price_flat_daily
    WHEN 'weekly' THEN pp.price_flat_weekly
    WHEN 'monthly' THEN pp.price_flat_monthly END END
END`;

const joins = `FROM platforms p
  JOIN platform_moderation pm ON pm.platform_id = p.id
  JOIN platform_pricing pp ON pp.platform_id = p.id
  JOIN platform_ad_formats af ON af.platform_id = p.id`;
const published = `p.deleted_at IS NULL AND p.visibility = 'public'
  AND p.status = 'active' AND pm.moderation_status = 'approved'`;

module.exports = { periodDays, fixedFields, metrics, priceFields, formats, formatList, rate, period, metric, metricRate, joins, published };
