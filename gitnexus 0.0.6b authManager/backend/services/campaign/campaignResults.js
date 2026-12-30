const { database } = require('../../config/database');
const { NotFoundError } = require('../../utils/errors');
const metrics = require('./reportMetrics');

const order = {
  impressions: 'impressions', clicks: 'clicks', conversions: 'conversions',
  ctr: 'clicks::numeric / NULLIF(impressions, 0)',
  conversion_rate: 'conversions::numeric / NULLIF(clicks, 0)'
};

// One request per platform per campaign, one confirmed report per booking.
// Filter on overlapping booking dates. Each report contains indivisible totals.
async function results(userId, campaignId, { from, to, format, sort, page }, all = false) {
  const limit = 10;
  const values = [userId, campaignId, from, to, format];
  if (!all) values.push(limit, (page - 1) * limit);
  const result = await database.get(`WITH owned AS (
      SELECT id FROM campaigns WHERE user_id = $1 AND id = $2 AND planning_only AND deleted_at IS NULL
    ), matched AS (
      SELECT b.id AS booking_id, p.id AS platform_id, p.name AS platform_name, r.ad_format,
        to_char(b.start_date, 'YYYY-MM-DD') AS start_date, to_char(b.end_date, 'YYYY-MM-DD') AS end_date,
        b.agreed_price::text AS agreed_price, coalesce(rep.proposed_amount,b.agreed_price)::text AS accepted_amount,
        r.currency, r.pricing_model, r.metric, t.volume,
        rep.version, rep.impressions, rep.clicks, rep.conversions
      FROM owned c JOIN campaign_platforms b ON b.campaign_id = c.id
      JOIN platforms p ON p.id = b.platform_id
      JOIN placement_requests r ON r.id = b.placement_request_id
      JOIN placement_proposals t ON t.id = b.proposal_id
      JOIN booking_reports rep ON rep.booking_id = b.id AND rep.status = 'confirmed'
      WHERE ($3::date IS NULL OR b.end_date >= $3) AND ($4::date IS NULL OR b.start_date <= $4)
        AND ($5::text IS NULL OR r.ad_format = $5)
    )
    SELECT (SELECT json_build_object('count', count(*), 'impressions', coalesce(sum(impressions),0),
        'clicks', coalesce(sum(clicks),0), 'conversions', coalesce(sum(conversions),0)) FROM matched) AS totals,
      COALESCE((SELECT json_agg(entry ORDER BY ranking DESC NULLS LAST, booking_id) FROM (
        SELECT *, ${order[sort]} AS ranking FROM matched
        ORDER BY ranking DESC NULLS LAST, booking_id ${all ? '' : 'LIMIT $6 OFFSET $7'}
      ) entry), '[]') AS data FROM owned`, values);
  if (!result) throw new NotFoundError('Campaign not found');
  const { totals, data } = result;
  const rows = data.map(({ ranking, volume, metric, ...entry }) => {
    const plan = metrics.plan(entry.pricing_model, metric, volume);
    return { ...metrics.compare(entry, plan), plan };
  });
  return { data: rows, totals: { ...totals, ...metrics.rates(totals) },
    pagination: { page, limit, total: totals.count, totalPages: Math.ceil(totals.count / limit) } };
}

module.exports = results;
