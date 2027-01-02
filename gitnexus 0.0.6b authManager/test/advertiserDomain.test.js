const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { Resolver } = require('node:dns/promises');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, unique } = require('../testing/marketplace');
const { check, login } = require('../testing/pilotChecks');
const { details, approval } = require('../testing/adObjects');

let market, api;
before(async () => {
  market = marketplace(await start());
  api = market.api;
});
after(stop);

async function fixture(fields = {}) {
  const buyer = await market.member('Brand');
  const admin = await login(api, 'DemoAdmin');
  const { id } = await check(api('campaigns/drafts', buyer.token, { title:unique('City'), budget_total:100,
    objective:'traffic', currency:'EUR', start_date:day(1), end_date:day(20) }), 201);
  const object = 'campaigns/objects/' + id;
  const path = object + '/domain';
  const send = (input = {}) => api(object, buyer.token, { ...details, ...fields, ...input });
  await check(send(), 201);
  const queue = async () => (await check(api('campaigns/objects/pending', admin))).find(o => o.campaign_id === id);
  const read = (version = 1) => check(api(path + '?version=' + version, buyer.token));
  const issue = (version = 1) => check(api(path, buyer.token, { version }));
  const verify = (proof, version = 1) => api(path + '/check', buyer.token, { version, challenge_id: proof.challenge_id });
  const review = (input = {}) => api(object + '/review', admin, { ...approval, ...input });
  return { id, buyer, admin, object, path, send, queue, read, issue, verify, review };
}

test('standalone TXT verifies only the exact host and version without approving an offer or mandate', async t => {
  const item = await fixture({ destination:'https://shop.example.org/sale?q=one', represented_by:'client', evidence:'Fictional mandate' });
  const other = await market.member('Other');
  await check(api(item.path, other.token, { version:1 }), 404);
  await check(api(item.path + '?version=1', other.token), 404);
  await check(api(item.path, item.buyer.token, {version:1, host:'example.org'}), 400);
  const [a,b] = await Promise.all([item.issue(), item.issue()]);
  assert.deepEqual(a.pending, b.pending);
  const proof = a.pending;
  assert.equal(proof.record, '_adnexus-ad.shop.example.org');
  assert.match(proof.code, /^adnexus-ad-[a-f0-9]{32}$/);
  assert.equal((await item.queue()).domain_verified, false);
  assert.ok(!JSON.stringify(await item.queue()).includes(proof.code));
  await check(api(item.path + '/check', other.token, {version:1, challenge_id:proof.challenge_id}), 404);
  let queries = 0;
  t.mock.method(Resolver.prototype, 'resolveTxt', async name => {
    queries++;
    assert.equal(name, proof.record + '.');
    return [[proof.code.slice(0, 9), proof.code.slice(9)]];
  });
  const results = await Promise.all([item.verify(proof), item.verify(proof)]);
  assert.equal(results.filter(r => r.status === 200).length, 1);
  assert.ok([409,429].includes(results.find(r => r.status !== 200).status));
  assert.equal(queries, 1);
  const valid = await item.read();
  assert.equal(valid.verified, true);
  assert.equal(valid.pending, null);
  assert.equal(valid.source, 'advertiser_dns');
  assert.ok(Date.parse(valid.valid_until) > Date.parse(valid.verified_at));
  await check(item.verify(proof), 409);
  assert.equal((await item.queue()).domain_verified, true);
  assert.equal((await item.queue()).status, 'pending');
  assert.deepEqual(await database.all('SELECT id FROM platforms WHERE user_id=$1', [item.buyer.id]), []);
  await check(item.review(), 409);
  await check(api(item.object + '/evidence', item.admin, {version:1, review_round:1}));
  await check(item.review());
  const draft = (await check(api('campaigns/drafts', item.buyer.token)))[0];
  const checks = draft.ad_object.checks;
  assert.equal(checks.domain.host, 'shop.example.org');
  assert.equal(checks.authority.source, 'private_evidence');
  assert.equal(checks.page.confirmed, true);
  assert.equal(checks.offer.confirmed, true);
  assert.ok(!JSON.stringify(draft).includes('Fictional mandate'));
  await check(item.send({previous_version:1, destination:'https://other.example.org/sale'}), 201);
  assert.equal((await item.read(2)).verified, false);
  assert.equal((await item.queue()).status, 'pending');
  await check(item.verify(proof, 2), 409);
});

test('a late TXT answer cannot transfer to a replacement at the same address', async t => {
  const item = await fixture();
  const { pending } = await item.issue();
  t.mock.method(Resolver.prototype, 'resolveTxt', async () => {
    await check(item.review());
    await check(item.send({previous_version:1, offer:'New terms at the same URL'}), 201);
    return [[pending.code]];
  });
  await check(item.verify(pending), 409);
  assert.equal((await item.read(2)).verified, false);
  await check(item.review(), 409);
  assert.equal((await item.queue()).version, 2);
});

test('DNS outage, stale TXT and renewal preserve independent review and the old expiry', async t => {
  const item = await fixture();
  const first = (await item.issue()).pending;
  const unlock = () => database.run('UPDATE ad_domain_proofs SET retry_at=NULL WHERE campaign_id=$1', [item.id]);
  let answer;
  t.mock.method(Resolver.prototype, 'resolveTxt', async () => {
    if (!answer) throw Object.assign(new Error('Unavailable'), {code:'ETIMEOUT'});
    return [[answer]];
  });
  await check(item.verify(first), 503);
  const down = await item.read();
  assert.equal(down.pending.result, 'unavailable');
  assert.ok(Date.parse(down.pending.retry_at) > Date.now());
  await check(item.verify(first), 429);
  await unlock();
  answer = first.code + '-wrong';
  await check(item.verify(first), 400);
  assert.equal((await item.read()).pending.result, 'missing');
  await database.run("UPDATE ad_domain_proofs SET challenge_until=now()-interval '1 second' WHERE campaign_id=$1", [item.id]);
  await check(item.verify(first), 409);
  const second = (await item.issue()).pending;
  assert.notEqual(first.code, second.code);
  await unlock();
  answer = first.code;
  await check(item.verify(second), 400);
  await unlock();
  answer = second.code;
  await check(item.verify(second));
  await check(api(item.path, item.buyer.token, {version:1}), 409);
  await database.run("UPDATE ad_domain_proofs SET valid_until=now()+interval '29 days' WHERE campaign_id=$1", [item.id]);
  const renewal = await item.issue();
  assert.equal(renewal.verified, true);
  await check(item.verify(renewal.pending), 400);
  assert.equal((await item.read()).valid_until, renewal.valid_until);
  await unlock();
  answer = renewal.pending.code;
  const renewed = await check(item.verify(renewal.pending));
  assert.ok(Date.parse(renewed.valid_until) > Date.parse(renewal.valid_until));
  await database.run("UPDATE ad_domain_proofs SET valid_until=now()-interval '1 second' WHERE campaign_id=$1", [item.id]);
  assert.equal((await item.queue()).domain_verified, false);
  await check(item.review());
  assert.equal((await item.read()).verified, false);
});

test('a hosted channel stays on the manual path even when an account submits a website label', async () => {
  for (const kind of ['channel','website']) {
    const item = await fixture({ kind, destination:'https://t.me/ExampleChannel' });
    assert.equal((await item.read()).can_start, false);
    await check(api(item.path, item.buyer.token, { version:1 }), 409);
    await check(item.review());
  }
});

test('changing the owner during lookup invalidates the response and hides the pending code', async t => {
  const item = await fixture();
  const next = await market.member('Other');
  const { pending } = await item.issue();
  t.mock.method(Resolver.prototype, 'resolveTxt', async () => {
    await database.run('UPDATE campaigns SET user_id=$1 WHERE id=$2', [next.id, item.id]);
    return [[pending.code]];
  });
  await check(item.verify(pending), 404);
  const current = await check(api(item.path + '?version=1', next.token));
  assert.equal(current.verified, false);
  assert.equal(current.pending, null);
  const fresh = await check(api(item.path, next.token, {version:1}));
  assert.notEqual(fresh.pending.challenge_id, pending.challenge_id);
  await check(api(item.path + '/check',next.token,{version:1,challenge_id:pending.challenge_id}),409);
});

test('both parties see the booked checks and access status, erasure waits for dispute and appeal', async () => {
  const { reserve } = require('../testing/reservations');
  const { cleanup } = require('../backend/services/campaign/adRetention');
  const item = await fixture({ represented_by:'client', evidence:'Fictional mandate' });
  await item.issue();
  await check(api(item.object + '/evidence', item.admin, {version:1, review_round:1}));
  await check(item.review({authorized:'true'}),400);
  await check(item.review());
  const owner = await market.member('Publisher');
  const site = await market.publish(owner);
  const booking = await reserve(api, item.buyer, owner, site, 5, 3, 'native', {campaignId:item.id});
  const read = async actor => (await check(api('campaigns/bookings?id='+booking.id,actor.token)))[0];
  const initial = await read(item.buyer);
  assert.equal(initial.platform_url,site.url);
  assert.equal(initial.platform_proof.method,'manual');
  assert.equal(initial.platform_proof.status,'verified');
  assert.ok(Date.parse(initial.platform_proof.valid_until)>Date.now());
  assert.equal(initial.ad_object.checks.authority.source,'private_evidence');
  assert.deepEqual((await read(owner)).ad_object,initial.ad_object);
  assert.ok(!JSON.stringify(initial).includes('Fictional mandate'));
  await database.run("UPDATE platform_verification SET expires_at=(now() AT TIME ZONE 'UTC')-interval '1 day' WHERE platform_id=$1",[site.id]);
  assert.equal((await read(owner)).platform_proof.status,'expired');
  const path = 'campaigns/settlement/';
  const dispute = await check(api(path+booking.id,item.buyer.token,{action:'open',case_id:null,note:'Check delivery'}),201);
  const policy = {evidenceDays:10,accessDays:20};
  const empty = {apply:true,evidence:0,access:0,domains:0};
  const apply = () => cleanup({...policy,apply:true});
  await assert.rejects(cleanup({}),RangeError);
  await assert.rejects(cleanup({...policy,accessDays:1}),RangeError);
  await assert.rejects(cleanup({...policy,apply:'false'}),RangeError);
  // Simulate an inconsistent restored close date. Even here the open case must win.
  const age = () => database.run("UPDATE campaigns SET status='completed',settled_at=now()-interval '31 days' WHERE id=$1",[item.id]);
  await database.run("UPDATE campaign_ad_objects SET submitted_at=now()-interval '32 days' WHERE campaign_id=$1",[item.id]);
  await age();
  assert.deepEqual(await apply(),empty);
  await database.run("UPDATE campaigns SET status='active',settled_at=NULL,completed_at=NULL WHERE id=$1",[item.id]);
  await check(api(path+'reviews/'+booking.id,item.admin,{case_id:dispute.id,outcome:'failed',
    amount:0,fault:'unknown',note:'No confirmed placement'}));
  await age();
  assert.deepEqual(await apply(),empty);
  await database.run('UPDATE booking_disputes SET appeal_until=$2 WHERE id=$1',[dispute.id,day(-1)]);
  const due = {...empty,evidence:1,domains:1};
  assert.deepEqual(await cleanup(policy),{...due,apply:false});
  assert.deepEqual(await apply(),due);
  const wiped = await database.get('SELECT evidence,evidence_removed_at FROM campaign_ad_objects WHERE campaign_id=$1',[item.id]);
  assert.equal(wiped.evidence,null);
  assert.ok(wiped.evidence_removed_at);
  assert.deepEqual((await read(owner)).ad_object,initial.ad_object);
  await database.run("UPDATE ad_evidence_views SET opened_at=now()-interval '21 days' WHERE campaign_id=$1",[item.id]);
  assert.deepEqual(await apply(),{...empty,access:1});
  assert.deepEqual(await apply(),empty);
});
