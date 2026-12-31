const { database } = require('../../config/database');
const offer = require('../../models/platform/publicOffer');
const { failed } = require('../campaign/bookingScope');
const { AppError, NotFoundError, ValidationError } = require('../../utils/errors');

const dayMs = 86400000;
const rules = require('./freePeriod');
const today = () => new Date().toISOString().slice(0, 10);
const iso = time => new Date(time).toISOString().slice(0, 10);
const dayCount = (start, end) => (Date.parse(end) - Date.parse(start)) / dayMs + 1;

// One read for the entire selection. Keep calendar notes and booking identities private.
async function inventory(ids, start, end, excludeBooking = null) {
  const rows = await database.all(`SELECT p.id, p.url, p.reputation_version, pp.currency, ${offer.period} AS period,
      to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD') AS today,
      av.availability_type, av.availability_schedule,
      av.advance_booking_days, ${offer.maximumDays} AS max_booking_duration_days, av.blackout_dates, av.booked_dates,
      ${offer.minimumDays} AS minimum_duration_days, pp.minimum_budget,
      ARRAY(SELECT to_char(day, 'YYYY-MM-DD') FROM platform_blocked_days
        WHERE platform_id = p.id AND day BETWEEN $2 AND $3) AS blocked,
      (SELECT coalesce(json_agg(json_build_object('start', start_date, 'end', end_date)), '[]')
        FROM campaign_platforms b WHERE platform_id = p.id AND id IS DISTINCT FROM $4::int
        AND status NOT IN ('cancelled','rejected') AND NOT ${failed}
        AND start_date <= $3 AND end_date >= $2) AS reserved
    ${offer.joins} JOIN platform_availability av ON av.platform_id = p.id
    WHERE p.id = ANY($1::int[]) AND ${offer.tradable}`, [ids, start, end, excludeBooking]);
  return new Map(rows.map(row => [row.id, {platform_version: row.reputation_version, period: row.period, currency: row.currency, ...rules(row)}]));
}

async function suggestions(items, materialDays) {
  if (!items.length) return [];
  const first = items.map(i => i.start_date).sort()[0];
  const last = items.map(i => i.end_date).sort().at(-1);
  const calendars = await inventory(items.map(i => i.platform_id), first, last);
  return items.map(item => {
    const calendar = calendars.get(item.platform_id);
    if (!calendar || (item.platform_version && item.platform_version !== calendar.platform_version)) {
      return {slot: null, reason: 'unavailable', conflicts: ['unavailable']};
    }
    // An accepted request keeps the original billing period even if the owner edits the listing.
    const period = item.price_period === undefined ? calendar.period : item.price_period;
    const option = calendar.suggest(item.start_date, item.end_date, offer.periodDays[period] || 1,
      materialDays ?? item.proposal?.material_days ?? 1, item.proposal, item.currency);
    const previous = item.proposal ? item.proposal.platform_version : item.requested_version;
    if (item.platform_version && previous !== item.platform_version && !option.conflicts.includes('address')) {
      option.conflicts.push('listing');
    }
    return option;
  });
}

async function availability(id, start, end, excludeBooking = null) {
  const row = (await inventory([id], start, end, excludeBooking)).get(id);
  if (!row) throw new NotFoundError('Platform unavailable');
  const {first, min_days, max_days, minimum_budget, currency, status} = row;
  const days = [];
  for (let time = Date.parse(start); time <= Date.parse(end); time += dayMs) {
    const day = iso(time);
    days.push({ day, status: status(day) });
  }
  return { first, min_days, max_days, minimum_budget, currency, days };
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
    // A move cannot change the duration. Refresh stale approvals so the two
    // parties can see the new limits and decline or withdraw the change.
    if (excludeBooking) throw new AppError('Booking duration no longer fits the platform limits.', 409);
    throw new ValidationError(`Choose between ${calendar.min_days} and ${calendar.max_days} days`);
  }
  const busy = calendar.days.find(slot => slot.status !== 'available');
  if (busy) throw new AppError(busy.day + ' is unavailable. Check available dates and propose a different period.', 409);
  return { count, minimum: Number(calendar.minimum_budget), currency: calendar.currency };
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

module.exports = { suggestions, month, block, check, releaseFailed };
