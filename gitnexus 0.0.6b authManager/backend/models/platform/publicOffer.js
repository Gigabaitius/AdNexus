// The catalog and the placement transaction must agree about publication and the current rate.
const { database } = require('../../config/database');
const { AppError } = require('../../utils/errors');
const { periodDays } = require('../../../frontend/js/placementPrice.mjs');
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

// A first request must allow at least one full billing period, respecting lead time.
// The calendar also checks occupancy before sending, proposing and confirming.
const intervalDays = `CASE ${period} WHEN 'weekly' THEN 7 WHEN 'monthly' THEN 30 ELSE 1 END`;
// The calendar, catalogue and pending changes all use inclusive booking days.
const minimumDays = 'greatest(pp.minimum_duration_days,1)';
const maximumDays = 'least(nullif(av.max_booking_duration_days,0),366)';
const bookingWindow = `
  to_char((now() AT TIME ZONE 'UTC')::date + greatest(av.advance_booking_days,1), 'YYYY-MM-DD') AS earliest_start,
  ceil(${minimumDays}::numeric / (${intervalDays}))::int * (${intervalDays}) AS required_days,
  ${maximumDays} AS maximum_days`;

const joins = `FROM platforms p
  JOIN platform_moderation pm ON pm.platform_id = p.id
  JOIN platform_pricing pp ON pp.platform_id = p.id
  JOIN platform_ad_formats af ON af.platform_id = p.id`;
const published = `p.deleted_at IS NULL AND p.visibility = 'public'
  AND p.status = 'active' AND pm.moderation_status = 'approved'`;

const tradable = `(${published} AND NOT p.orders_paused AND NOT p.access_lost AND EXISTS (
  SELECT 1 FROM current_platform_verification cv JOIN users seller ON seller.id = p.user_id
  WHERE cv.platform_id = p.id AND cv.ownership_verified AND seller.status = 'active' AND seller.email_verified))`;

// Recheck after obtaining the platform lock. A transaction can wait past proof expiry.
async function lockEligible(ids) {
  const rows = await database.all(`SELECT p.id FROM platforms p
    JOIN platform_moderation pm ON pm.platform_id = p.id
    JOIN platform_verification proof ON proof.platform_id = p.id
    JOIN users seller ON seller.id = p.user_id
    WHERE p.id = ANY($1::int[]) AND ${tradable} AND seller.status = 'active' AND seller.email_verified
      AND proof.expires_at > (clock_timestamp() AT TIME ZONE 'UTC')
    ORDER BY p.id FOR SHARE OF proof, seller`, [ids]);
  if (rows.length !== ids.length) throw new AppError('Platform unavailable. Check ownership and order intake.', 409);
}

module.exports = { minimumDays, maximumDays, bookingWindow, tradable, lockEligible, periodDays, fixedFields, metrics, priceFields, formats, formatList, rate, period, metric, metricRate, joins, published };
