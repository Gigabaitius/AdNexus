const { approveObject } = require('../testing/adObjects');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, unique, password } = require('../testing/marketplace');
const { runMigrations } = require('../backend/migrations/migrationRunner');

const drafts = 'campaigns/drafts';
const requests = 'campaigns/requests';
let api, member, publish, owner, advertiser, third, first, second;
before(async () => {
  ({ api, member, publish } = marketplace(await start()));
  owner = await member('Owner');
  advertiser = await member('Buyer');
  third = await member('Reader');
  first = await publish(owner);
  second = await publish(owner, { pricing_model: 'cpc', pricing: { cpc: 1.25 },
    audience_size: 3800, ad_formats: { supports_video: true } });
});
after(stop);

const plan = () => ({
  title: unique('Campaign'), description: 'Spring issue', budget_total: 250,
  currency: 'EUR', objective: 'traffic', start_date: day(0), end_date: day(8)
});
async function create(user = advertiser, overrides = {}) {
  const result = await api(drafts, user.token, { ...plan(), ...overrides });
  assert.equal(result.status, 201, result.error || result.message);
  await approveObject(api, user.token, result.data.id);
  return result.data;
}
function selection(campaign, platforms = [first, second]) {
  return { object_version: 1, campaignId: campaign.id, message: 'Please confirm availability',
    platforms: platforms.map(item => item.id === second.id
      ? { id: item.id, format: 'video', model: 'cpc', rate: 1.25, currency: 'EUR' }
      : { id: item.id, format: 'native', model: 'cpm', rate: 10, currency: 'EUR' }) };
}

test('migration reruns and planning creates a private draft without reserving funds', async () => {
  await runMigrations();
  const applied = await database.all("SELECT filename FROM migrations WHERE filename = '002_placement_requests.sql'");
  assert.equal(applied.length, 1);
  assert.equal((await api(drafts)).status, 401);
  for (const invalid of [{ budget_total: 9 }, { start_date: day(-1) }, { end_date: day(0) },
    { end_date: '2031-02-29' }, { budget_total: 25.111 }, { currency: 'ABC' }]) {
    assert.equal((await api(drafts, advertiser.token, { ...plan(), ...invalid })).status, 400);
  }
  const created = await create(advertiser, { user_id: third.id, visibility: 'public', status: 'active' });
  assert.equal(created.status, 'draft');
  assert.equal(created.start_date, day(0));
  const saved = await database.get('SELECT user_id, visibility FROM campaigns WHERE id = $1', [created.id]);
  assert.deepEqual(saved, { user_id: advertiser.id, visibility: 'private' });
  const mine = await api(drafts, advertiser.token);
  assert.ok(mine.data.some(c => c.id === created.id));
  assert.ok(!(await api(drafts, third.token)).data.some(c => c.id === created.id));
  assert.equal((await api('campaigns/' + created.id + '/status', advertiser.token, { action: 'launch' })).status, 400);
  assert.equal((await api('campaigns/' + created.id, advertiser.token, undefined, 'DELETE')).status, 400);
  const finances = await database.get('SELECT balance_on_hold FROM user_finances WHERE user_id = $1', [advertiser.id]);
  assert.equal(Number(finances.balance_on_hold), 0);
});

test('catalog applies pricing, format, reach, currency and pagination to approved offers only', async () => {
  const search = params => api('platforms/search?' + params);
  const ids = 'ids=' + first.id + ',' + second.id + '&';
  const low = await search(ids + 'format=video&model=cpc&maxPrice=1.25&minAudience=3800&currency=EUR');
  assert.equal(low.status, 200, low.error);
  assert.deepEqual(low.data.map(p => p.id), [second.id]);
  assert.deepEqual(low.data[0].formats, ['video']);
  assert.equal(low.data[0].pricing.rate, 1.25);
  assert.equal(low.data[0].moderation_notes, undefined);
  for (const query of ['currency=GBP', 'maxPrice=1', 'maxAudience=0', 'model=cpc&format=native']) {
    assert.equal((await search(ids + query)).pagination.total, 0);
  }
  const page = await search(ids + 'orderBy=price&orderDir=ASC&limit=1&page=2');
  assert.equal(page.data[0].id, first.id);
  assert.equal(page.pagination.totalPages, 2);
  for (const query of ['ids=0', 'ids=9999999999', 'limit=-1', 'minAudience=8&maxAudience=5', 'format=other']) {
    assert.equal((await search(query)).status, 400, query);
  }
});

test('invalid selections, different owners, changed terms and duplicate items cannot partially send', async () => {
  const campaign = await create();
  const body = selection(campaign);
  assert.equal((await api(requests, null, body)).status, 401);
  assert.equal((await api(requests, third.token, body)).status, 404);
  assert.equal((await api(requests, owner.token, selection(await create(owner)))).status, 400);
  assert.equal((await api(requests, advertiser.token, selection(await create(advertiser, { currency: 'USD' })))).status, 400);
  const [a, b] = body.platforms;
  for (const [platforms, status] of [[[], 400], [[a, a], 400], [[a, { ...b, rate: 2 }], 409],
    [[a, { ...b, format: 'banner' }], 409], [[a, { ...b, id: 2147483647 }], 409]]) {
    assert.equal((await api(requests, advertiser.token, { ...body, platforms })).status, status);
  }
  assert.equal((await database.all('SELECT id FROM placement_requests WHERE campaign_id = $1', [campaign.id])).length, 0);
});

test('two owners receive separate requests and only the recipient can answer once', async () => {
  const another = await member('Publisher');
  const extra = await publish(another);
  const campaign = await create();
  const payload = selection(campaign, [first, extra]);
  const send = () => api(requests, advertiser.token, payload);
  const responses = await Promise.all([send(), send()]);
  assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
  const box = async (user, name) => (await api(requests + '?box=' + name, user.token))
    .data.filter(row => row.campaign_id === campaign.id);
  const incoming = await box(owner, 'incoming');
  assert.equal(incoming.length, 1);
  const [request] = incoming;
  assert.equal(request.advertiser, advertiser.username);
  assert.equal(request.budget_total, undefined);
  assert.equal(request.email, undefined);
  assert.equal(request.message, payload.message);
  assert.equal((await box(third, 'incoming')).length, 0);
  assert.equal((await box(third, 'sent')).length, 0);
  const path = requests + '/' + request.id;
  for (const user of [third, advertiser, another]) {
    assert.equal((await api(path, user.token, { status: 'accepted' })).status, 404);
  }
  const answer = () => api(path, owner.token, { status: 'accepted' });
  assert.deepEqual((await Promise.all([answer(), answer()])).map(r => r.status).sort(), [200, 409]);
  const [other] = await box(another, 'incoming');
  assert.equal((await api(requests + '/' + other.id, another.token, { status: 'declined' })).status, 200);
  assert.deepEqual((await box(advertiser, 'sent')).map(r => r.status).sort(), ['accepted', 'declined']);
  assert.equal((await database.all('SELECT id FROM campaign_platforms WHERE campaign_id = $1', [campaign.id])).length, 0);
  assert.equal((await database.all('SELECT user_id FROM user_finances WHERE balance_on_hold <> 0 OR balance <> 0')).length, 0);
});

test('withdrawn offers leave a history but block sending and acceptance', async () => {
  const seller = await member('Editor');
  const item = await publish(seller);
  const campaign = await create();
  const payload = selection(campaign, [item]);
  const sent = await api(requests, advertiser.token, payload);
  assert.equal(sent.status, 201);
  await database.run("UPDATE platforms SET visibility = 'private' WHERE id = $1", [item.id]);
  assert.equal((await api('platforms/search?ids=' + item.id)).data.length, 0);
  assert.equal((await api(requests, advertiser.token, selection(await create(), [item]))).status, 409);
  const [request] = (await api(requests + '?box=incoming', seller.token)).data;
  assert.equal(request.status, 'unavailable');
  assert.equal((await api(requests + '/' + request.id, seller.token, { status: 'accepted' })).status, 409);
});

test('campaign moderation lists submitted campaigns only and keeps private plans out', async () => {
  const draft = await create();
  const path = 'campaigns/' + draft.id + '/status';
  assert.equal((await api(path, third.token, { action: 'submit' })).status, 404);
  assert.equal((await api(path, advertiser.token, { action: 'submit' })).status, 400);
  const queue = 'campaigns/moderation';
  assert.equal((await api(queue, owner.token)).status, 403);
  const admin = await api('users/login', null, { usernameOrEmail: 'DemoAdmin', password });
  const queued = await database.get(`INSERT INTO campaigns
    (user_id,title,objective,budget_total,status,start_date,end_date)
    VALUES ($1,'Existing campaign','traffic',200,'pending_approval',current_date,current_date+7)
    RETURNING id`, [advertiser.id]);
  const result = await api(queue, admin.accessToken);
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.map(item => item.id), [queued.id]);
  assert.equal(result.pagination.totalCount, 1);
});

test('a campaign past its end date cannot send or receive a new decision', async () => {
  const draft = await create();
  const sent = await api(requests, advertiser.token, selection(draft, [first]));
  assert.equal(sent.status, 201);
  await database.run(`UPDATE campaigns SET start_date = $2, end_date = $3 WHERE id = $1`,
    [draft.id, day(-8), day(-1)]);
  assert.equal((await api(requests, advertiser.token, selection(draft, [second]))).status, 409);
  const result = await api(requests + '/' + sent.data[0].id, owner.token, { status: 'accepted' });
  assert.equal(result.status, 409);
  const item = (await api(requests + '?box=sent', advertiser.token)).data.find(r => r.campaign_id === draft.id);
  assert.equal(item.status, 'closed');
  assert.match(item.close_reason, /No time/);
});

test('only the author can edit a planning draft, and stale saves and sends are rejected', async () => {
  const draft = await create();
  const path = drafts + '/' + draft.id;
  const body = { ...plan(), draft_version: draft.draft_version, currency: 'EUR', budget_total: 1700 };
  const save = token => api(path, token, body, 'PUT');
  assert.equal((await save(third.token)).status, 404);
  assert.equal((await api(path, advertiser.token, { ...body, budget_total: -1 }, 'PUT')).status, 400);
  const responses = await Promise.all([save(advertiser.token), save(advertiser.token)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  const edited = responses.find(r => r.status === 200).data;
  assert.equal(edited.title, body.title);
  assert.equal(Number(edited.budget_total), 1700);
  assert.equal(edited.draft_version, 2);
  assert.equal((await api(requests, advertiser.token, selection(draft))).status, 409);
  const sent = await api(requests, advertiser.token, { ...selection(edited), draft_version: 2 });
  assert.equal(sent.status, 201);
  assert.equal((await api(path, advertiser.token, { ...body, draft_version: 2 }, 'PUT')).status, 409);
});

test('a pending request can be withdrawn once and remains in both histories', async () => {
  const draft = await create();
  const sent = await api(requests, advertiser.token, selection(draft, [first]));
  const path = requests + '/' + sent.data[0].id;
  for (const token of [third.token, owner.token]) {
    assert.equal((await api(path + '/withdraw', token, {})).status, 404);
  }
  assert.equal((await api(path + '/withdraw', advertiser.token, {})).data.status, 'withdrawn');
  assert.equal((await api(path + '/withdraw', advertiser.token, {})).status, 409);
  assert.equal((await api(path, owner.token, { status: 'accepted' })).status, 409);
  assert.equal((await api(drafts + '/' + draft.id, advertiser.token, { ...plan(), draft_version: 1 }, 'PUT')).status, 409);
  for (const [box, token] of [['incoming', owner.token], ['sent', advertiser.token]]) {
    const rows = (await api(requests + '?box=' + box, token)).data;
    assert.equal(rows.find(row => row.campaign_id === draft.id).status, 'withdrawn');
  }
  const notices = (await api('notifications', owner.token)).data.filter(n => n.message.includes(draft.title));
  assert.deepEqual(notices.map(n => n.type), ['placement_withdrawn', 'placement_requested']);
});

test('concurrent withdrawal and acceptance have exactly one winner and one decision notification', async () => {
  const draft = await create();
  const sent = await api(requests, advertiser.token, selection(draft, [first]));
  const path = requests + '/' + sent.data[0].id;
  const responses = await Promise.all([api(path, owner.token, { status: 'accepted' }),
    api(path + '/withdraw', advertiser.token, {})]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  const winner = responses.find(r => r.status === 200).data;
  const events = await database.all(`SELECT type,user_id FROM notifications
    WHERE message LIKE $1 AND type IN ('placement_accepted','placement_withdrawn')`, [draft.title + '%']);
  assert.deepEqual(events, [{ type: 'placement_' + winner.status,
    user_id: winner.status === 'accepted' ? advertiser.id : owner.id }]);
});

test('concurrent edit and first submission cannot silently change the received brief', async () => {
  const draft = await create();
  const [send, edit] = await Promise.all([
    api(requests, advertiser.token, selection(draft, [first])),
    api(drafts + '/' + draft.id, advertiser.token, { ...plan(), draft_version: 1 }, 'PUT')
  ]);
  assert.ok((send.status === 201 && edit.status === 409) || (send.status === 409 && edit.status === 200));
  const requestsSent = await database.all(`SELECT c.title FROM campaigns c JOIN placement_requests r
    ON c.id = r.campaign_id WHERE c.id = $1`, [draft.id]);
  assert.deepEqual(requestsSent, send.status === 201 ? [{ title: draft.title }] : []);
});

test('failed batch rolls back notifications along with requests', async () => {
  const draft = await create();
  const selectionData = selection(draft);
  selectionData.platforms[1].rate = 3;
  assert.equal((await api(requests, advertiser.token, selectionData)).status, 409);
  assert.deepEqual(await database.all('SELECT id FROM notifications WHERE message LIKE $1', [draft.title + '%']), []);
});

test('campaign decisions create a single notification, including approvals handled by PostgreSQL', async () => {
  const admin = await api('users/login', null, { usernameOrEmail: 'DemoAdmin', password });
  for (const status of ['approved', 'rejected', 'requires_changes']) {
    const title = unique('Test');
    const campaign = await database.get(`INSERT INTO campaigns
      (user_id,title,objective,budget_total,status,start_date,end_date)
      VALUES ($1,$2,'traffic',150,'pending_approval',current_date,current_date+6)
      RETURNING id`, [advertiser.id, title]);
    const decide = () => api('campaigns/' + campaign.id + '/moderate', admin.accessToken, { status, notes: 'Review complete' });
    assert.equal((await decide()).status, 200);
    assert.equal((await decide()).status, 400);
    const alerts = (await api('notifications', advertiser.token)).data.filter(n => n.message.includes(title));
    assert.equal(alerts.length, 1);
  }
});

test('automatic moderation feedback reaches the author without entering the queue', async () => {
  const author = await member('Brand');
  const draft = await database.get(`INSERT INTO campaigns
    (user_id,title,objective,budget_total,status,start_date,end_date)
    VALUES ($1,'Test campaign','traffic',150,'draft',current_date,current_date+6)
    RETURNING id`, [author.id]);
  const result = await api('campaigns/' + draft.id + '/status', author.token, { action: 'submit' });
  assert.equal(result.status, 400);
  const notices = await api('notifications', author.token);
  assert.equal(notices.unread, 1);
  assert.equal(notices.data[0].type, 'campaign_moderation');
  assert.ok(notices.data[0].message.includes('Test campaign'));
});
