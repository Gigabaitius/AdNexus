const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day } = require('../testing/marketplace');
const { addResult, sampleCampaign } = require('../testing/results');
const resultsCsv = require('../backend/services/campaign/resultsCsv');

let origin, market, buyer, owner, other, first, second, pending;
before(async () => {
  origin = await start();
  market = marketplace(origin);
  buyer = await market.member('Brand');
  owner = await market.member('Publisher');
  other = await market.member('Unrelated');
  ({ first, second } = await sampleCampaign(database, market, buyer, owner));
  pending = await addResult(database, market, buyer, owner, { impressions: 10000, clicks: 100, conversions: 10 },
    { campaignId: first.campaignId, pending: true });
});
after(stop);

const path = id => 'campaigns/drafts/' + id + '/results';
const read = (filter = '', user = buyer) => market.api(path(first.campaignId) + '?' + filter, user.token);
const csv = (filter = '', user = buyer, id = first.campaignId) => fetch(origin + '/api/' + path(id) + '.csv?' + filter,
  { headers: user ? { Authorization: 'Bearer ' + user.token } : {} });

test('both results and CSV are private to the campaign owner', async () => {
  assert.equal((await market.api(path(first.campaignId))).status, 401);
  assert.equal((await csv('', null)).status, 401);
  for (const user of [other, owner]) {
    assert.equal((await read('', user)).status, 404);
    assert.equal((await csv('', user)).status, 404);
  }
  assert.equal((await csv('', buyer, 2147483647)).status, 404);
  assert.equal((await market.api(path('bad'), buyer.token)).status, 400);
});

test('confirmed rows reconcile with campaign totals, sorting and both variable and fixed plans', async () => {
  const all = await read();
  assert.equal(all.status, 200, all.message);
  assert.deepEqual(all.data.map(row => row.booking_id), [first.id, second.id]);
  assert.deepEqual(all.totals, { count: 2, impressions: 6000, clicks: 342, conversions: 36, ctr: 5.7, conversion_rate: 10.53 });
  const draft = (await market.api('campaigns/drafts', buyer.token)).data.find(d => d.id === first.campaignId);
  assert.deepEqual(all.totals, draft.results);
  assert.deepEqual(all.data[0].plan, { field: 'impressions', target: 4500 });
  assert.deepEqual(all.data[0].comparison, { actual: 5400, difference: 900, completion: 120 });
  assert.equal(all.data[1].plan, null);
  assert.equal(all.data[1].comparison, null);
  assert.equal(all.data[0].ctr, 3);
  assert.equal(all.data[1].ctr, 30);
  for (const sort of ['clicks', 'ctr']) assert.equal((await read('sort=' + sort)).data[0].booking_id, second.id);
  for (const sort of ['conversions', 'conversion_rate']) assert.equal((await read('sort=' + sort)).data[0].booking_id, first.id);
  const decision = await market.api('campaigns/bookings/' + pending.id + '/report/review', buyer.token,
    { submission_id: pending.submission, decision: 'changes_requested', comment: 'Please check.' });
  assert.equal(decision.status, 200);
  assert.deepEqual((await read()).totals, all.totals);
});

test('date overlap includes boundary days in UTC and filters are consistent for both formats', async () => {
  const query = 'from=' + day(-6) + '&to=' + day(-4) + '&format=native';
  const result = await read(query);
  assert.deepEqual(result.data.map(row => row.booking_id), [first.id]);
  assert.equal(result.totals.impressions, 5400);
  assert.equal((await read('to=' + day(-8))).pagination.total, 1);
  assert.equal((await read('from=' + day(-2))).pagination.total, 1);
  assert.equal((await read('from=' + day(-5) + '&to=' + day(-4))).pagination.total, 0);
  const empty = await read('format=video');
  assert.deepEqual(empty.data, []);
  assert.deepEqual(empty.totals, { count: 0, impressions: 0, clicks: 0, conversions: 0, ctr: null, conversion_rate: null });
  const filtered = await (await csv(query)).text();
  assert.match(filtered, /City Journal/);
  assert.doesNotMatch(filtered, /Metro Daily/);
  assert.equal((await (await csv('format=audio')).text()).trim().split('\r\n').length, 1);
  for (const invalid of ['from=2025-02-29', 'to=not-a-date', 'from=2026-02-12&to=2026-02-11',
    'format=unknown', 'page=0', 'sort=name']) {
    assert.equal((await read(invalid)).status, 400);
    assert.equal((await csv(invalid)).status, 400);
  }
});

test('Excel CSV preserves Unicode and numeric values, quotes names and neutralizes formula prefixes', async () => {
  const name = '=SUM(1;5) "Газета"';
  await database.run('UPDATE platforms SET name=$2 WHERE id=$1', [first.siteId, name]);
  try {
    const response = await csv('sort=clicks');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/csv.*utf-8/i);
    assert.match(response.headers.get('content-disposition'), /attachment; filename="campaign-\d+-results.csv"/);
    assert.match(response.headers.get('cache-control'), /no-store/);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.subarray(0, 3).toString('hex'), 'efbbbf');
    const text = bytes.subarray(3).toString();
    const lines = text.trim().split('\r\n');
    assert.equal(lines.length, 3);
    assert.match(lines[1], /Metro Daily/);
    assert.ok(lines[2].includes(`;"'=SUM(1;5) ""Газета""";`));
    assert.ok(lines[2].includes(';40,25;EUR;impressions;4500;5400;900;120;5400;162;27;3;16,67;1'));
    assert.doesNotMatch(text, /Private|10000/);
    assert.equal((await read()).data[0].platform_name, name);
  } finally {
    await database.run("UPDATE platforms SET name='City Journal' WHERE id=$1", [first.siteId]);
  }
  for (const prefix of [' =', '\t+', '\r-', '@', '\uFEFF＝', '\u200b+']) {
    const line = resultsCsv([{ platform_name: prefix + '1' }]).split('\r\n')[1];
    assert.ok(line.startsWith(';;"\''), line);
  }
});

test('paging never truncates the export and ties are stable with missing rates last', async () => {
  for (let group = 0; group < 3; group++) {
    const publisher = await market.member('Host');
    for (let n = 0; n < 3; n++) {
      await addResult(database, market, buyer, publisher, { impressions: 0, clicks: 0, conversions: 0 },
        { campaignId: first.campaignId });
    }
  }
  const page = await read('sort=ctr');
  const next = await read('sort=ctr&page=2');
  assert.deepEqual(page.pagination, { page: 1, total: 11, limit: 10, totalPages: 2 });
  assert.equal(page.data.length, 10);
  assert.equal(next.data.length, 1);
  assert.equal(next.data[0].ctr, null);
  assert.deepEqual(next.totals, page.totals);
  const ids = [...page.data, ...next.data].map(row => row.booking_id);
  assert.equal(new Set(ids).size, 11);
  const file = await (await csv('sort=ctr&page=2')).text();
  assert.deepEqual(file.trim().split('\r\n').slice(1).map(row => Number(row.split(';')[0])), ids);
});
