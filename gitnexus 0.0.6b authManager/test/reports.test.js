const { priceApproval } = require('../testing/reports');
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace } = require('../testing/marketplace');
const { approvedBooking, setWindow } = require('../testing/publications');
const { confirmedPlacement } = require('../testing/reports');

let market, origin, api, buyer, owner, other;
before(async () => {
  origin = await start();
  market = marketplace(origin);
  api = market.api;
  other = await market.member('Other');
});
beforeEach(async () => {
  buyer = await market.member('Brand');
  owner = await market.member('Publisher');
});
after(stop);

const base = 'campaigns/bookings';
const create = options => confirmedPlacement(database, market, buyer, owner, options);
const path = item => base + '/' + item.id + '/report';
const read = (item, user = buyer, page = 1) => api(path(item) + '?page=' + page, user.token);
const counts = { impressions: 3600, clicks: 90, conversions: 12 };
const submit = (item, overrides = {}, user = owner) => api(path(item), user.token,
  { publication_id: item.publicationId, previous_id: null, ...counts, ...overrides });
const decide = (item, id, overrides = {}, user = buyer) => api(path(item) + '/review', user.token,
  { submission_id: id, decision: 'confirmed', ...(overrides.decision ? {} : priceApproval()), ...overrides });
const corrections = { decision: 'changes_requested', comment: 'Please include Sunday.' };
const totals = async item => (await api('campaigns/drafts', buyer.token)).data.find(row => row.id === item.campaignId);
const stored = item => database.get('SELECT impressions, clicks, conversions FROM campaign_platforms WHERE id = $1', [item.id]);
const zero = { impressions: 0, clicks: 0, conversions: 0 };

async function expectState(item, status) {
  for (const user of [buyer, owner]) {
    const result = await read(item, user);
    assert.equal(result.status, 200, result.message);
    assert.equal(result.report_status, status);
    const list = await api(base + '?id=' + item.id + '&report=' + status, user.token);
    assert.deepEqual(list.data.map(row => row.report_status), [status]);
  }
}

test('reports require confirmation of the correct publication and remain private to booking participants', async () => {
  const item = await approvedBooking(market, buyer, owner);
  await expectState(item, 'awaiting_publication');
  await setWindow(database, item);
  const url = base + '/' + item.id + '/publication';
  const link = await api(url, owner.token, { publication_url: 'https://example.org/ad', creative_version: 1, previous_id: null });
  assert.equal(link.status, 201);
  item.publicationId = link.data.id;
  assert.equal((await submit(item)).status, 409);
  assert.equal((await read(item)).publication_id, null);
  const confirmed = await create();
  await expectState(confirmed, 'ready');
  assert.equal((await api(path(confirmed))).status, 401);
  assert.equal((await read(confirmed, other)).status, 404);
  assert.equal((await submit(confirmed, {}, buyer)).status, 403);
  assert.equal((await submit(confirmed, {}, other)).status, 404);
  assert.equal((await submit(confirmed, { publication_id: item.publicationId })).status, 409);
  const sent = await submit(confirmed, { note: 'Private results' });
  assert.equal(sent.status, 201, sent.message);
  assert.equal((await read(confirmed, other)).status, 404);
  assert.equal((await decide(confirmed, sent.data.id, {}, owner)).status, 403);
  assert.equal((await decide(confirmed, sent.data.id, {}, other)).status, 404);
  const response = await fetch(origin + '/api/' + path(confirmed), { headers: { Authorization: 'Bearer ' + buyer.token } });
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.equal((await response.json()).data[0].note, 'Private results');
  assert.equal((await api(base + '?report=unknown', buyer.token)).status, 400);
});

test('invalid counts and incomplete corrections are rejected, zero denominators produce null', async () => {
  const item = await create();
  for (const bad of [{ impressions: -1 }, { clicks: 1.5 }, { conversions: -10 }, { impressions: 2147483648 },
    { impressions: '3600' }, { clicks: 3601 }, { conversions: 91 }, { clicks: null }, { conversions: undefined },
    { note: 'x'.repeat(501) }, { previous_id: undefined }, { publication_id: 0 }]) {
    assert.equal((await submit(item, bad)).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual((await read(item)).data, []);
  const sent = await submit(item, zero);
  assert.equal(sent.status, 201);
  const [entry] = (await read(item)).data;
  assert.equal(entry.ctr, null);
  assert.equal(entry.conversion_rate, null);
  assert.deepEqual(entry.comparison, { actual: 0, difference: -4500, completion: 0 });
  for (const bad of [{ ...corrections, comment: ' ' }, { comment: 'x'.repeat(1001) }, { decision: 'approved' }]) {
    assert.equal((await decide(item, entry.id, bad)).status, 400);
  }
  assert.equal((await decide(item, entry.id)).status, 200);
  assert.deepEqual((await totals(item)).results, { count: 1, ...zero, ctr: null, conversion_rate: null });
});

test('corrections keep previous versions and only final figures reach the booking and campaign', async () => {
  const item = await create();
  await setWindow(database, item, -1);
  const first = await submit(item, { note: 'Through Saturday' });
  assert.equal(first.status, 201);
  await expectState(item, 'submitted');
  const firstPage = await read(item);
  assert.deepEqual(firstPage.plan, { field: 'impressions', target: 4500 });
  const entry = firstPage.data[0];
  assert.deepEqual(entry.comparison, { actual: 3600, difference: -900, completion: 80 });
  assert.equal(entry.ctr, 2.5);
  assert.equal(entry.conversion_rate, 13.33);
  assert.equal((await totals(item)).results, null);
  assert.equal((await decide(item, entry.id, corrections)).status, 200);
  await expectState(item, 'changes_requested');
  assert.equal((await submit(item)).status, 409);
  const final = { impressions: 5400, clicks: 162, conversions: 27 };
  const second = await submit(item, { previous_id: entry.id, ...final, note: 'Whole week' });
  assert.equal(second.status, 201);
  assert.equal((await decide(item, entry.id)).status, 409);
  assert.deepEqual(await stored(item), zero);
  assert.equal((await totals(item)).results, null);
  assert.equal((await decide(item, second.data.id, { comment: 'Thank you' })).status, 200);
  await expectState(item, 'confirmed');
  assert.equal((await decide(item, second.data.id)).status, 409);
  assert.equal((await submit(item, { previous_id: second.data.id })).status, 409);
  const journal = (await read(item)).data;
  assert.deepEqual(journal, (await read(item, owner)).data);
  assert.deepEqual(journal.map(r => [r.version, r.status, r.comment, r.note, r.impressions]), [
    [2, 'confirmed', 'Thank you', 'Whole week', 5400],
    [1, 'changes_requested', corrections.comment, 'Through Saturday', 3600]
  ]);
  assert.deepEqual(journal[0].comparison, { actual: 5400, difference: 900, completion: 120 });
  assert.deepEqual(await stored(item), final);
  const campaign = await totals(item);
  assert.deepEqual(campaign.results, { count: 1, ...final, ctr: 3, conversion_rate: 16.67 });
  assert.equal(campaign.budget_remaining, '59.75');
  const money = await database.get(`SELECT status, payment_status, paid_amount, spent_amount
    FROM campaign_platforms WHERE id=$1`, [item.id]);
  assert.deepEqual(money, { status: 'approved', payment_status: 'pending', paid_amount: '0.00', spent_amount: '0.00' });
  const notices = await database.all(`SELECT type, user_id FROM notifications
    WHERE action_url = $1 AND type LIKE 'report_%' ORDER BY id`, ['/pages/account.html#bookings/' + item.id]);
  assert.deepEqual(notices.map(e => [e.type, e.user_id]), [
    ['report_submitted', buyer.id], ['report_changes_requested', owner.id],
    ['report_submitted', buyer.id], ['report_confirmed', owner.id]
  ]);
});

test('CPC, CPA and hybrid bookings compare only their negotiated metric', async () => {
  for (const [model, pricing, field, target, actual] of [
    ['cpc', { cpc: 0.25 }, 'clicks', 120, 90],
    ['cpa', { cpa: 2 }, 'conversions', 10, 12],
    ['hybrid', { flat_daily: 5, cpc: 0.5 }, 'clicks', 90, 90]
  ]) {
    const item = await create({ platform: { pricing_model: model, pricing }, volume: target });
    assert.equal((await submit(item)).status, 201);
    const result = await read(item);
    assert.deepEqual(result.plan, { field, target });
    assert.deepEqual(result.data[0].comparison,
      { actual, difference: actual - target, completion: 100 * actual / target });
  }
});

test('fixed fees have no volume target and campaign rates use summed counts, not average percentages', async () => {
  const item = await create({ platform: { pricing_model: 'flat_rate', pricing: { flat_daily: 40 } } });
  const first = await submit(item, { impressions: 100, clicks: 50, conversions: 5 });
  const fixed = await read(item);
  assert.equal(fixed.plan, null);
  assert.equal(fixed.data[0].comparison, null);
  assert.equal((await decide(item, first.data.id)).status, 200);
  const second = await create({ campaignId: item.campaignId, title: item.title });
  const sent = await submit(second, { impressions: 900, clicks: 50, conversions: 15 });
  assert.equal((await decide(item, sent.data.id)).status, 409);
  assert.equal((await decide(second, first.data.id)).status, 409);
  assert.equal((await totals(item)).results.count, 1);
  assert.equal((await decide(second, sent.data.id)).status, 200);
  const campaign = await totals(item);
  assert.deepEqual(campaign.results, { count: 2, impressions: 1000, clicks: 100, conversions: 20,
    ctr: 10, conversion_rate: 20 });
  assert.equal(campaign.budget_remaining, '19.50');
  assert.deepEqual((await api('campaigns/drafts', owner.token)).data, []);
});

test('concurrent report submissions, revisions and decisions have one winner per version', async () => {
  const item = await create();
  async function race(previous_id) {
    const results = await Promise.all([3800, 4200].map(impressions => submit(item, { previous_id, impressions })));
    assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
    const row = (await read(item)).data[0];
    assert.equal(row.impressions, results[0].status === 201 ? 3800 : 4200);
    return row;
  }
  const first = await race(null);
  assert.equal((await decide(item, first.id, corrections)).status, 200);
  const latest = await race(first.id);
  const answers = await Promise.all([decide(item, latest.id), decide(item, latest.id, corrections)]);
  assert.deepEqual(answers.map(r => r.status).sort(), [200, 409]);
  const result = await read(item);
  assert.equal(result.data.length, 2);
  assert.equal(result.report_status, answers.find(r => r.status === 200).data.status);
  const confirmed = result.report_status === 'confirmed';
  assert.equal((await stored(item)).impressions, confirmed ? latest.impressions : 0);
  assert.equal((await totals(item)).results?.count ?? 0, confirmed ? 1 : 0);
  const { count } = await database.get(`SELECT count(*)::int AS count FROM notifications
    WHERE action_url = $1 AND type LIKE 'report_%'`, ['/pages/account.html#bookings/' + item.id]);
  assert.equal(count, 4);
});

test('a notification failure rolls back the full report decision and booking counters', async () => {
  const item = await create();
  await database.run(`ALTER TABLE notifications ADD CONSTRAINT fail_report_notice
    CHECK (type NOT IN ('report_submitted','report_confirmed')) NOT VALID`);
  try {
    assert.equal((await submit(item)).status, 500);
    assert.deepEqual((await read(item)).data, []);
  } finally {
    await database.run('ALTER TABLE notifications DROP CONSTRAINT fail_report_notice');
  }
  const sent = await submit(item);
  await database.run(`ALTER TABLE notifications ADD CONSTRAINT fail_report_notice
    CHECK (type <> 'report_confirmed') NOT VALID`);
  try {
    assert.equal((await decide(item, sent.data.id)).status, 500);
    await expectState(item, 'submitted');
    assert.deepEqual(await stored(item), zero);
    assert.equal((await totals(item)).results, null);
    assert.equal((await read(item)).data[0].reviewed_at, null);
  } finally {
    await database.run('ALTER TABLE notifications DROP CONSTRAINT fail_report_notice');
  }
  assert.equal((await decide(item, sent.data.id)).status, 200);
  assert.deepEqual(await stored(item), counts);
});

test('the journal is paginated newest first and a cancelled booking cannot accept a report', async () => {
  const item = await create();
  let previous_id = null;
  for (let i = 1; i <= 11; i++) {
    const sent = await submit(item, { previous_id, clicks: 100 + i });
    assert.equal(sent.status, 201);
    previous_id = sent.data.id;
    if (i < 11) assert.equal((await decide(item, previous_id, corrections)).status, 200);
  }
  const latest = await read(item);
  assert.deepEqual(latest.pagination, { page: 1, total: 11, limit: 10, totalPages: 2 });
  assert.equal(latest.data[0].version, 11);
  assert.equal(latest.data[9].clicks, 102);
  assert.deepEqual((await read(item, owner, 2)).data.map(row => row.clicks), [101]);
  assert.equal((await read(item, owner, 3)).pagination.total, 11);
  assert.equal((await read(item, owner, 0)).status, 400);
  const cancelled = await approvedBooking(market, buyer, owner);
  const change = await api(base + '/' + cancelled.id + '/changes', owner.token, { kind: 'cancel', previous_id: null });
  await api(base + '/' + cancelled.id + '/decision', buyer.token, { decision: 'approved', change_id: change.data.id });
  await expectState(cancelled, 'unavailable');
  assert.equal((await submit(cancelled, { publication_id: item.publicationId })).status, 409);
});

test('campaign totals can exceed a single PostgreSQL integer without truncation', async () => {
  const item = await create();
  const second = await create({ campaignId: item.campaignId, title: item.title });
  for (const booking of [item, second]) {
    const sent = await submit(booking, { impressions: 2147483647, clicks: 0, conversions: 0 });
    assert.equal(sent.status, 201);
    assert.equal((await decide(booking, sent.data.id)).status, 200);
  }
  assert.deepEqual((await totals(item)).results,
    { count: 2, impressions: 4294967294, clicks: 0, conversions: 0, ctr: 0, conversion_rate: null });
});
