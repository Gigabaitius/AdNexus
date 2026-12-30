const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, unique, password } = require('../testing/marketplace');
const { approval, details } = require('../testing/adObjects');
const { reserve } = require('../testing/reservations');

let api, market, owner, buyer, site, admin;
before(async () => {
  market = marketplace(await start());
  api = market.api;
  owner = await market.member('Publisher');
  buyer = await market.member('Buyer');
  site = await market.publish(owner);
  admin = (await api('users/login', null, { usernameOrEmail: 'DemoAdmin', password })).accessToken;
});
after(stop);

async function campaign(token = buyer.token) {
  const result = await api('campaigns/drafts', token, { title: unique('Tours'), currency: 'EUR',
    objective: 'traffic', budget_total: 250, start_date: day(0), end_date: day(30) });
  assert.equal(result.status, 201);
  return result.data.id;
}
const path = id => 'campaigns/objects/' + id;
const submit = (id, fields = {}, token = buyer.token) => api(path(id), token, { ...details, ...fields });
const review = (id, fields = {}, token = admin) => api(path(id) + '/review', token, { ...approval, ...fields });
const pending = async (id, token = admin) => (await api('campaigns/objects/pending', token)).data.find(o => o.campaign_id === id);
const openEvidence = (id, version = 1, review_round = 1, token = admin) =>
  api(path(id)+'/evidence',token,{version,review_round});
const send = (campaignId, object_version = 1, platform = site) => api('campaigns/requests', buyer.token,
  { campaignId, object_version, platforms: [{ id: platform.id, format: 'native', model: 'cpm', rate: 10, currency: 'EUR' }] });
const inbox = async id => (await api('campaigns/requests?box=incoming', owner.token)).data.find(r => r.id === id);

test('unreviewed or unverifiable offers cannot be sent, even by a direct API request', async () => {
  const id = await campaign();
  assert.equal((await send(id)).status, 409);
  assert.equal((await submit(id, {}, owner.token)).status, 404);
  assert.equal((await submit(id, { represented_by: 'client', evidence: ' ' })).status, 400);
  for (const destination of ['file:///private', 'http://localhost', 'https://127.0.0.1', 'https://[::1]',
    'https://user:pass@example.com/', 'https://example.com:8080', 'http://intranet.local']) {
    assert.equal((await submit(id, { destination })).status, 400, destination);
  }
  assert.equal((await submit(id, { status: 'approved', reviewed_by: buyer.id })).data.status, 'pending');
  assert.equal((await send(id)).status, 409);
  assert.equal((await api('campaigns/objects/pending', owner.token)).status, 403);
  assert.equal((await review(id, {}, owner.token)).status, 403);
  for (const field of ['matches', 'authorized', 'reachable']) {
    assert.equal((await review(id, { [field]: false })).status, 400);
  }
  assert.equal((await review(id, { decision: 'changes_requested' })).status, 400);
  assert.equal((await review(id, { decision: 'changes_requested', comment: 'Missing authorization' })).status, 200);
  assert.equal((await send(id)).status, 409);
  assert.equal((await submit(id, { previous_version: 1 })).data.version, 2);
  assert.equal((await review(id)).status, 409);
  assert.equal((await review(id, { version: 2 })).status, 200);
  assert.equal((await send(id, 1)).status, 409);
  assert.equal((await send(id, 2)).status, 201);
});

test('a moderator cannot fetch or approve their own object', async () => {
  const user = await market.member('Reviewer');
  await database.run('UPDATE users SET is_moderator = 1 WHERE id = $1', [user.id]);
  const token = (await api('users/login', null, { usernameOrEmail: user.username, password })).accessToken;
  const id = await campaign(token);
  const submitted = await submit(id, {}, token);
  assert.equal(submitted.status, 201, submitted.message);
  assert.equal(await pending(id, token), undefined);
  assert.equal((await review(id, {}, token)).status, 403);
  assert.equal((await review(id)).status, 200);
});

test('a failed availability check schedules a retry, excludes early decisions and permits later approval', async () => {
  const id = await campaign();
  await submit(id);
  const retry = await review(id, { decision: 'unavailable', comment: 'Page not responding' });
  assert.equal(retry.status, 200);
  assert.equal(Date.parse(retry.data.retry_at) - Date.parse(retry.data.reviewed_at), 3600000);
  assert.equal(await pending(id), undefined);
  assert.equal((await review(id)).status, 409);
  assert.equal((await send(id)).status, 409);
  await database.run("UPDATE campaign_ad_objects SET retry_at = now() - interval '1 minute' WHERE campaign_id = $1", [id]);
  const reopened = await pending(id);
  assert.equal(reopened.comment, 'Page not responding');
  assert.equal(reopened.review_round, 2);
  assert.equal((await review(id)).status, 409);
  assert.equal((await review(id, {review_round: 2, decision: 'unavailable', comment: 'Still down'})).status, 200);
  await database.run("UPDATE campaign_ad_objects SET retry_at = now() - interval '1 minute' WHERE campaign_id = $1", [id]);
  assert.equal((await review(id, {review_round: 2})).status, 409);
  assert.equal((await review(id, {review_round: (await pending(id)).review_round})).status, 200);
  assert.equal((await send(id)).status, 201);
});

test('simultaneous submissions and reviews commit a single version, decision and notification', async () => {
  const id = await campaign();
  const results = await Promise.all([submit(id), submit(id)]);
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
  const decisions = await Promise.all([review(id), review(id)]);
  assert.deepEqual(decisions.map(r => r.status).sort(), [200, 409]);
  const entries = await database.all(`SELECT n.id FROM notifications n JOIN campaigns c ON c.user_id = n.user_id
    WHERE c.id = $1 AND n.type = 'ad_object_review' AND n.message LIKE '%' || c.title`, [id]);
  assert.equal(entries.length, 1);
});

test('a new review cannot change an earlier request or expose private evidence', async () => {
  const id = await campaign();
  const secret = unique('Mandate');
  const first = await submit(id, { represented_by: 'client', evidence: secret });
  assert.ok(!JSON.stringify(first).includes(secret));
  const item = await pending(id);
  assert.equal(item.has_evidence,true);
  assert.ok(!JSON.stringify(item).includes(secret));
  assert.equal((await review(id)).status,409);
  assert.equal((await openEvidence(id)).data.evidence,secret);
  assert.equal(item.domain_verified, false);
  assert.equal((await review(id)).status, 200);
  const r1 = (await send(id)).data[0];
  const original = (await inbox(r1.id)).ad_object;
  assert.equal(original.version, 1);
  assert.equal(original.represented_by, 'client');
  assert.ok(original.reviewed_at);
  assert.equal(original.destination, details.destination);
  assert.equal(original.principal, details.principal);
  assert.ok(!JSON.stringify(await inbox(r1.id)).includes(secret));
  assert.ok(!JSON.stringify(await api('campaigns/drafts', buyer.token)).includes(secret));
  const second = await market.publish(owner);
  const destination = 'https://new.example.com/detail';
  await submit(id, { previous_version: 1, name: 'New service', destination });
  assert.equal((await send(id, 1, second)).status, 409);
  assert.equal((await send(id, 2, second)).status, 409);
  assert.equal((await review(id, { version: 2 })).status, 200);
  assert.equal((await send(id, 1, second)).status, 409);
  const r2 = (await send(id, 2, second)).data[0];
  assert.equal((await inbox(r2.id)).ad_object.destination, destination);
  assert.deepEqual((await inbox(r1.id)).ad_object, original);
  assert.equal((await api('campaigns/requests/' + r1.id, owner.token, { status: 'accepted' })).status, 200);
});

test('the booked version fixes the entire destination, including path and query, at submission and approval', async () => {
  const destination = 'https://example.com/guide?city=1';
  const booking = await reserve(api, buyer, owner, site, 6, 1, 'native', { destination });
  const url = 'campaigns/bookings/' + booking.id + '/creative';
  await submit(booking.campaignId, { previous_version: 1, destination: 'https://other.example.com/' });
  await review(booking.campaignId, { version: 2 });
  const listing = await api('campaigns/bookings?id=' + booking.id, owner.token);
  assert.equal(listing.data[0].ad_object.destination, destination);
  const save = landing_url => api(url, buyer.token,
    { action: 'submit', revision: 0, headline: 'City', body: 'Tours', cta: 'Visit', landing_url }, 'PUT');
  for (const target of ['https://other.example.com/', 'https://example.com/other', 'https://example.com/guide?city=2']) {
    assert.equal((await save(target)).status, 409);
  }
  assert.equal((await save(destination)).status, 200);
  await database.run('UPDATE booking_creatives SET landing_url = $2 WHERE booking_id = $1', [booking.id, details.destination]);
  const decide = decision => api(url + '/review', owner.token, { revision: 1, decision, comment: 'Correct the URL' });
  assert.equal((await decide('approved')).status, 409);
  assert.equal((await decide('changes_requested')).status, 200);
});

test('DNS renewal only confirms the exact host and cannot replace review of an offer or a mandate', async t => {
  const { Resolver } = require('node:dns/promises');
  const hostname = unique('agency').toLowerCase()+'.example.org';
  const item = await market.publish(buyer, {url:'https://'+hostname+'/'}, false);
  const proof = 'platforms/'+item.id+'/verify';
  const challenge = async () => (await api(proof,buyer.token,{method:'dns_record'})).data;
  const check = ({challenge_id}) => api(proof+'/check',buyer.token,{challenge_id});
  const expire = days => database.run(`UPDATE platform_verification SET dns_checked_at=NULL,
    expires_at=(now() AT TIME ZONE 'UTC')+$2::int*interval '1 day' WHERE platform_id=$1`,[item.id,days]);
  const id = await campaign();
  const sub = await campaign();
  await submit(id,{destination:'https://'+hostname+'/guide',represented_by:'client',evidence:'Client reference'});
  await submit(sub,{destination:'https://shop.'+hostname+'/guide'});
  assert.equal((await pending(id)).domain_verified,false);
  const first = await challenge();
  let txt = first.code;
  t.mock.method(Resolver.prototype,'resolveTxt',async name => {
    assert.equal(name,'_adnexus.'+hostname+'.');
    return [[txt]];
  });
  assert.equal((await check(first)).status,200);
  const proofStatus = await api('campaigns/objects/'+id+'/domain?version=1',buyer.token);
  assert.equal(proofStatus.data.source,'platform_dns');
  assert.equal(proofStatus.data.can_start,false);
  assert.equal((await pending(id)).domain_verified,true);
  assert.equal((await pending(sub)).domain_verified,false);
  assert.equal((await send(id)).status,409);
  assert.equal((await review(id,{authorized:false})).status,400);
  await expire(2);
  const renewal = await challenge();
  assert.notEqual(renewal.code,first.code);
  assert.equal((await check(renewal)).status,400);
  assert.equal((await pending(id)).domain_verified,true);
  await expire(-1);
  assert.equal((await pending(id)).domain_verified,false);
  txt = renewal.code;
  assert.equal((await check(renewal)).status,200);
  assert.equal((await pending(id)).domain_verified,true);
  assert.equal((await send(id)).status,409);
  const loss = await api('platforms/'+item.id+'/status',buyer.token,{action:'report_loss'});
  assert.equal(loss.status,200);
  assert.equal((await pending(id)).domain_verified,false);
  assert.equal((await api(proof,buyer.token,{method:'dns_record'})).status,409);
});

test('a later correction supersedes a scheduled retry and only the new review can proceed', async () => {
  const id = await campaign();
  await submit(id);
  await review(id, { decision: 'unavailable', comment: 'Closed page' });
  assert.equal((await submit(id, { previous_version: 1, destination: 'https://example.com/open' })).status, 201);
  await database.run(`UPDATE campaign_ad_objects SET retry_at = now() - interval '1 minute'
    WHERE campaign_id = $1 AND version = 1`, [id]);
  const queue = await api('campaigns/objects/pending', admin);
  assert.deepEqual(queue.data.filter(o => o.campaign_id === id).map(o => o.version), [2]);
  assert.equal((await review(id)).status, 409);
  assert.equal((await review(id, { version: 2 })).status, 200);
  assert.equal((await send(id, 2)).status, 201);
});

test('a publisher with moderator rights cannot see evidence or rule on a new version of their campaign', async () => {
  const publisher = await market.member('Reviewer');
  const listing = await market.publish(publisher);
  await database.run('UPDATE users SET is_moderator=1 WHERE id=$1', [publisher.id]);
  const token = (await api('users/login',null,{usernameOrEmail:publisher.username,password})).accessToken;
  const id = await campaign();
  await submit(id);
  assert.ok(await pending(id, token));
  assert.equal((await review(id)).status,200);
  assert.equal((await send(id,1,listing)).status,201);
  const evidence = unique('Mandate');
  const next = await submit(id,{previous_version:1,represented_by:'client',evidence});
  assert.equal(next.status,201);
  assert.equal(await pending(id,token),undefined);
  assert.equal((await review(id,{version:2},token)).status,403);
  assert.equal((await openEvidence(id,2,1,token)).status,403);
  assert.equal((await pending(id)).evidence,undefined);
  assert.equal((await openEvidence(id,2)).data.evidence,evidence);
  assert.equal((await review(id,{version:2})).status,200);
  const inbox = await api('campaigns/requests?box=incoming', token);
  assert.equal(inbox.data[0].ad_object.version,1);
  assert.ok(!JSON.stringify(inbox).includes(evidence));
});
