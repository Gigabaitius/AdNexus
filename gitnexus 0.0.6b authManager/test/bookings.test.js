const { approveObject } = require('../testing/adObjects');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, unique } = require('../testing/marketplace');

let market, api, owner, buyer, third, fixed, hybrid, normal;
before(async () => {
  market = marketplace(await start());
  api = market.api;
  owner = await market.member('Owner');
  buyer = await market.member('Buyer');
  third = await market.member('Reader');
  fixed = await market.publish(owner, { pricing_model: 'flat_rate', pricing: { flat_weekly: 50 } });
  hybrid = await market.publish(owner, { pricing_model: 'hybrid', pricing: { flat_daily: 5.25, cpm: 10.01 } });
  normal = await market.publish(owner, { availability: { advance_booking_days: 3, max_booking_duration_days: 5 } });
});
after(stop);

async function campaign(budget = 500) {
  const result = await api('campaigns/drafts', buyer.token, { title: unique('Campaign'), budget_total: budget,
    objective: 'traffic', currency: 'EUR', start_date: day(0), end_date: day(110) });
  assert.equal(result.status, 201, result.error);
  await approveObject(api, buyer.token, result.data.id);
  return result.data;
}

const requests = 'campaigns/requests';
async function listing(item) {
  const response = await api('platforms/search?ids=' + item.id);
  return { id: item.id, format: 'native', ...response.data[0].pricing };
}
async function request(item, draft, accept = true, publisher = owner) {
  const sent = await api(requests, buyer.token, { object_version: 1, campaignId: (draft || await campaign()).id, platforms: [await listing(item)] });
  assert.equal(sent.status, 201, sent.error || sent.message);
  const id = sent.data[0].id;
  if (accept) assert.equal((await api(requests + '/' + id, publisher.token, { status: 'accepted' })).status, 200);
  return id;
}
const propose = (id, from, to, options = {}, author = buyer) => api(requests + '/' + id + '/proposals',
  author.token, { start_date: day(from), end_date: day(to), previous_id: null, ...options });
const book = (id, offer, user = owner) => api(requests + '/' + id + '/book', user.token, { proposal_id: offer });
const availability = item => 'platforms/' + item.id + '/availability';
const block = (item, offset, blocked, user = owner) => api(availability(item), user.token, { day: day(offset), blocked }, 'PUT');
async function slot(item, offset) {
  const result = await api(availability(item) + '?month=' + day(offset).slice(0, 7));
  assert.equal(result.status, 200, result.message);
  return result.data.days.find(s => s.day === day(offset));
}

test('tariffs reject incomplete components, mixed units and changes before submission', async () => {
  const path = 'platforms/' + hybrid.id + '/pricing';
  for (const data of [{ pricing_model: 'flat_rate' }, { price_cpm: 0 }, { price_cpc: 1, price_cpm: 2 },
    { price_flat_monthly: 0.001 }]) {
    assert.equal((await api(path, owner.token, data, 'PUT')).status, 400);
  }
  const offer = await listing(hybrid);
  assert.deepEqual([offer.rate, offer.period, offer.metric, offer.metricRate], [5.25, 'daily', 'cpm', 10.01]);
  const draft = await campaign();
  for (const change of [{ period: 'weekly' }, { metricRate: 1 }, { metric: 'cpc' }]) {
    const result = await api(requests, buyer.token, { object_version: 1, campaignId: draft.id, platforms: [{ ...offer, ...change }] });
    assert.equal(result.status, 409);
  }
  assert.equal((await api('platforms/search?model=flat_rate&maxPrice=49')).pagination.total, 0);
});

test('both sides negotiate a frozen hybrid price and only the counterparty can book the latest offer', async () => {
  const id = await request(hybrid);
  const path = 'platforms/' + hybrid.id + '/pricing';
  assert.equal((await api(path, owner.token, { price_cpm: 30 }, 'PUT')).status, 200);
  assert.equal((await listing(hybrid)).metricRate, 30);
  assert.equal((await propose(id, 4, 5, { volume: 500 }, third)).status, 404);
  assert.equal((await propose(id, 4, 5)).status, 400);
  assert.equal((await propose(id, 4, 5, { volume: 500, agreed_price: 1.111 })).status, 400);
  const initial = await propose(id, 4, 5, { volume: 500 });
  assert.equal(initial.status, 201, initial.message);
  assert.equal(initial.data.calculated_total, '15.51');
  assert.equal((await book(id, initial.data.id, buyer)).status, 409);
  assert.equal((await book(id, initial.data.id, third)).status, 404);
  const counter = await propose(id, 5, 6, { previous_id: initial.data.id, volume: 1000, agreed_price: 20 }, owner);
  assert.equal(counter.status, 201, counter.message);
  assert.equal((await book(id, initial.data.id)).status, 409);
  assert.equal((await propose(id, 4, 5, { volume: 500 })).status, 409);
  const confirmed = await book(id, counter.data.id, buyer);
  assert.equal(confirmed.status, 201, confirmed.message);
  assert.equal(confirmed.data.agreed_price, '20.00');
  assert.equal(confirmed.data.payment_status, 'pending');
  assert.equal((await book(id, counter.data.id, buyer)).status, 409);
  assert.equal((await propose(id, 7, 8, { volume: 1000, previous_id: counter.data.id })).status, 409);
  const inbox = (await api(requests + '?box=incoming', owner.token)).data.find(r => r.id === id);
  assert.equal(inbox.status, 'booked');
  assert.equal(inbox.proposal.mine, true);
  assert.equal(inbox.budget_total, undefined);
  const row = await database.get(`SELECT c.status, b.platform_approved, b.paid_amount, b.pricing_details
    FROM campaigns c JOIN campaign_platforms b ON b.campaign_id = c.id WHERE b.id = $1`, [inbox.booking_id]);
  assert.equal(row.status, 'active');
  assert.equal(row.platform_approved, true);
  assert.equal(row.paid_amount, '0.00');
  assert.equal(JSON.parse(row.pricing_details).metric_rate, '10.01');
  assert.deepEqual(await slot(hybrid, 6), { day: day(6), status: 'booked' });
  assert.equal((await block(hybrid, 5, true)).status, 409);
});

test('availability is checked at proposal and confirmation, including legacy exceptions', async () => {
  assert.equal((await api(availability(normal) + '?month=2026-13')).status, 400);
  assert.equal((await api(availability(normal) + '?month=2028-02')).data.days.length, 29);
  assert.equal((await slot(normal, 2)).status, 'too_soon');
  const pending = await request(normal, null, false);
  assert.equal((await propose(pending, 9, 10, { volume: 1000 })).status, 409);
  const id = await request(normal);
  for (const [from, to, status] of [[2, 4, 409], [9, 14, 400], [9, 8, 400], [109, 111, 400]]) {
    assert.equal((await propose(id, from, to, { volume: 1000 })).status, status);
  }
  assert.equal((await block(normal, 9, true, third)).status, 404);
  const offer = await propose(id, 8, 9, { volume: 1000 });
  assert.equal(offer.status, 201, offer.message);
  assert.equal((await block(normal, 9, true)).status, 200);
  assert.equal((await slot(normal, 9)).status, 'blocked');
  assert.equal((await book(id, offer.data.id)).status, 409);
  assert.equal((await block(normal, 9, false)).status, 200);
  await database.run('UPDATE platform_availability SET blackout_dates=$2, booked_dates=$3 WHERE platform_id=$1',
    [normal.id, JSON.stringify([{ start: day(8), end: day(8), reason: 'Private' }]),
      JSON.stringify([{ start_date: day(9), end_date: day(9), status: 'approved' }])]);
  assert.deepEqual(await slot(normal, 8), { day: day(8), status: 'closed' });
  assert.deepEqual(await slot(normal, 9), { day: day(9), status: 'booked' });
  assert.equal((await book(id, offer.data.id)).status, 409);
});

test('concurrent bookings cannot share the last day, adjacent weeks remain available', async () => {
  const a = await request(fixed);
  const b = await request(fixed);
  assert.equal((await propose(a, 10, 15)).status, 400);
  assert.equal((await propose(a, 10, 16, { volume: 1 })).status, 400);
  const first = await propose(a, 10, 16);
  const second = await propose(b, 16, 22);
  assert.equal(first.data.calculated_total, '50.00');
  const results = await Promise.all([book(a, first.data.id), book(b, second.data.id)]);
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
  const next = await request(fixed);
  const adjacent = await propose(next, 23, 36);
  assert.equal(adjacent.data.calculated_total, '100.00');
  assert.equal((await book(next, adjacent.data.id)).status, 201);
});

test('concurrent bookings on different platforms respect one campaign budget', async () => {
  const draft = await campaign(75);
  const a = await request(fixed, draft);
  const b = await request(normal, draft);
  const first = await propose(a, 50, 56);
  const second = await propose(b, 50, 50, { volume: 5000 });
  const results = await Promise.all([book(a, first.data.id), book(b, second.data.id)]);
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
  assert.match(results.find(r => r.status === 409).message, /budget/);
});

test('PostgreSQL rejects a conflicting insert even outside the booking service', async () => {
  const first = await request(fixed);
  const other = await request(fixed);
  const a = await propose(first, 65, 71);
  const b = await propose(other, 71, 77);
  assert.equal((await book(first, a.data.id)).status, 201);
  await assert.rejects(database.run(`INSERT INTO campaign_platforms
      (campaign_id, platform_id, placement_request_id, proposal_id, start_date, end_date,
       agreed_price, pricing_model, created_by)
    SELECT r.campaign_id, r.platform_id, r.id, t.id, t.start_date, t.end_date,
      t.agreed_price, r.pricing_model, r.recipient_id
    FROM placement_proposals t JOIN placement_requests r ON r.id = t.request_id WHERE t.id = $1`,
  [b.data.id]), { code: '23P01', constraint: 'placement_no_overlap' });
  assert.equal((await slot(fixed, 72)).status, 'available');
});

test('one revision wins and a concurrent calendar block cannot coexist with a booking', async () => {
  const id = await request(hybrid);
  const revisions = await Promise.all([propose(id, 80, 80, { volume: 100 }),
    propose(id, 80, 80, { volume: 200 }, owner)]);
  assert.deepEqual(revisions.map(r => r.status).sort(), [201, 409]);
  const index = revisions.findIndex(r => r.status === 201);
  const results = await Promise.all([book(id, revisions[index].data.id, index ? buyer : owner),
    block(hybrid, 80, true)]);
  const booked = results[0].status === 201;
  assert.deepEqual(results.map(r => r.status), booked ? [201, 409] : [409, 200]);
  assert.equal((await slot(hybrid, 80)).status, booked ? 'booked' : 'blocked');
});

test('a calendar respects a weekly schedule, a legacy placement and a 30-day rate', async () => {
  const host = await market.member('Host');
  const weekly = await market.publish(host, { pricing_model: 'flat_rate', pricing: { flat_weekly: 45 } });
  const path = 'platforms/' + weekly.id + '/pricing';
  const id = await request(weekly, null, true, host);
  assert.equal((await api(path, host.token, { price_flat_monthly: 115 }, 'PUT')).status, 200);
  const changed = await listing(weekly);
  assert.equal(changed.period, 'monthly');
  assert.equal(changed.flat_weekly, null);
  const next = await request(weekly, null, true, host);
  await database.run(`INSERT INTO campaign_platforms
    (campaign_id, platform_id, start_date, end_date, agreed_price, pricing_model, created_by)
    SELECT campaign_id, platform_id, $2, $3, 10, 'flat_rate', recipient_id
    FROM placement_requests WHERE id = $1`, [id, day(60), day(61)]);
  assert.equal((await slot(weekly, 61)).status, 'booked');
  assert.equal((await propose(next, 31, 60)).status, 409);
  assert.equal((await propose(next, 1, 29)).status, 400);
  const free = await propose(next, 72, 101);
  assert.equal(free.data.calculated_total, '115.00');
  const openDay = new Date(day(81)).toLocaleDateString('en', { weekday: 'long', timeZone: 'UTC' }).toLowerCase();
  await database.run(`UPDATE platform_availability SET availability_type = 'scheduled',
    availability_schedule = $2 WHERE platform_id = $1`,
  [weekly.id, JSON.stringify({ [openDay]: { start: '08:00', end: '18:00' } })]);
  assert.equal((await slot(weekly, 81)).status, 'available');
  assert.equal((await slot(weekly, 82)).status, 'closed');
});
