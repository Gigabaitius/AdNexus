const { approveObject } = require('../testing/adObjects');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, unique, password } = require('../testing/marketplace');
const { reserve } = require('../testing/reservations');
const { approvedBooking, setWindow } = require('../testing/publications');

let market, api, admin, buyer;
before(async () => {
  market = marketplace(await start());
  api = market.api;
  admin = (await api('users/login', null, { usernameOrEmail: 'DemoAdmin', password })).accessToken;
  buyer = await market.member('Brand');
});
after(stop);

const path = id => 'platforms/' + id;
const search = async id => (await api('platforms/search?ids=' + id)).data;
const action = (owner, id, action) => api(path(id) + '/status', owner.token, { action });
const remove = (owner, id) => api(path(id), owner.token, undefined, 'DELETE');
const proof = (owner, id, method) => api(path(id) + '/verify', owner.token, method && { method });
const queue = token => api('platforms/verification/pending', token);
const setExpiry = (id, days) => database.run(`UPDATE platform_verification
  SET expires_at = (now() AT TIME ZONE 'UTC') + $2 * interval '1 day' WHERE platform_id = $1`, [id, days]);

async function manual(owner, id) {
  const { challenge_id, code } = (await proof(owner, id, 'manual')).data;
  assert.equal((await api(path(id) + '/verify/check', owner.token, { challenge_id })).status, 200);
  return (token, decision = 'approved', owner_field = true) => api('platforms/verification/' + id, token,
    decision === 'approved' ? { challenge_id, code, decision, owner_field } : { challenge_id, notes: 'Code removed', decision });
}

async function selection(id) {
  const draft = await api('campaigns/drafts', buyer.token, { title: unique('Sales'), budget_total: 100,
    objective: 'traffic', currency: 'EUR', start_date: day(1), end_date: day(20) });
  const offer = (await search(id))[0].pricing;
  const campaignId = draft.data.id;
  await approveObject(api, buyer.token, campaignId);
  return { campaignId, send: () => api('campaigns/requests', buyer.token, {
    campaignId, object_version: 1, platforms: [{ id, format: 'native', ...offer }]
  }) };
}

test('moderation alone, inactive seller, unverified email and pause all close intake even for a saved selection', async () => {
  const owner = await market.member('Gate');
  const { id } = await market.publish(owner, {}, false);
  assert.deepEqual(await search(id), []);
  await market.verify(owner, id, admin);
  const { send } = await selection(id);
  for (const [status, verified] of [['suspended', true], ['active', false]]) {
    await database.run('UPDATE users SET status = $2, email_verified = $3 WHERE id = $1', [owner.id, status, verified]);
    assert.deepEqual(await search(id), []);
    if (status === 'active') assert.equal((await api('platforms', owner.token)).data[0].accepting_orders, false);
    assert.equal((await send()).status, 409);
  }
  await database.run('UPDATE users SET email_verified = true WHERE id = $1', [owner.id]);
  assert.equal((await action(buyer, id, 'pause')).status, 400);
  assert.equal((await action(owner, id, 'pause')).status, 200);
  assert.equal((await send()).status, 409);
  assert.equal((await action(owner, id, 'resume')).status, 200);
  const sent = await send();
  assert.equal(sent.status, 201);
  const request = 'campaigns/requests/' + sent.data[0].id;
  await action(owner, id, 'pause');
  assert.equal((await api(request, owner.token, { status: 'accepted' })).status, 409);
  assert.equal((await api(request + '/withdraw', buyer.token, {})).status, 200);
});

test('expiry after a proposal explains the block to both parties and consumes neither dates nor budget', async () => {
  const owner = await market.member('Journal');
  const { id } = await market.publish(owner);
  const { send, campaignId } = await selection(id);
  const req = (await send()).data[0].id;
  const url = 'campaigns/requests/' + req;
  assert.equal((await api(url, owner.token, { status: 'accepted' })).status, 200);
  const terms = { start_date: day(3), end_date: day(4), volume: 1000, previous_id: null };
  const proposal = await api(url + '/proposals', buyer.token, terms);
  const book = () => api(url + '/book', owner.token, { proposal_id: proposal.data.id });
  await setExpiry(id, -1);
  assert.equal((await book()).status, 409);
  assert.equal((await api(url + '/proposals', owner.token, { ...terms, previous_id: proposal.data.id })).status, 409);
  for (const [user, box] of [[owner, 'incoming'], [buyer, 'sent']]) {
    const row = (await api('campaigns/requests?box=' + box, user.token)).data.find(item => item.id === req);
    assert.equal(row.status, 'unavailable');
    assert.match(row.unavailable_reason, /expired.*renew/);
  }
  assert.equal((await database.get('SELECT count(*)::int AS n FROM campaign_platforms WHERE campaign_id = $1', [campaignId])).n, 0);
  assert.equal(Number((await database.get('SELECT budget_remaining FROM campaign_budget_summary WHERE campaign_id = $1', [campaignId])).budget_remaining), 100);
  await market.verify(owner, id, admin);
  assert.equal((await book()).status, 201);
});

test('renewal within 30 days keeps current proof until expiry, even if the new proof is rejected', async () => {
  const owner = await market.member('Renew');
  const { id } = await market.publish(owner);
  assert.equal((await proof(owner, id, 'manual')).status, 409);
  await setExpiry(id, 12);
  const original = (await proof(owner, id)).data.valid_until;
  const decide = await manual(owner, id);
  assert.equal((await search(id)).length, 1);
  assert.ok((await queue(admin)).data.some(item => item.id === id));
  assert.equal((await decide(admin, 'rejected')).status, 200);
  assert.equal((await proof(owner, id)).data.valid_until, original);
  assert.equal((await search(id)).length, 1);
  const approve = await manual(owner, id);
  await setExpiry(id, -1);
  assert.deepEqual(await search(id), []);
  assert.equal((await approve(admin)).status, 200);
  assert.ok((await proof(owner, id)).data.valid_until > original);
  assert.equal((await search(id)).length, 1);
});

test('duplicate aliases serialize across owners, distinct channels remain separate and conflicts need independent review', async () => {
  const first = await market.member('First');
  const second = await market.member('Second');
  const channel = unique('News');
  const add = (user, url, claim = false) => api('platforms', user.token, {
    name: unique('Press'), type: 'telegram_channel', url, claim, pricing_model: 'cpm',
    pricing: { cpm: 10 }, currency: 'EUR', audience_size: 500, ad_formats: { supports_native: true }
  });
  const a = 'https://t.me/' + channel;
  const b = 'http://www.telegram.me/s/' + channel.toUpperCase() + '/42/?ref=feed#comments';
  const results = await Promise.all([add(first, a), add(second, b)]);
  assert.deepEqual(results.map(r => r.status).sort(), [201, 400]);
  const [owner, claimant] = results[0].status === 201 ? [first, second] : [second, first];
  const id = results.find(r => r.status === 201).data.id;
  await market.verify(owner, id, admin);
  assert.equal((await add(owner, b, true)).status, 400);
  assert.equal((await add(owner, a + 'two')).status, 201);
  const other = (await add(claimant, a, true)).data.id;
  assert.equal((await proof(claimant, other, 'dns_record')).status, 409);
  const decide = await manual(claimant, other);
  assert.ok((await queue(admin)).data.find(item => item.id === other).contested);
  await database.run('UPDATE users SET is_moderator = 1 WHERE id = $1', [owner.id]);
  const token = (await api('users/login', null, { usernameOrEmail: owner.username, password })).accessToken;
  assert.equal((await queue(token)).data.some(item => item.id === other), false);
  assert.equal((await decide(token)).status, 403);
  assert.equal((await decide(admin)).status, 409);
  assert.equal((await proof(owner, id)).data.status, 'verified');
  await setExpiry(id, -1);
  assert.equal((await decide(admin, 'approved', false)).status, 400);
  assert.equal((await decide(admin, 'approved', 'true')).status, 400);
  assert.equal((await decide(admin)).status, 200);
  assert.equal((await proof(claimant, other)).data.status, 'verified');
});

test('retirement checks the current listing and identifies unresolved bookings before releasing a slot', async () => {
  const owner = await market.member('Retiring');
  const site = await market.publish(owner);
  const read = async () => (await api('platforms',owner.token)).data[0];
  const retire = (revision,token=owner.token) => api(path(site.id)+'/retire',token,{revision},'DELETE');
  const old = (await read()).retire_revision;
  assert.ok(old);
  assert.equal((await retire(undefined)).status,400);
  assert.equal((await retire(old,buyer.token)).status,404);
  const booking = await reserve(api,buyer,owner,site);
  await action(owner,site.id,'pause');
  assert.equal((await retire(old)).status,409);
  const blocked = await retire((await read()).retire_revision);
  assert.equal(blocked.status,400);
  assert.ok(blocked.message.includes('#'+booking.id));
  const order = 'campaigns/bookings/'+booking.id;
  const cancel = await api(order+'/changes',buyer.token,{kind:'cancel',previous_id:null});
  const result = await api(order+'/decision',owner.token,{change_id:cancel.data.id,decision:'approved'});
  assert.equal(result.status,200);
  const fresh = (await read()).retire_revision;
  assert.equal((await retire(fresh)).status,200);
  assert.equal((await retire(fresh)).status,404);
  assert.equal((await api('platforms',owner.token)).capacity.platforms_used,0);
  assert.equal((await api('campaigns/bookings?id='+booking.id,buyer.token)).data[0].status,'cancelled');
});

test('owner pause and proof expiry preserve fulfilment and protect bookings that still require reporting', async () => {
  const owner = await market.member('Live');
  const item = await approvedBooking(market, buyer, owner);
  await action(owner, item.siteId, 'pause');
  await setExpiry(item.siteId, -1);
  assert.equal((await action(owner, item.siteId, 'resume')).status, 400);
  assert.equal((await remove(owner, item.siteId)).status, 400);
  await setWindow(database, item);
  const submitted = await api('campaigns/bookings/' + item.id + '/publication', owner.token, {
    creative_version: 1, previous_id: null, publication_url: 'https://example.com/post'
  });
  assert.equal(submitted.status, 201, submitted.message);
  await setWindow(database, item, -2);
  assert.equal((await remove(owner, item.siteId)).status, 400);
});

test('loss revokes proof, alerts the buyer, queues open orders and requires review and explicit reopening', async () => {
  const owner = await market.member('Media');
  const site = await market.publish(owner);
  const booking = await reserve(api, buyer, owner, site);
  assert.equal((await action(buyer, site.id, 'report_loss')).status, 400);
  assert.equal((await action(owner, site.id, 'report_loss')).status, 200);
  assert.equal((await action(owner, site.id, 'report_loss')).status, 400);
  assert.deepEqual(await search(site.id), []);
  assert.equal((await proof(owner, site.id, 'dns_record')).status, 409);
  assert.deepEqual((await queue(admin)).data.find(item => item.id === site.id).affected, [booking.id]);
  const notice = await database.get("SELECT action_url FROM notifications WHERE user_id = $1 AND type = 'platform_access_lost'", [buyer.id]);
  assert.equal(notice.action_url, '/pages/account.html#bookings/' + booking.id);
  const order = 'campaigns/bookings/' + booking.id;
  assert.equal((await api('campaigns/bookings?id=' + booking.id, buyer.token)).data[0].access_lost, true);
  assert.equal((await api(order + '/changes', buyer.token, { kind: 'reschedule', start_date: day(10), previous_id: null })).status, 409);
  assert.equal((await remove(owner, site.id)).status, 400);
  await market.verify(owner, site.id, admin);
  assert.deepEqual(await search(site.id), []);
  assert.equal((await action(owner, site.id, 'resume')).status, 200);
  assert.equal((await search(site.id)).length, 1);
  const cancel = await api(order + '/changes', buyer.token, { kind: 'cancel', previous_id: null });
  assert.equal((await api(order + '/decision', owner.token, { change_id: cancel.data.id, decision: 'approved' })).status, 200);
  assert.equal((await remove(owner, site.id)).status, 200);
  assert.equal((await api('campaigns/bookings?id=' + booking.id, buyer.token)).data[0].status, 'cancelled');
});

test('website aliases cannot bypass duplicate checks by editing a draft or filing a concurrent claim', async () => {
  const owner = await market.member('Blog');
  const claimant = await market.member('Claimant');
  const domain = unique('News') + '.example.org';
  const address = 'https://' + domain + '/blog';
  const alias = 'http://www.' + domain.toUpperCase() + '/blog/?source=test#latest';
  const create = (user, url, claim = false) => api('platforms', user.token, {
    name: unique('Website'), type: 'website', url, claim, pricing_model: 'cpm',
    pricing: { cpm: 10 }, currency: 'EUR', audience_size: 500, ad_formats: { supports_native: true }
  });
  const a = (await create(owner, address)).data;
  assert.equal((await create(claimant, alias)).status, 400);
  const draft = (await create(claimant, address + '-other')).data;
  assert.equal((await api(path(draft.id), claimant.token, { url: alias }, 'PUT')).status, 400);
  const b = (await create(claimant, alias, true)).data;
  const approvals = await Promise.all([manual(owner, a.id), manual(claimant, b.id)]);
  const decisions = await Promise.all(approvals.map(approve => approve(admin)));
  assert.deepEqual(decisions.map(r => r.status).sort(), [200, 409]);
  assert.equal((await database.get(`SELECT count(*)::int AS n FROM current_platform_verification
    WHERE platform_id = ANY($1::int[]) AND ownership_verified`, [[a.id, b.id]])).n, 1);
});

test('loss of control prevents a new publication link until a moderator confirms recovery', async () => {
  const owner = await market.member('Loss');
  const item = await approvedBooking(market, buyer, owner);
  await setWindow(database, item);
  const submit = () => api('campaigns/bookings/' + item.id + '/publication', owner.token, {
    creative_version: 1, previous_id: null, publication_url: 'https://example.com/post'
  });
  assert.equal((await action(owner, item.siteId, 'report_loss')).status, 200);
  assert.equal((await submit()).status, 409);
  await market.verify(owner, item.siteId, admin);
  assert.equal((await submit()).status, 201);
  assert.deepEqual(await search(item.siteId), []);
});
