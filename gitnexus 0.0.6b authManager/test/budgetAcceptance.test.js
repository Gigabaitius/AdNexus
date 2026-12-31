const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day } = require('../testing/marketplace');
const { confirmedPlacement } = require('../testing/reports');
const { check, login } = require('../testing/pilotChecks');

let market, api;
before(async () => {
  market = marketplace(await start());
  api = market.api;
});
after(stop);

async function placement(options = {}) {
  const owner = await market.member('Host');
  const buyer = await market.member('Brand');
  const balances = () => database.all('SELECT user_id, balance FROM user_finances WHERE user_id IN ($1,$2) ORDER BY user_id',
    [owner.id, buyer.id]);
  const before = await balances();
  assert.equal(before.length, 2);
  const item = await confirmedPlacement(database, market, buyer, owner, { volume: 1000, ...options });
  const path = 'campaigns/bookings/' + item.id;
  const draft = async () => (await check(api('campaigns/drafts', buyer.token))).find(d => d.id === item.campaignId);
  const budget = async () => {
    const d = await draft();
    assert.deepEqual(await balances(), before);
    return [d.accepted_total, d.reserved_total, d.budget_remaining];
  };
  const submit = (impressions, previous_id = null, extra = {}) => check(api(path + '/report', owner.token,
    { publication_id: item.publicationId, previous_id, impressions, clicks: 0, conversions: 0, ...extra }), 201);
  const review = (submission_id, fields = {}) => api(path + '/report/review', buyer.token,
    { submission_id, decision: 'confirmed', ...fields });
  return { ...item, owner, buyer, path, budget, submit, review, draft };
}

async function candidate(price) {
  const host = await market.member('Other');
  const site = await market.publish(host);
  await check(api('platforms/' + site.id + '/pricing', host.token, { minimum_budget: price, currency: 'EUR' }, 'PUT'));
  const [{ pricing, platform_version }] = await check(api('platforms/search?ids=' + site.id));
  return { id: site.id, format: 'native', platform_version, ...pricing };
}

test('the last cent remains available, a permanent shortfall blocks the whole batch and a reserve only warns', async () => {
  const item = await placement();
  const { buyer, owner, campaignId } = item;
  const exact = await candidate(59.75);
  const over = await candidate(59.76);
  const preview = async () => (await check(api('campaigns/drafts/' + campaignId + '/availability', buyer.token,
    { platforms: [exact.id, over.id] }))).map(option => option.budget_status);
  const send = platforms => api('campaigns/requests', buyer.token, { campaignId, object_version: 1, platforms });
  const submitted = await item.submit(1000);
  assert.deepEqual(await preview(), ['available', 'reserved']);
  assert.deepEqual(await item.budget(), ['0.00', '40.25', '59.75']);
  const [privateView] = await check(api('campaigns/bookings?id=' + item.id, owner.token));
  for (const key of ['budget_remaining', 'reserved_total', 'accepted_total']) assert.ok(privateView[key] == null);
  await check(item.review(submitted.id));
  assert.deepEqual(await item.budget(), ['40.25', '0.00', '59.75']);
  assert.deepEqual(await preview(), ['available', 'insufficient']);
  await check(send([exact, over]), 409);
  assert.equal((await item.draft()).requested.length, 1);
  await check(send([exact]), 201);
  assert.deepEqual(await item.budget(), ['40.25', '0.00', '59.75']);
});

test('even a zero minimum cannot reopen a campaign after concurrent acceptance of the last cent', async () => {
  const whileBlocked = require('../testing/whileBlocked');
  const reports = require('../backend/services/campaign/reportService');
  const item = await placement({budget:40.25});
  const { buyer, campaignId } = item;
  const site = await candidate(0);
  const preview = async () => (await check(api('campaigns/drafts/' + campaignId + '/availability',buyer.token,
    {platforms:[site.id]})))[0].budget_status;
  const send = () => api('campaigns/requests',buyer.token,{campaignId,object_version:1,platforms:[site]});
  const submitted = await item.submit(1000);
  assert.equal(await preview(),'reserved');
  // Hold the real acceptance transaction open until the request reaches its campaign lock.
  const confirmation = await require('../backend/validation/reportSchemas').review.validateAsync(
    {submission_id:submitted.id,decision:'confirmed'});
  const refusal = await whileBlocked(database, client => database.context.run(client, () =>
    reports.review(buyer.id,item.id,confirmation)), send);
  assert.equal(refusal.status,409);
  assert.equal(await preview(),'insufficient');
  assert.deepEqual(await item.budget(),['40.25','0.00','0.00']);
  const before = await item.draft();
  assert.equal(before.can_close,true);
  assert.equal(before.requested.length,1);
  await check(send(),409);
  assert.deepEqual(await item.draft(),before);
});

test('zero delivery needs a reason and explicit price approval, never inflates confirmed volume', async () => {
  const item = await placement();
  const zero = await item.submit(0);
  const acceptance = { amount: 40.25, reviewed: true, event_id: null };
  await check(item.review(zero.id), 409);
  await check(item.review(zero.id, { acceptance }), 409);
  const comment = 'Verified the fixed placement and accepted the reported shortfall';
  await check(item.review(zero.id, { comment }), 409);
  await check(item.review(zero.id, { comment, acceptance: { ...acceptance, amount: 40.24 } }), 409);
  assert.deepEqual(await item.budget(), ['0.00', '40.25', '59.75']);
  await check(item.review(zero.id, { comment, acceptance }));
  const r = await api(item.path + '/report', item.owner.token);
  assert.equal(r.data[0].comparison.completion, 0);
  assert.equal(r.data[0].comment, comment);
  assert.equal(r.data[0].acceptance_checked, true);
  assert.equal((await item.draft()).results.impressions, 0);
  assert.deepEqual(await item.budget(), ['40.25', '0.00', '59.75']);
});

test('a disputed reserve allows negotiation, but cannot be spent twice before final resolution', async () => {
  const item = await placement();
  const { buyer, campaignId } = item;
  const path = 'campaigns/settlement/' + item.id;
  const claim = await check(api(path, buyer.token,
    { action: 'open', case_id: null, note: 'Placement only ran for part of its term' }), 201);
  const extra = await candidate(59.76);
  const [next] = await check(api('campaigns/requests', buyer.token,
    { campaignId, object_version: 1, platforms: [extra] }), 201);
  const { username } = await database.get('SELECT username FROM users JOIN platforms ON users.id=platforms.user_id WHERE platforms.id=$1', [extra.id]);
  const host = await login(api, username);
  const request = 'campaigns/requests/' + next.id;
  await check(api(request, host, { status: 'accepted' }));
  const proposal = await check(api(request + '/proposals', buyer.token, { platform_version: extra.platform_version,
    previous_id: null, start_date: day(10), end_date: day(10), volume: 1000, agreed_price: 59.76 }), 201);
  const book = () => api(request + '/book', host, { proposal_id: proposal.id });
  await check(book(), 409);
  await check(api('campaigns/settlement/reviews/' + item.id, await login(api, 'DemoAdmin'), {
    case_id: claim.id, outcome: 'partial', amount: 40.24, fault: 'publisher', note: 'Shortened booking',
    delivery_basis: { method: 'other', source: 'Mutual agreement on a one-cent reduction' }
  }));
  await check(book(), 409);
  assert.deepEqual(await item.budget(), ['0.00', '40.25', '59.75']);
  await database.run('UPDATE booking_disputes SET appeal_until=$1 WHERE id=$2', [day(-1), claim.id]);
  assert.deepEqual(await item.budget(), ['40.24', '0.00', '59.76']);
  await check(book(), 201);
  assert.deepEqual(await item.budget(), ['40.24', '59.76', '0.00']);
  assert.equal((await item.draft()).results, null);
});

for (const [model, pricing, unit, expected] of [
  ['cpm', { cpm: 10.01 }, 'impressions', '5.01'],
  ['cpc', { cpc: 0.1 }, 'clicks', '50.00'],
  ['cpa', { cpa: 0.12 }, 'conversions', '60.00'],
  ['hybrid', { flat_daily: 5, cpm: 10.01 }, 'impressions', '10.01']
]) {
  test(model + ' locks the source, distinguishes price and target, and only counts the latest report', async () => {
    const source = 'Campaign dashboard, booked UTC dates';
    const item = await placement({ platform: { pricing_model: model, pricing }, basis: 'volume', source, volume: 500 });
    const report = item.path + '/report';
    const read = () => api(report, item.buyer.token);
    const plan = await read();
    assert.equal(plan.acceptance_basis, 'volume');
    assert.equal(plan.measurement_source, source);
    assert.deepEqual(plan.plan, { field: unit, target: 500 });
    assert.equal(plan.calculated_total, expected);
    assert.equal(plan.fixed_total, model === 'hybrid' ? '5.00' : '0.00');
    await check(api(report, item.owner.token, {
      publication_id: item.publicationId, previous_id: null, impressions: 500, clicks: 500,
      conversions: 500, source: 'Unagreed source'
    }), 409);
    let previous = null;
    for (const n of [0, 499, 501]) {
      const current = await item.submit(unit === 'impressions' ? n : 1000, previous, {
        clicks: unit === 'clicks' ? n : unit === 'conversions' ? 800 : 0,
        conversions: unit === 'conversions' ? n : 0, source
      });
      const { comparison } = (await read()).data[0];
      assert.deepEqual(comparison, { actual: n, difference: n - 500, completion: n / 5 });
      if (previous) await check(item.review(previous), 409);
      if (n < 500) {
        await check(item.review(current.id), 409);
        await check(item.review(current.id, { decision: 'changes_requested', comment: 'Reconcile the remaining volume' }));
        assert.equal((await item.draft()).results, null);
      } else {
        await check(item.review(current.id));
        assert.equal((await item.draft()).results[unit], n);
        assert.deepEqual(await item.budget(), ['40.25', '0.00', '59.75']);
      }
      previous = current.id;
    }
  });
}

test('a flat placement can confirm zero counts without inventing a volume target', async () => {
  const item = await placement({ platform: { pricing_model: 'flat_rate', pricing: { flat_daily: 50 } } });
  const sent = await item.submit(0);
  await check(item.review(sent.id));
  const result = await api(item.path + '/report', item.owner.token);
  assert.equal(result.plan, null);
  assert.equal(result.data[0].comparison, null);
  assert.deepEqual(await item.budget(), ['40.25', '0.00', '59.75']);
});
