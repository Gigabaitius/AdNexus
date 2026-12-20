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

const url = 'campaigns/calendar';
const read = (user, query = '') => market.api(url + '?' + query, user.token);
const on = (user, offset) => read(user, 'day=' + day(offset));
const booked = result => result.days.filter(row => row.total);
const month = offset => day(offset).slice(0, 7);

test('validates month, day, role, platform and page and defaults to the current UTC month', async () => {
  const user = await market.member('Member');
  assert.equal((await market.api(url)).status, 401);
  for (const q of ['month=2026-2', 'month=2026-13', 'month=0999-01', 'day=0001-01-01', 'day=2025-02-29',
    'month=2024-01&day=2024-02-01', 'page=0', 'platform_id=0', 'platform_id=abc', 'role=admin']) {
    assert.equal((await read(user, q)).status, 400, q);
  }
  const response = await fetch(origin + '/api/' + url, { headers: { Authorization: 'Bearer ' + user.token } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /private, no-store/);
  const current = await response.json();
  assert.equal(current.month, month(0));
  assert.equal(current.today, day(0));
  assert.deepEqual(current.platforms, []);
  assert.deepEqual(booked(current), []);
  assert.equal(current.month_total, 0);
  for (const [period, length] of [['1000-02', 28], ['2024-02', 29], ['2025-02', 28], ['9999-12', 31]]) {
    const result = await read(user, 'month=' + period);
    assert.equal(result.days.length, length);
    assert.equal(result.days[0].day, period + '-01');
    assert.equal(result.days.at(-1).day, period + '-' + length);
  }
});

test('both roles see all overlapping dates, original ranges and their own platform options only', async () => {
  const { user, partner, site, own, outgoing, incoming, start } = await sampleCalendar(market);
  const first = await on(user, start);
  assert.equal(first.status, 200, first.message);
  assert.equal(first.month, month(start));
  assert.equal(first.month_total, 2);
  assert.deepEqual(booked(first), [
    { day: day(start), total: 2, pending: 0 }, { day: day(start + 1), total: 1, pending: 0 }
  ]);
  assert.deepEqual(first.platforms, [{ id: own.id, name: own.name }, { id: site.id, name: site.name }]);
  assert.deepEqual(first.data[0], { id: outgoing.id, title: outgoing.title, platform_id: site.id, platform_name: site.name,
    start_date: day(start - 2), end_date: day(start + 1), role: 'advertiser', status: 'confirmed', pending_change: null,
    ad_format: 'native' });
  assert.equal(first.data[1].role, 'publisher');
  assert.equal(first.data[1].id, incoming.id);
  const before = await on(user, start - 1);
  assert.deepEqual(before.data, [first.data[0]]);
  assert.deepEqual(booked(before).map(row => row.day), [day(start - 2), day(start - 1)]);
  const empty = await on(user, start + 2);
  assert.equal(empty.month_total, 2);
  assert.deepEqual(empty.data, []);
  assert.deepEqual(empty.days, first.days);
  const query = 'month=' + month(start);
  const ownOnly = await read(user, query + '&role=publisher');
  assert.deepEqual(ownOnly.data, [first.data[1]]);
  assert.deepEqual(ownOnly.platforms, [first.platforms[0]]);
  assert.deepEqual((await read(user, query + '&platform_id=' + site.id)).data, [first.data[0]]);
  assert.deepEqual((await read(user, query + '&role=publisher&platform_id=' + site.id)).data, []);
  assert.deepEqual((await read(partner, query + '&role=advertiser')).data.map(row => row.id), [incoming.id]);
  assert.deepEqual((await read(user, 'month=2020-04')).platforms, first.platforms);
});

test('a participant never sees other clients of the same platform or their bookings', async () => {
  const owner = await market.member('Host');
  const buyer = await market.member('Buyer');
  const other = await market.member('Other');
  const outsider = await market.member('Reader');
  const site = await market.publish(owner);
  const offset = boundary();
  const mine = await reserve(market.api, buyer, owner, site, offset, 1);
  const theirs = await reserve(market.api, other, owner, site, offset + 1, 1);
  const query = 'month=' + month(offset) + '&platform_id=' + site.id + '&user_id=' + owner.id;
  const result = await read(buyer, query);
  assert.deepEqual(result.data.map(row => row.id), [mine.id]);
  assert.equal(result.days[1].total, 0);
  assert.ok(!JSON.stringify(result).includes(theirs.title));
  const unknown = await read(outsider, query);
  assert.deepEqual(unknown.platforms, []);
  assert.deepEqual(unknown.data, []);
  assert.deepEqual(booked(unknown), []);
  assert.deepEqual(unknown, await read(outsider, 'month=' + month(offset) + '&platform_id=2147483647'));
  assert.equal((await read(owner, query)).month_total, 2);
});

test('pending moves and cancellations leave original days booked until a decision', async () => {
  const owner = await market.member('Host');
  const buyer = await market.member('Buyer');
  const site = await market.publish(owner);
  const next = boundary();
  const item = await reserve(market.api, buyer, owner, site, next - 3, 2);
  const path = 'campaigns/bookings/' + item.id;
  const change = async options => {
    const result = await market.api(path + '/changes', buyer.token, { note: 'Private decision note', ...options });
    assert.equal(result.status, 201, result.message);
    return result.data.id;
  };
  const decide = async (change_id, decision) => {
    const result = await market.api(path + '/decision', owner.token, { change_id, decision });
    assert.equal(result.status, 200, result.message);
  };
  const move = await change({ previous_id: null, kind: 'reschedule', start_date: day(next) });
  const old = await on(owner, next - 3);
  assert.equal(old.data[0].pending_change, 'reschedule');
  assert.equal(old.data[0].status, 'pending');
  assert.ok(!JSON.stringify(old).includes('Private decision note'));
  assert.deepEqual(booked(old).map(d => d.pending), [1, 1]);
  assert.equal((await on(owner, next)).month_total, 0);
  await decide(move, 'approved');
  assert.equal((await on(buyer, next - 3)).month_total, 0);
  assert.deepEqual(booked(await on(buyer, next)).map(d => d.day), [day(next), day(next + 1)]);
  const cancel = await change({ previous_id: move, kind: 'cancel' });
  assert.equal((await on(owner, next)).data[0].pending_change, 'cancel');
  await decide(cancel, 'declined');
  assert.equal((await on(buyer, next)).data[0].status, 'confirmed');
  const retry = await change({ previous_id: cancel, kind: 'cancel' });
  await decide(retry, 'approved');
  for (const actor of [buyer, owner]) {
    const result = await on(actor, next);
    assert.equal(result.month_total, 0);
    assert.deepEqual(booked(result), []);
    assert.deepEqual(result.data, []);
  }
  const history = await market.api('campaigns/bookings?id=' + item.id, buyer.token);
  assert.equal(history.data[0].status, 'cancelled');
});

test('a booking spanning a leap month counts once and statuses follow the UTC day', async () => {
  const owner = await market.member('Host');
  const buyer = await market.member('Buyer');
  const item = await reserve(market.api, buyer, owner, await market.publish(owner));
  const moveClock = (first, last) => database.run(
    'UPDATE campaign_platforms SET start_date=$2, end_date=$3 WHERE id=$1', [item.id, first, last]);
  await moveClock('2024-01-31', '2024-03-01');
  const feb = await read(buyer, 'day=2024-02-29');
  assert.equal(feb.month_total, 1);
  assert.equal(feb.data[0].status, 'past');
  assert.equal(feb.days.length, 29);
  assert.ok(feb.days.every(row => row.total === 1));
  assert.deepEqual(booked(await read(buyer, 'month=2024-03')).map(d => d.day), ['2024-03-01']);
  await moveClock('2024-12-31', '2025-01-01');
  for (const date of ['2024-12-31', '2025-01-01']) {
    assert.deepEqual(booked(await read(owner, 'day=' + date)).map(d => d.day), [date]);
  }
  await moveClock(day(-2), day(0));
  assert.equal((await on(owner, 0)).data[0].status, 'ongoing');
  await moveClock(day(-2), day(-1));
  assert.equal((await on(owner, -1)).data[0].status, 'past');
});

test('month and day counts cover every booking even beyond the first agenda page', async () => {
  const buyer = await market.member('Buyer');
  const offset = boundary();
  const ids = [];
  let owner;
  for (let i = 0; i < 11; i++) {
    if (i % 3 === 0) owner = await market.member('Host');
    const site = await market.publish(owner);
    const item = await reserve(market.api, buyer, owner, site, offset, i === 0 ? 2 : 1);
    ids.push(item.id);
  }
  const first = await on(buyer, offset);
  const next = await read(buyer, 'day=' + day(offset) + '&page=2');
  assert.deepEqual(first.pagination, { page: 1, total: 11, limit: 10, totalPages: 2 });
  assert.equal(first.platforms.length, 11);
  assert.equal(first.days[0].total, 11);
  assert.equal(first.days[1].total, 1);
  assert.deepEqual(next.days, first.days);
  assert.deepEqual([...first.data, ...next.data].map(row => row.id), ids);
  const secondDay = await on(buyer, offset + 1);
  assert.equal(secondDay.month_total, 11);
  assert.equal(secondDay.pagination.total, 1);
  assert.equal(secondDay.data[0].id, ids[0]);
});
