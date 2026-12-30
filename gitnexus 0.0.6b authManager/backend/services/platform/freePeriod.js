// Treat dates as inclusive UTC days. Skip entire occupied spans, even for
// campaigns spanning many years. A weekly schedule repeats in every free gap.
const dayMs = 86400000;
const weekdays = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
const index = date => Date.parse(date.slice(0, 10)) / dayMs;
const iso = n => new Date(n * dayMs).toISOString().slice(0, 10);

function rules(row) {
  const schedule = JSON.parse(row.availability_schedule || '{}');
  const weekly = weekdays.map(name => row.availability_type !== 'scheduled' ||
    Boolean(schedule[name] && !schedule[name].closed));
  const open = n => weekly[new Date(n * dayMs).getUTCDay()];
  const legacy = JSON.parse(row.booked_dates || '[]').filter(item => !['cancelled','rejected'].includes(item.status));
  const ranges = [];
  function add(range, status) {
    const start = index(range.start_date ?? range.start);
    const end = index(range.end_date ?? range.end);
    ranges.push({start, end, status});
  }
  for (const range of row.reserved.concat(legacy)) add(range, 'booked');
  for (const day of row.blocked) add({start: day, end: day}, 'blocked');
  for (const range of JSON.parse(row.blackout_dates || '[]')) add(range, 'closed');

  const today = index(row.today);
  const lead = row.advance_booking_days ?? 1;
  const first = today + lead;
  const minimum = row.minimum_duration_days || 1;
  const maximum = Math.min(row.max_booking_duration_days || 366, 366);

  function status(date) {
    const n = index(date);
    const exception = ranges.find(r => n >= r.start && n <= r.end);
    if (exception && exception.status !== 'closed') return exception.status;
    if (n < first) return 'too_soon';
    return exception || !open(n) ? 'closed' : 'available';
  }

  function scheduled(start, length) {
    for (let i = 0; i < Math.min(length, 7); i++) if (!open(start + i)) return false;
    return true;
  }

  const sorted = ranges.slice().sort((a,b) => a.start - b.start);
  function search(from, to, length) {
    let cursor = from;
    function gap(last) {
      // Only seven possible starting weekdays, regardless of the size of the gap.
      for (let i = cursor; i < cursor + 7 && i + length - 1 <= last; i++) {
        if (scheduled(i, length)) return {start_date: iso(i), end_date: iso(i + length - 1)};
      }
      return null;
    }
    for (const span of sorted) {
      if (span.end < cursor) continue;
      if (span.start > to) break;
      const slot = gap(span.start - 1);
      if (slot) return slot;
      cursor = span.end + 1;
      if (cursor + length - 1 > to) return null;
    }
    return gap(to);
  }

  function suggest(start, end, period, materialDays, proposal, currency) {
    const from = Math.max(index(start), first, today + materialDays);
    const to = index(end);
    const length = Math.ceil(minimum / period) * period;
    const tooShort = length > maximum || from + length - 1 > to;
    const slot = tooShort ? null : search(from, to, length);
    const conflicts = [];
    const differentCurrency = currency && currency !== row.currency && Number(row.minimum_budget) > 0;
    if (differentCurrency) conflicts.push('currency');
    if (proposal) {
      const a = index(proposal.start_date);
      const b = index(proposal.end_date);
      const duration = b - a + 1;
      if (a < Math.max(first, today + (proposal.material_days || 1)) || duration < minimum ||
          duration > maximum || !search(a, b, duration)) conflicts.push('dates');
      if (!differentCurrency && Number(proposal.agreed_price) < Number(row.minimum_budget)) conflicts.push('minimum');
      if (proposal.platform_url && proposal.platform_url !== row.url) conflicts.push('address');
    }
    const reason = slot ? null : tooShort ? 'duration' : searchSchedule(from,length) ? 'occupied' : 'schedule';
    return { slot, reason, conflicts, earliest_start: iso(from), required_days: length, maximum_days: maximum,
      advance_days: lead, minimum_budget: Number(row.minimum_budget), currency: row.currency, url: row.url };
  }

  function searchSchedule(from,length) {
    for (let i=0; i<7; i++) if (scheduled(from+i,length)) return true;
    return false;
  }
  return {status, suggest, first: iso(first), min_days: minimum, max_days: maximum, minimum_budget: row.minimum_budget};
}
module.exports = rules;
