const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../backend/services/platform/freePeriod');

test('first continuous period matches a daily scan across leap day and overlapping closures', () => {
  const date = n => new Date(Date.UTC(2028,1,1+n)).toISOString().slice(0,10);
  let seed = 29;
  const random = n => ((seed = (Math.imul(seed,1664525) + 1013904223) >>> 0) % n);
  for (let trial=0; trial<500; trial++) {
    const period = [1,7,30][random(3)];
    const minimum = 1 + random(11);
    const length = Math.ceil(minimum / period) * period;
    const lead = 1 + random(6);
    const from = random(10);
    const last = 20 + random(80);
    const schedule = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday']
      .map(() => ({closed: random(5) === 0}));
    const spans = Array.from({length:random(9)}, () => {
      const first = random(70);
      return {start:date(first),end:date(first+random(9))};
    });
    const blocked = [date(random(45))];
    const row = {today:date(0),advance_booking_days:lead,minimum_duration_days:minimum,
      availability_type:'scheduled',availability_schedule:JSON.stringify(Object.fromEntries(
        ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'].map((d,i)=>[d,schedule[i]]))),
      reserved:spans,blocked};
    let expected = null, streak = 0;
    for (let n=Math.max(from,lead); n<=last; n++) {
      const day = date(n);
      const unavailable = schedule[new Date(day).getUTCDay()].closed || blocked.includes(day) ||
        spans.some(span=>day>=span.start && day<=span.end);
      streak = unavailable ? 0 : streak + 1;
      if (streak === length) {
        expected = {start_date:date(n-length+1),end_date:day};
        break;
      }
    }
    const result = rules(row).suggest(date(from),date(last),period,1);
    assert.deepEqual(result.slot,expected,'trial '+trial);
  }
});
