const { database } = require('../../config/database');
const offer = require('../../models/platform/publicOffer');
const { failed } = require('../campaign/bookingScope');
const { AppError, NotFoundError, ValidationError } = require('../../utils/errors');

const dayMs = 86400000;
const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const today = () => new Date().toISOString().slice(0, 10);
const iso = time => new Date(time).toISOString().slice(0, 10);
const dayCount = (start, end) => (Date.parse(end) - Date.parse(start)) / dayMs + 1;

// The baseline stores exceptions as JSON text. Never publish notes or booking identifiers.
function inRange(day, range) {
  const start = range.start_date ?? range.start;
  const end = range.end_date ?? range.end;
  return day >= start.slice(0, 10) && day <= end.slice(0, 10);
}

async function availability(id, start, end, excludeBooking = null) {
  const row = await database.get(`SELECT av.availability_type, av.availability_schedule,
      av.advance_booking_days, av.max_booking_duration_days, av.blackout_dates, av.booked_dates,
      pp.minimum_duration_days, pp.minimum_budget,
      ARRAY(SELECT to_char(day, 'YYYY-MM-DD') FROM platform_blocked_days
        WHERE platform_id = p.id AND day BETWEEN $2 AND $3) AS blocked,
      (SELECT coalesce(json_agg(json_build_object('start', start_date, 'end', end_date)), '[]')
        FROM campaign_platforms b WHERE platform_id = p.id AND id IS DISTINCT FROM $4::int
        AND status NOT IN ('cancelled','rejected') AND NOT ${failed}
        AND start_date <= $3 AND end_date >= $2) AS reserved
    ${offer.joins} JOIN platform_availability av ON av.platform_id = p.id
    WHERE p.id = $1 AND ${offer.tradable}`, [id, start, end, excludeBooking]);
  if (!row) throw new NotFoundError('Platform unavailable');

  const first = iso(Date.parse(today()) + (row.advance_booking_days ?? 1) * dayMs);
  const closed = JSON.parse(row.blackout_dates || '[]');
  const schedule = JSON.parse(row.availability_schedule || '{}');
  const bookings = row.reserved.concat(JSON.parse(row.booked_dates || '[]')
    .filter(b => !['cancelled', 'rejected'].includes(b.status)));

  function status(day, time) {
    if (bookings.some(b => inRange(day, b))) return 'booked';
    if (row.blocked.includes(day)) return 'blocked';
    if (day < first) return 'too_soon';
    if (closed.some(b => inRange(day, b))) return 'closed';
    if (row.availability_type === 'scheduled') {
      const hours = schedule[weekdays[new Date(time).getUTCDay()]];
      if (!hours || hours.closed) return 'closed';
    }
    return 'available';
  }

  const days = [];
  for (let time = Date.parse(start); time <= Date.parse(end); time += dayMs) {
    const day = iso(time);
    days.push({ day, status: status(day, time) });
  }
  return { first, min_days: row.minimum_duration_days || 1,
    max_days: Math.min(366, row.max_booking_duration_days || 366), minimum_budget: row.minimum_budget, days };
}

async function month(id, month = today().slice(0, 7), excludeBooking) {
  const start = month + '-01';
  const date = new Date(start);
  date.setUTCMonth(date.getUTCMonth() + 1, 0);
  return availability(id, start, iso(date), excludeBooking);
}

async function check(id, start, end, excludeBooking) {
  const count = dayCount(start, end);
  if (count < 1 || count > 366) throw new ValidationError('Choose between 1 and 366 days');
  const calendar = await availability(id, start, end, excludeBooking);
  if (count < calendar.min_days || count > calendar.max_days) {
    throw new ValidationError(`Choose between ${calendar.min_days} and ${calendar.max_days} days`);
  }
  const busy = calendar.days.find(slot => slot.status !== 'available');
  if (busy) throw new AppError(busy.day + ' is unavailable. Check the calendar.', 409);
  return { count, minimum: Number(calendar.minimum_budget) };
}

// The exclusion constraint works on stored statuses. Retire only overlapping
// final failures inside the transaction holding the platform lock, before the
// replacement is written. Keep the booking, its ruling and its evidence.
async function releaseFailed(id, start, end) {
  await database.run(`UPDATE campaign_platforms b SET status='rejected'
    WHERE b.platform_id=$1 AND b.status='approved' AND b.placement_request_id IS NOT NULL
      AND b.start_date <= $3 AND b.end_date >= $2 AND ${failed}`,[id,start,end]);
}

async function block(id, owner, { day, blocked }) {
  return database.withTransaction(async () => {
    // All calendar writers take this lock before checking availability.
    const platform = await database.get('SELECT id FROM platforms WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, owner]);
    if (!platform) throw new NotFoundError('Platform not found');
    if (day < today()) throw new ValidationError('Choose today or a future date');
    const { days } = await availability(id, day, day);
    if (blocked) {
      if (!['available', 'blocked'].includes(days[0].status)) throw new AppError('Date unavailable', 409);
      await database.run('INSERT INTO platform_blocked_days(platform_id, day) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, day]);
    } else {
      await database.run('DELETE FROM platform_blocked_days WHERE platform_id = $1 AND day = $2', [id, day]);
    }
  });
}

module.exports = { month, block, check, releaseFailed };
