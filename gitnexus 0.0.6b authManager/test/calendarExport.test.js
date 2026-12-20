const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day } = require('../testing/marketplace');
const { reserve } = require('../testing/reservations');
const { boundary, sampleCalendar } = require('../testing/placementCalendar');

let market, origin;
before(async () => {
  origin = await start();
  market = marketplace(origin);
});
after(stop);

const download = (user, query) => fetch(origin + '/api/campaigns/calendar.ics?' + query, {
  headers: user ? { Authorization: 'Bearer ' + user.token } : {}
});
const month = n => day(n).slice(0, 7);
const compact = n => day(n).replaceAll('-', '');

async function calendar(user, query) {
  const response = await download(user, query);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/calendar; charset=utf-8$/i);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(response.headers.get('cache-control'), /private, no-store/);
  const bytes = await response.arrayBuffer();
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  assert.ok(raw.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n'));
  assert.ok(raw.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!/[\r\n]/.test(raw.replaceAll('\r\n', '')));
  for (const line of raw.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
  const unfolded = raw.replaceAll('\r\n ', '');
  const events = [...unfolded.matchAll(/BEGIN:VEVENT\r\n([\s\S]*?)\r\nEND:VEVENT/g)].map(match => {
    const event = {};
    for (const line of match[1].split('\r\n')) {
      const colon = line.indexOf(':');
      assert.ok(colon > 0);
      const key = line.slice(0, colon);
      assert.ok(!Object.hasOwn(event, key), 'Duplicate property ' + key);
      event[key] = line.slice(colon + 1);
    }
    assert.match(event.DTSTAMP, /^\d{8}T\d{6}Z$/);
    assert.ok(event.UID);
    assert.equal(event.CLASS, 'PRIVATE');
    assert.equal(event.TRANSP, 'TRANSPARENT');
    assert.equal(event.STATUS, 'CONFIRMED');
    return event;
  });
  assert.ok(events.length);
  return { raw, events, filename: response.headers.get('content-disposition') };
}

test('calendar files enforce authentication, validation and booking visibility on each request', async () => {
  const { user, partner, site, outgoing, start } = await sampleCalendar(market);
  const other = await market.member('Other');
  const query = 'month=' + month(start) + '&platform_id=' + site.id;
  assert.equal((await download(null, query)).status, 401);
  for (const invalid of ['day=2026-02-29', 'month=2026-13', 'page=0', 'role=guest', 'platform_id=0',
    'month=2024-01&day=2024-02-01']) assert.equal((await download(user, invalid)).status, 400, invalid);
  const denied = await download(other, query + '&user_id=' + user.id);
  assert.equal(denied.status, 404);
  assert.equal(denied.headers.get('content-disposition'), null);
  const missing = await download(other, 'platform_id=2147483647');
  assert.deepEqual(await denied.json(), await missing.json());
  const separate = await reserve(market.api, other, partner, site, start + 5, 1);
  const buyerView = await calendar(user, query);
  assert.deepEqual(buyerView.events.map(e => e.SUMMARY), [outgoing.title + ' — ' + site.name]);
  assert.ok(!buyerView.raw.includes(separate.title));
  assert.equal((await calendar(partner, query)).events.length, 2);
  assert.equal((await download(user, query + '&role=publisher')).status, 404);
});

test('one all-day event per booking retains full dates across day, month, platform and role filters', async () => {
  const { user, partner, site, own, start } = await sampleCalendar(market);
  const all = await calendar(user, 'month=' + month(start));
  assert.equal(all.filename, 'attachment; filename="adnexus-placements-' + month(start) + '.ics"');
  assert.equal(all.events.length, 2);
  const [multi, single] = all.events;
  assert.notEqual(multi.UID, single.UID);
  assert.equal(multi['DTSTART;VALUE=DATE'], compact(start - 2));
  assert.equal(multi['DTEND;VALUE=DATE'], compact(start + 2));
  assert.equal(single['DTSTART;VALUE=DATE'], compact(start));
  assert.equal(single['DTEND;VALUE=DATE'], compact(start + 1));
  assert.equal(multi.SEQUENCE, '0');
  for (const [actor, query] of [[user, 'month=' + month(start - 1)], [user, 'day=' + day(start + 1)],
    [user, 'month=' + month(start) + '&role=advertiser'], [partner, 'day=' + day(start) + '&platform_id=' + site.id]]) {
    const result = await calendar(actor, query);
    assert.deepEqual(result.events.map(event => event.UID), [multi.UID]);
    assert.equal(result.events[0]['DTSTART;VALUE=DATE'], multi['DTSTART;VALUE=DATE']);
    assert.equal(result.events[0]['DTEND;VALUE=DATE'], multi['DTEND;VALUE=DATE']);
  }
  const one = await calendar(user, 'day=' + day(start) + '&role=publisher&platform_id=' + own.id);
  assert.equal(one.filename, 'attachment; filename="adnexus-placements-' + day(start) + '.ics"');
  assert.deepEqual(one.events.map(event => event.UID), [single.UID]);
});

test('Unicode lines fold by byte, text cannot inject calendar properties and private notes stay out', async () => {
  const { user, site, outgoing, start } = await sampleCalendar(market);
  const title = 'Город 🌍'.repeat(12) + ', тур; май\\июнь\r\nEND:VEVENT\nBEGIN:VALARM';
  const name = 'Журнал\rATTENDEE:example';
  await database.run('UPDATE campaigns SET title=$2, description=$3 WHERE id=$1',
    [outgoing.campaignId, title, 'Unpublished brief']);
  await database.run('UPDATE platforms SET name=$2 WHERE id=$1', [site.id, name]);
  const { events, raw } = await calendar(user, 'day=' + day(start + 1));
  assert.equal(events.length, 1);
  assert.ok(raw.includes('\r\n '));
  assert.equal(events[0].SUMMARY, 'Город 🌍'.repeat(12) + '\\, тур\\; май\\\\июнь\\nEND:VEVENT\\nBEGIN:VALARM — Журнал\\nATTENDEE:example');
  assert.doesNotMatch(raw, /\r\n(?:BEGIN:VALARM|ATTENDEE:|ORGANIZER:|URL:)|Unpublished brief|40\.25|EUR/);
});

test('rescheduling updates one UID and cancellations leave only the approved bookings in the next file', async () => {
  const { user, partner, outgoing, start, site } = await sampleCalendar(market);
  const path = 'campaigns/bookings/' + outgoing.id;
  const get = async () => (await calendar(user, 'month=' + month(start) + '&platform_id=' + site.id)).events[0];
  const initial = await get();
  const change = async fields => {
    const result = await market.api(path + '/changes', user.token, { note: 'Private change note', ...fields });
    assert.equal(result.status, 201, result.message);
    return result.data.id;
  };
  const approve = async change_id => {
    const result = await market.api(path + '/decision', partner.token, { decision: 'approved', change_id });
    assert.equal(result.status, 200, result.message);
  };
  const move = await change({ previous_id: null, kind: 'reschedule', start_date: day(start + 5) });
  const held = await get();
  assert.equal(held['DTSTART;VALUE=DATE'], initial['DTSTART;VALUE=DATE']);
  assert.match(held.DESCRIPTION, /Move requested/);
  assert.doesNotMatch(held.DESCRIPTION, /Private change note/);
  await approve(move);
  const moved = await get();
  assert.equal(moved['DTSTART;VALUE=DATE'], compact(start + 5));
  assert.equal(moved['DTEND;VALUE=DATE'], compact(start + 9));
  assert.doesNotMatch(moved.DESCRIPTION, /Move requested/);
  assert.equal((await download(user, 'day=' + day(start - 1))).status, 404);
  const cancel = await change({ previous_id: move, kind: 'cancel' });
  const pending = await get();
  assert.match(pending.DESCRIPTION, /Cancellation requested/);
  const revisions = [initial, held, moved, pending, await get()];
  assert.equal(new Set(revisions.map(row => row.UID)).size, 1);
  assert.deepEqual(revisions.map(row => row.SEQUENCE), ['0', '1', '2', '3', '3']);
  await approve(cancel);
  const after = await calendar(user, 'month=' + month(start));
  assert.equal(after.events.length, 1);
  assert.ok(!after.raw.includes(initial.UID));
  assert.equal((await download(user, 'day=' + day(start + 5))).status, 404);
});

test('exclusive end handles leap days, New Year and the last supported date', async () => {
  const owner = await market.member('Host');
  const buyer = await market.member('Buyer');
  const item = await reserve(market.api, buyer, owner, await market.publish(owner));
  for (const [first, end] of [['2024-02-29', '20240301'], ['2024-12-31', '20250101'], ['9999-12-31', undefined]]) {
    await database.run('UPDATE campaign_platforms SET start_date=$2, end_date=$2 WHERE id=$1', [item.id, first]);
    const [entry] = (await calendar(buyer, 'day=' + first)).events;
    assert.equal(entry['DTSTART;VALUE=DATE'], first.replaceAll('-', ''));
    assert.equal(entry['DTEND;VALUE=DATE'], end);
    assert.equal(entry.DURATION, end ? undefined : 'P1D');
  }
});

test('export from any agenda page includes all matching bookings exactly once in agenda order', async () => {
  const owner = await market.member('Host');
  const buyer = await market.member('Buyer');
  const site = await market.publish(owner);
  const first = boundary();
  const expected = [];
  for (let i = 10; i >= 0; i--) {
    const booking = await reserve(market.api, buyer, owner, site, first + i, 1);
    expected.unshift(booking.title + ' — ' + site.name);
  }
  const result = await calendar(buyer, 'month=' + month(first) + '&page=2');
  assert.deepEqual(result.events.map(event => event.SUMMARY), expected);
  assert.equal(new Set(result.events.map(event => event.UID)).size, 11);
});
