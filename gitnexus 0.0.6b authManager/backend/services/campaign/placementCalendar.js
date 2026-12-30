const { database } = require('../../config/database');
const { failed, today, tables, visible, canChange, bookingState } = require('./bookingScope');

// A pending change holds the original dates until approved. Never expose the
// platform's other customers, blocked days or the contents of the negotiation.
function selection(userId, { month, day, role, platform_id }) {
  const period = month || day?.slice(0, 7) || new Date().toISOString().slice(0, 7);
  const [year, number] = period.split('-').map(Number);
  const last = new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
  const scope = [visible, `NOT ${failed}`, "b.status NOT IN ('cancelled', 'rejected')"];
  if (role) scope.push(role === 'advertiser' ? 'c.user_id = $1' : 'r.recipient_id = $1');
  const participant = scope.join(' AND ');
  const source = `${tables} JOIN booking_settlement s ON s.booking_id=b.id
      LEFT JOIN booking_changes ch ON ch.booking_id = b.id AND ch.status = 'pending' AND (${canChange})
      WHERE ${participant} AND ($2::int IS NULL OR p.id = $2)
        AND b.start_date <= $4::date AND b.end_date >= $3::date`;
  return { period, participant, source, values: [userId, platform_id, period + '-01', last, day] };
}

const dayFilter = '($5::date IS NULL OR $5 BETWEEN start_date AND end_date)';

async function list(userId, filters) {
  const { period, participant, source, values } = selection(userId, filters);
  const { page } = filters;
  const limit = 10;
  // The grid and agenda share one snapshot. Page and day only narrow the agenda.
  // Keep the platform picker independent of month so it works across empty months.
  const result = await database.get(`WITH platforms_in_scope AS (
      SELECT DISTINCT p.id, p.name ${tables} WHERE ${participant}
    ), placements AS (
      SELECT b.id, c.title, p.id AS platform_id, p.name AS platform_name,
        CASE WHEN c.user_id = $1 THEN 'advertiser' ELSE 'publisher' END AS role,
        b.ad_format, b.start_date, b.end_date, ${bookingState} AS status, ch.kind AS pending_change
      ${source}
    ), dates AS (
      SELECT $3::date + offset_days AS day FROM generate_series(0, $4::date - $3::date) offset_days
    ), counts AS (
      SELECT day, count(id) AS total, count(pending_change) AS pending
      FROM dates LEFT JOIN placements ON day BETWEEN start_date AND end_date GROUP BY day
    ), agenda AS (
      SELECT * FROM placements WHERE ${dayFilter}
    )
    SELECT to_char(${today}, 'YYYY-MM-DD') AS today,
      (SELECT coalesce(json_agg(site ORDER BY name, id), '[]') FROM platforms_in_scope site) AS platforms,
      (SELECT count(*)::int FROM placements) AS month_total,
      (SELECT json_agg(counts ORDER BY day) FROM counts) AS days,
      (SELECT count(*)::int FROM agenda) AS total,
      (SELECT coalesce(json_agg(item ORDER BY start_date, id), '[]') FROM (
        SELECT * FROM agenda ORDER BY start_date, id LIMIT $6 OFFSET $7
      ) item) AS data`,
  [...values, limit, (page - 1) * limit]);
  const { total, ...calendar } = result;
  return { ...calendar, month: period, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

// One snapshot across all pages. Keep the date arithmetic in PostgreSQL so
// neither the server time zone nor daylight saving can shift an all-day event.
async function exportEvents(userId, filters) {
  const { period, source, values } = selection(userId, filters);
  const events = await database.all(`WITH placements AS (
      SELECT b.id, c.title, p.name AS platform_name, b.ad_format, b.start_date, b.end_date,
        ch.kind AS pending_change, to_char(r.created_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS') AS request_stamp
      ${source}
    )
    SELECT id, title, platform_name, ad_format, pending_change, request_stamp,
      to_char(start_date, 'YYYYMMDD') AS first_day,
      CASE WHEN end_date < DATE '9999-12-31' THEN to_char(end_date + 1, 'YYYYMMDD') END AS exclusive_end,
      end_date - start_date + 1 AS duration,
      (SELECT (count(*) + count(decided_at))::int FROM booking_changes
        WHERE booking_id = placements.id) AS sequence
    FROM placements WHERE ${dayFilter} ORDER BY start_date, id`, values);
  return { events, filename: 'adnexus-placements-' + (filters.day || period) + '.ics' };
}

module.exports = { list, exportEvents };
