const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, unique, password } = require('../testing/marketplace');
const { details, approval } = require('../testing/adObjects');
const { requestPlacement } = require('../testing/tasks');
const { reserve } = require('../testing/reservations');

let market, api, owner, buyer, site, admin, other;
const objects = 'campaigns/objects/';
const reports = objects+'reports';
const requests = 'campaigns/requests/';
const login = async usernameOrEmail => (await api('users/login',null,{usernameOrEmail,password})).accessToken;
before(async () => {
  market = marketplace(await start());
  api = market.api;
  other = await market.member('Other');
});
beforeEach(async () => {
  admin = await login('DemoAdmin');
  buyer = await market.member('Buyer');
  owner = await market.member('Host');
  site = await market.publish(owner);
});
after(stop);

const report = (id, token=owner.token, version=1, reason='redirect') => api(reports+'/'+id,token,{version,reason});
const resolve = (id, decision, token=admin, checked=true) => api(reports+'/'+id+'/resolve',token,{decision,checked});
const read = async (id, token=owner.token) => (await api('campaigns/requests?box='+
  (token===buyer.token?'sent':'incoming')+'&id='+id,token)).data[0];
const summary = async id => (await api('campaigns/drafts',buyer.token)).data.find(item=>item.id===id);
const lookup = async (title, token=admin) => (await api(reports,token)).data.find(item=>item.title===title);
const close = id => api('campaigns/settlement/campaigns/'+id+'/close',buyer.token,{});
const accept = id => api(requests+id,owner.token,{status:'accepted'});
const withdraw = id => api(requests+id+'/withdraw',buyer.token,{});
const send = (campaignId, platform, object_version=1) => api('campaigns/requests',buyer.token,
  {campaignId,object_version,platforms:[{id:platform.id,model:'cpm',rate:10,currency:'EUR',format:'native'}]});
const evidence = (id, token, version=2, review_round=1) => api(objects+id+'/evidence',token,{version,review_round});
const submit = (id, secret) => api(objects+id,buyer.token,{...details,previous_version:1,represented_by:'client',evidence:secret});
const review = (id,token,fields={}) => api(objects+id+'/review',token,{...approval,version:2,...fields});
const setRole = (id,role) => database.run('UPDATE users SET is_moderator=$2 WHERE id=$1',[id,role]);

test('only a current participant can report, one case is opened per version and a stale decision cannot release another case',async () => {
  const {id,title,campaignId} = await requestPlacement(market,buyer,site);
  const partner = await market.member('Partner');
  const second = await market.publish(partner);
  const next = (await send(campaignId,second)).data[0].id;
  assert.equal((await read(id)).can_report_page,true);
  assert.equal((await read(id,buyer.token)).can_report_page,false);
  for (const token of [buyer.token,other.token,partner.token]) assert.equal((await report(id,token)).status,404);
  assert.equal((await report(id,owner.token,2)).status,409);
  assert.equal((await report(id,owner.token,1,'bad')).status,400);
  const attempts = await Promise.all([report(id),report(id)]);
  assert.deepEqual(attempts.map(r=>r.status).sort(),[201,409]);
  assert.equal((await report(next,partner.token)).status,409);
  assert.equal((await accept(id)).status,409);
  assert.equal((await read(next,partner.token)).status,'unavailable');
  assert.equal((await read(id,buyer.token)).ad_object.page_review,'pending');
  assert.equal((await summary(campaignId)).ad_object.page_review,'pending');
  const third = await market.publish(owner);
  assert.equal((await send(campaignId,third)).status,409);
  assert.equal((await api(reports,owner.token)).status,403);
  const first = await lookup(title);
  assert.equal(first.reason,'redirect');
  for (const key of ['evidence','reviewer_id','reporter_id','request_id']) assert.ok(!(key in first));
  for (const user of [owner,buyer,partner]) {
    await setRole(user.id,1);
    assert.equal(await lookup(title,user.token),undefined);
    assert.equal((await resolve(first.id,'cleared',user.token)).status,403);
  }
  assert.equal((await resolve(first.id,'cleared',admin,false)).status,400);
  const results = await Promise.all([resolve(first.id,'cleared'),resolve(first.id,'cleared')]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.equal((await read(id)).can_report_page,false);
  assert.equal((await report(id)).status,409);
  assert.equal((await read(id)).status,'pending');
  assert.equal((await send(campaignId,third)).status,201);
  assert.equal((await report(next,partner.token)).status,201);
  const later = await lookup(title);
  assert.notEqual(later.id,first.id);
  assert.equal((await resolve(first.id,'cleared')).status,409);
  assert.equal((await accept(id)).status,409);
  assert.equal((await resolve(later.id,'cleared')).status,200);
  assert.equal((await accept(id)).status,200);
  const notices = await database.all("SELECT type FROM notifications WHERE user_id=$1 AND type IN ('ad_page_report','ad_page_review')",[buyer.id]);
  assert.equal(notices.length,4);
});

test('confirmed changes stop offers and bookings, while a separately approved replacement can be sent',async () => {
  const {id,campaignId,title} = await requestPlacement(market,buyer,site);
  assert.equal((await accept(id)).status,200);
  const propose = previous_id => api(requests+id+'/proposals',buyer.token,
    {previous_id,start_date:day(4),end_date:day(6),volume:2000});
  const offer = (await propose(null)).data;
  const book = () => api(requests+id+'/book',owner.token,{proposal_id:offer.id});
  assert.equal((await report(id)).status,201);
  assert.equal((await propose(offer.id)).status,409);
  assert.equal((await book()).status,409);
  const incident = await lookup(title);
  const another = await market.publish(owner);
  assert.equal((await resolve(incident.id,'changed_offer')).status,200);
  assert.equal((await read(id)).ad_object.page_review,'changed_offer');
  assert.equal((await send(campaignId,another)).status,409);
  assert.equal((await book()).status,409);
  const version = await api(objects+campaignId,buyer.token,{...details,previous_version:1,destination:'https://example.org/new'});
  assert.equal(version.status,201);
  assert.equal((await send(campaignId,another,2)).status,409);
  assert.equal((await review(campaignId,admin)).status,200);
  assert.equal((await send(campaignId,another,2)).status,201);
  assert.equal((await book()).status,409);
  assert.equal((await read(id)).ad_object.destination,details.destination);
  assert.equal((await summary(campaignId)).budget_remaining,'250.00');
  assert.equal((await api(requests+id+'/close',buyer.token,{proposal_id:offer.id,reason:'Page changed'})).status,200);
  assert.equal((await report(id)).status,409);
});

test('a report on a booked version preserves the original destination, dates and budget, including after a new review',async () => {
  const order = await reserve(api,buyer,owner,site);
  const get = async token => (await api('campaigns/bookings?id='+order.id,token)).data[0];
  const before = await get(owner.token);
  const original = await summary(order.campaignId);
  assert.equal(before.can_report_page,true);
  assert.equal((await api(objects+order.campaignId,buyer.token,{...details,previous_version:1,destination:'https://example.org/next'})).status,201);
  assert.equal((await review(order.campaignId,admin)).status,200);
  assert.equal((await report(order.requestId,owner.token,2)).status,409);
  assert.equal((await report(order.requestId)).status,201);
  assert.equal((await resolve((await lookup(order.title)).id,'redirect')).status,200);
  for (const user of [owner,buyer]) {
    const current = await get(user.token);
    for (const field of ['start_date','end_date','agreed_price','status','settlement_status']) assert.equal(current[field],before[field]);
    assert.deepEqual(current.ad_object,{...before.ad_object,page_review:'redirect'});
    assert.equal(current.can_report_page,false);
  }
  const draft = await summary(order.campaignId);
  assert.equal(draft.budget_remaining,original.budget_remaining);
  assert.equal(draft.ad_object.page_review,null);
  assert.equal((await send(order.campaignId,await market.publish(owner),2)).status,201);
});

test('withdrawal and campaign closure retire pending reports and evidence, with no silent finding against the advertiser',async () => {
  const {id,title,campaignId} = await requestPlacement(market,buyer,site);
  assert.equal((await report(id)).status,201);
  const incident = await lookup(title);
  const secret = unique('Mandate');
  assert.equal((await submit(campaignId,secret)).status,201);
  assert.equal((await evidence(campaignId,admin)).data.evidence,secret);
  assert.equal((await close(campaignId)).status,409);
  assert.equal((await withdraw(id)).status,200);
  assert.equal((await report(id)).status,409);
  assert.equal((await close(campaignId)).status,200);
  assert.equal((await evidence(campaignId,admin)).status,409);
  assert.equal((await review(campaignId,admin)).status,409);
  assert.equal(await lookup(title),undefined);
  assert.equal((await resolve(incident.id,'changed_offer')).status,409);
  const row = await database.get('SELECT state,reviewer_id FROM ad_object_reports WHERE id=$1',[incident.id]);
  assert.deepEqual(row,{state:'archived',reviewer_id:null});
  assert.ok(!JSON.stringify(await summary(campaignId)).includes(secret));
});

test('client evidence is scoped to the current role, reviewer and retry round even with an existing session',async () => {
  const {campaignId} = await requestPlacement(market,buyer,site);
  const reviewer = await market.member('Reviewer');
  await setRole(reviewer.id,1);
  const secret = unique('Mandate');
  assert.equal((await submit(campaignId,secret)).status,201);
  const queue = await api(objects+'pending',reviewer.token);
  assert.ok(!JSON.stringify(queue).includes(secret));
  for (const person of [owner,buyer]) {
    await setRole(person.id,1);
    assert.equal((await evidence(campaignId,person.token)).status,403);
  }
  assert.equal((await evidence(campaignId,reviewer.token)).data.evidence,secret);
  assert.equal((await evidence(campaignId,reviewer.token)).status,200);
  assert.equal((await review(campaignId,admin)).status,409);
  await setRole(reviewer.id,0);
  assert.equal((await evidence(campaignId,reviewer.token)).status,403);
  assert.equal((await review(campaignId,reviewer.token)).status,403);
  assert.equal((await api(objects+'pending',reviewer.token)).status,403);
  assert.equal((await review(campaignId,admin,{decision:'unavailable',comment:'Page offline'})).status,200);
  await setRole(reviewer.id,1);
  assert.equal((await evidence(campaignId,reviewer.token)).status,409);
  await database.run("UPDATE campaign_ad_objects SET retry_at=now()-interval '1 minute' WHERE campaign_id=$1 AND version=2",[campaignId]);
  assert.equal((await evidence(campaignId,reviewer.token)).status,409);
  assert.equal((await review(campaignId,reviewer.token,{review_round:2})).status,409);
  assert.equal((await evidence(campaignId,reviewer.token,2,2)).data.evidence,secret);
  assert.equal((await review(campaignId,reviewer.token,{review_round:2})).status,200);
  assert.equal((await evidence(campaignId,reviewer.token,2,2)).status,409);
  const views = await database.all('SELECT * FROM ad_evidence_views WHERE campaign_id=$1 ORDER BY review_round',[campaignId]);
  assert.deepEqual(views.map(v=>v.review_round),[1,2]);
  assert.ok(!JSON.stringify(views).includes(secret));
});

// Force an HTTP request to pass authentication, then wait on the campaign.
// Wait for PostgreSQL to confirm the lock conflict before changing the facts.
async function whileWaiting(id, request, update) {
  const client = await database.pool.connect();
  let result;
  try {
    await client.query('BEGIN');
    const lock = await client.query('SELECT pg_backend_pid() AS pid FROM campaigns WHERE id=$1 FOR UPDATE',[id]);
    result = request();
    for (let i=0; i<200; i++) {
      const row = await database.get(`SELECT EXISTS (SELECT FROM pg_stat_activity
        WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))) AS blocked`,[lock.rows[0].pid]);
      if (row.blocked) {
        await update(client);
        await client.query('COMMIT');
        return await result;
      }
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.fail('Expected a request waiting on the campaign');
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await result;
  }
}

test('removing the role after authentication prevents opening evidence or approving while waiting for the campaign',async () => {
  const {campaignId} = await requestPlacement(market,buyer,site);
  const reviewer = await market.member('Reviewer');
  const secret = unique('Mandate');
  assert.equal((await submit(campaignId,secret)).status,201);
  const revoke = client => client.query('UPDATE users SET is_moderator=0 WHERE id=$1',[reviewer.id]);
  await setRole(reviewer.id,1);
  const denied = await whileWaiting(campaignId,()=>evidence(campaignId,reviewer.token),revoke);
  assert.equal(denied.status,403);
  assert.ok(!JSON.stringify(denied).includes(secret));
  assert.equal((await database.all('SELECT FROM ad_evidence_views WHERE campaign_id=$1',[campaignId])).length,0);
  await setRole(reviewer.id,1);
  assert.equal((await evidence(campaignId,reviewer.token)).status,200);
  const decision = await whileWaiting(campaignId,()=>review(campaignId,reviewer.token),revoke);
  assert.equal(decision.status,403);
  assert.equal((await summary(campaignId)).ad_object.status,'pending');
});

test('a report committed while accepting the request blocks acceptance before any notification',async () => {
  const {campaignId,id,title} = await requestPlacement(market,buyer,site);
  const response = await whileWaiting(campaignId,()=>accept(id),client=>client.query(`INSERT INTO ad_object_reports
    (campaign_id,version,request_id,reporter_id,reason) VALUES ($1,1,$2,$3,'redirect')`,[campaignId,id,owner.id]));
  assert.equal(response.status,409);
  assert.equal((await read(id)).status,'unavailable');
  assert.equal((await database.get('SELECT status FROM placement_requests WHERE id=$1',[id])).status,'pending');
  assert.equal((await database.all("SELECT FROM notifications WHERE user_id=$1 AND type='placement_accepted'",[buyer.id])).length,0);
  assert.equal((await resolve((await lookup(title)).id,'cleared')).status,200);
  assert.equal((await accept(id)).status,200);
});
