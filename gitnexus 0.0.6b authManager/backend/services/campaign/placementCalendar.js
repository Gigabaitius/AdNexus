const { database } = require('../../config/database');
const { today, tables, visible, canChange, bookingState } = require('./bookingScope');

// A pending change holds the original dates until approved. Never expose the
// platform's other customers, blocked days or the contents of the negotiation.
async function placementCalendar(userId, { month, day, role, platform_id, page }) {
  const limit = 10;
  const period = month || day?.slice(0, 7) || new Date().toISOString().slice(0, 7);
  const [year, number] = period.split('-').map(Number);
  const last = new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
  const scope = [visible, "b.status NOT IN ('cancelled', 'rejected')"];
  if (role) scope.push(role === 'advertiser' ? 'c.user_id = $1' : 'r.recipient_id = $1');
  const participant = scope.join(' AND ');

  // The grid and agenda share one snapshot. Page and day only narrow the agenda.
  // Keep the platform picker independent of month so it works across empty months.
  const result = await database.get(`WITH platforms_in_scope AS (
      SELECT DISTINCT p.id, p.name ${tables} WHERE ${participant}
    ), placements AS (
      SELECT b.id, c.title, p.id AS platform_id, p.name AS platform_name,
        CASE WHEN c.user_id = $1 THEN 'advertiser' ELSE 'publisher' END AS role,
        b.ad_format, b.start_date, b.end_date, ${bookingState} AS status, ch.kind AS pending_change
      ${tables}
      LEFT JOIN booking_changes ch ON ch.booking_id = b.id AND ch.status = 'pending' AND (${canChange})
      WHERE ${participant} AND ($2::int IS NULL OR p.id = $2)
        AND b.start_date <= $4::date AND b.end_date >= $3::date
    ), dates AS (
      SELECT $3::date + offset_days AS day FROM generate_series(0, $4::date - $3::date) offset_days
    ), counts AS (
      SELECT day, count(id) AS total, count(pending_change) AS pending
      FROM dates LEFT JOIN placements ON day BETWEEN start_date AND end_date GROUP BY day
    ), agenda AS (
      SELECT * FROM placements WHERE $5::date IS NULL OR $5 BETWEEN start_date AND end_date
    )
    SELECT to_char(${today}, 'YYYY-MM-DD') AS today,
      (SELECT coalesce(json_agg(site ORDER BY name, id), '[]') FROM platforms_in_scope site) AS platforms,
      (SELECT count(*)::int FROM placements) AS month_total,
      (SELECT json_agg(counts ORDER BY day) FROM counts) AS days,
      (SELECT count(*)::int FROM agenda) AS total,
      (SELECT coalesce(json_agg(item ORDER BY start_date, id), '[]') FROM (
        SELECT * FROM agenda ORDER BY start_date, id LIMIT $6 OFFSET $7
      ) item) AS data`,
  [userId, platform_id, period + '-01', last, day, limit, (page - 1) * limit]);
  const { total, ...calendar } = result;
  return { ...calendar, month: period, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

module.exports = placementCalendar;
