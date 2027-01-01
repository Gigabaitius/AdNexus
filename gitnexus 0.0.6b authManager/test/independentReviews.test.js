const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, unique } = require('../testing/marketplace');
const { login, check } = require('../testing/pilotChecks');
const { reserve } = require('../testing/reservations');
const { setWindow } = require('../testing/publications');
const { details, approval } = require('../testing/adObjects');
const { sweep } = require('../backend/services/campaign/settlement');

const base = 'campaigns/settlement/';
const requests = 'campaigns/requests/';
const objects = 'campaigns/objects/';
const failed = {outcome:'failed',amount:0,fault:'unknown',note:'No reliable evidence of publication'};
const full = {outcome:'fulfilled',amount:40.25,fault:'none',note:'Verified cancellation compensation'};
const basis = {method:'other',purpose:'compensation',source:'Signed agreement, clause 3, reference 145',verified:true};
let market, api, admin, buyer, owner, staff;
before(async () => {
  market = marketplace(await start());
  api = market.api;
  admin = await login(api,'DemoAdmin');
});
after(stop);
beforeEach(async () => {
  staff = [];
  buyer = await market.member('Buyer');
  owner = await market.member('Host');
});
afterEach(async () => {
  await database.run('UPDATE users SET is_moderator=0 WHERE id=ANY($1::int[])',[staff]);
});
async function promote(person) {
  staff.push(person.id);
  await database.run('UPDATE users SET is_moderator=1 WHERE id=$1',[person.id]);
  person.token = await login(api,person.username);
  return person.token;
}
const open = (item,case_id=null) => check(api(base+item.id,buyer.token,{
  action:case_id ? 'appeal' : 'open',case_id,note:'Please examine the placement'
}),201);
const review = (item,token=admin,decision) => api(base+'reviews/'+item.id,token,decision);
const send = (campaignId,site,message) => check(api('campaigns/requests',buyer.token,{
  campaignId,object_version:1,message,
  platforms:[{id:site.id,format:'native',platform_version:1,model:'cpm',currency:'EUR',rate:10}]
}),201);
const read = (item,token=buyer.token) => check(api(base+item.id,token));
async function ended() {
  const item = await reserve(api,buyer,owner,await market.publish(owner),7,1,'native',
    {volume:1000,basis:'volume',source:'Partner statistics'});
  await setWindow(database,item,-1);
  return item;
}

test('no proof of publication: neither full price nor one cent without verified grounds, no delivery credit for compensation',async () => {
  const item = await ended();
  const {id:case_id} = await open(item);
  const first = await check(review(item));
  assert.equal(first.evidence.terms.volume,1000);
  for (const key of ['ads','publications','reports']) assert.equal(first.evidence[key],null);
  for (const award of [full,{...full,outcome:'partial',amount:0.01}]) {
    for (const delivery_basis of [undefined,{method:'other',source:'Checked'},
      {...basis,verified:false},{...basis,source:' '},{...basis,verified_volume:1000}]) {
      await check(review(item,admin,{...award,case_id,delivery_basis}),400);
    }
  }
  await check(review(item,admin,{...full,case_id,delivery_basis:{...basis,purpose:'concession'}}),400);
  await check(review(item,admin,{...full,case_id,delivery_basis:basis,note:' '}),400);
  assert.equal((await read(item)).state,'disputed');
  await check(review(item,admin,{...full,case_id,delivery_basis:basis}));
  await check(review(item),404);
  assert.deepEqual((await read(item,owner.token)).cases[0].delivery_basis,basis);
  await database.run('UPDATE booking_disputes SET appeal_until=$2 WHERE id=$1',[case_id,day(-1)]);
  const [history] = await check(api('campaigns/reputation/history?id='+item.id,owner.token));
  const price = history.events.find(event=>event.metric==='completed');
  assert.equal(price.counted,false);
  assert.equal(price.result,'unconfirmed');
  assert.equal(history.volume.actual,null);
  assert.equal((await read(item)).accepted_amount,'40.25');
});

test('another publisher in the campaign cannot hear the appeal, even after promotion. An independent replacement preserves the reserve',async () => {
  const first = await reserve(api,buyer,owner,await market.publish(owner),7,1);
  const other = await market.member('Second');
  await reserve(api,buyer,other,await market.publish(other),7,1,'native',{campaignId:first.campaignId});
  await promote(other);
  const initial = await open(first);
  await check(review(first,admin,{...failed,case_id:initial.id}));
  const appeal = await open(first,initial.id);
  const submit = token => review(first,token,{...failed,case_id:appeal.id});
  for (const token of [other.token,admin]) {
    await check(review(first,token),404);
    await check(submit(token),404);
  }
  const transfer = () => api(base+'attention/'+first.id,admin,{case_id:appeal.id,revision:0});
  await check(transfer(),409);
  await database.run('UPDATE booking_disputes SET due_on=$2 WHERE id=$1',[appeal.id,day(-1)]);
  await sweep();
  await sweep();
  const alerts = await database.all(`SELECT title FROM notifications WHERE type='dispute_staffing'
    AND message LIKE $1 ORDER BY id`,['Booking #'+first.id+' ·%']);
  assert.deepEqual(alerts.map(a=>a.title),['Independent reviewer needed','Review deadline passed']);
  for (const token of [buyer.token,owner.token]) {
    const data = await read(first,token);
    assert.equal(data.cases[1].assigned,false);
    assert.equal(data.overdue,true);
    assert.equal(data.accepted_amount,null);
    assert.equal(data.cases[1].fault,null);
  }
  const draft = (await check(api('campaigns/drafts',buyer.token))).find(d=>d.id===first.campaignId);
  assert.equal(draft.reserved_total,'80.50');
  const reserveToken = await promote(await market.member('Reserve'));
  await sweep();
  assert.equal((await check(review(first,reserveToken))).case_id,appeal.id);
  await check(submit(reserveToken));
  assert.equal((await read(first)).state,'failed');
});

test('a reviewer receiving another request loses access immediately, before the next sweep',async () => {
  const item = await ended();
  const other = await market.member('Second');
  const site = await market.publish(other);
  const token = await promote(other);
  const original = await open(item);
  await check(review(item,admin,{...failed,case_id:original.id}));
  const appeal = await open(item,original.id);
  const {revision} = await check(review(item,token));
  await send(item.campaignId,site);
  await check(review(item,token),404);
  await check(review(item,token,{...failed,case_id:appeal.id,revision}),404);
  assert.ok(!(await check(api(base+'reviews',token))).some(row=>row.booking_id===item.id));
  assert.equal((await read(item)).cases[1].assigned,false);
  const reserveToken = await promote(await market.member('Backup'));
  await check(api(base+'attention/'+item.id,admin,{case_id:appeal.id,revision:0}));
  await check(review(item,token),404);
  const replacement = await check(review(item,reserveToken));
  await check(review(item,reserveToken,{case_id:appeal.id,revision:replacement.revision,...failed}));
});

test('an object approver receives a request. Another reviewer reopens the mandate and cannot clear their own order later',async () => {
  const site = await market.publish(owner);
  await promote(owner);
  const draft = await check(api('campaigns/drafts',buyer.token,{title:unique('City'),budget_total:150,
    currency:'EUR',objective:'traffic',start_date:day(1),end_date:day(30)}),201);
  const path = objects+draft.id;
  const secret = 'Authority for city tours, private exhibit 3';
  await check(api(path,buyer.token,{...details,represented_by:'client',evidence:secret}),201);
  const exhibit = (token,review_round) => api(path+'/evidence',token,{version:1,review_round});
  const approve = (token,review_round) => api(path+'/review',token,{...approval,review_round});
  await check(exhibit(owner.token,1));
  await check(approve(owner.token,1));
  const [request] = await send(draft.id,site,'Advertiser opening message');
  const route = requests+request.id;
  const accept = () => api(route,owner.token,{status:'accepted'});
  await check(accept(),409);
  const [sent] = await check(api('campaigns/requests?box=sent&id='+request.id,buyer.token));
  assert.match(sent.unavailable_reason,/independent second review/i);
  await check(exhibit(owner.token,2),403);
  await check(approve(owner.token,2),403);
  const other = await market.member('Reviewer');
  const second = await market.publish(other);
  await promote(other);
  const [pending] = await check(api(objects+'pending',other.token));
  assert.equal(pending.recheck,true);
  assert.equal(pending.review_round,2);
  assert.ok(!JSON.stringify(pending).includes(secret));
  await check(approve(other.token,2),409);
  await check(exhibit(other.token,2));
  await check(approve(other.token,2));
  await check(approve(other.token,2),409);
  await check(accept());
  await check(api(route+'/messages',owner.token,{client_id:randomUUID(),body:'Only the first placement'}),201);
  const proposal = await check(api(route+'/proposals',buyer.token,{previous_id:null,platform_version:1,
    start_date:day(7),end_date:day(8),volume:1000,agreed_price:40.25}),201);
  const book = () => api(route+'/book',owner.token,{proposal_id:proposal.id});
  // A second conflict after the proposal must still block the booking.
  await send(draft.id,second,'Other publisher only');
  await check(book(),409);
  await check(approve(other.token,3),403);
  await check(approve(admin,3),409);
  await check(exhibit(admin,3));
  await check(approve(admin,3));
  const item = await check(book(),201);
  const original = await database.get('SELECT reviewed_by FROM campaign_ad_objects WHERE campaign_id=$1',[draft.id]);
  assert.equal(original.reviewed_by,owner.id);
  await open(item);
  const {evidence} = await check(review(item));
  assert.ok(evidence.ad_object.rechecked_at);
  assert.equal(evidence.ad_object.exact_destination,true);
  assert.equal(evidence.ad_object.destination,details.destination);
  assert.deepEqual(evidence.messages.map(m=>[m.role,m.body]),[
    ['advertiser','Advertiser opening message'],['publisher','Only the first placement']]);
  assert.ok(evidence.messages.every(m=>Number.isFinite(Date.parse(m.at))));
  assert.ok(!JSON.stringify(evidence).includes(secret));
  assert.ok(!JSON.stringify(await read(item)).includes('Other publisher only'));
});

test('version-specific page findings invalidate stale rulings. A confirmed change reopens only a provisional decision',async () => {
  const item = await ended();
  const {id:case_id} = await open(item);
  const before = await check(review(item));
  const reports = objects+'reports';
  const report = () => check(api(reports+'/'+item.requestId,owner.token,{version:1,reason:'redirect'}),201);
  const resolve = async () => {
    const incident = (await check(api(reports,admin))).find(d=>d.title===item.title);
    await check(api(reports+'/'+incident.id+'/resolve',admin,{decision:'redirect',checked:true}));
  };
  await report();
  await check(review(item,admin,{case_id,revision:before.revision,...failed}),409);
  const waiting = await check(review(item));
  await resolve();
  await check(review(item,admin,{case_id,...failed}),409);
  await check(review(item,admin,{case_id,revision:waiting.revision,...failed}),409);
  const fresh = await check(review(item));
  assert.deepEqual(fresh.evidence.page_reviews,[]);
  assert.equal(fresh.evidence.latest_page_reviews[0].state,'redirect');
  assert.deepEqual(Object.keys(fresh.evidence.latest_page_reviews[0]).sort(),['at','decided_at','reason','state']);
  assert.equal(fresh.revision,before.revision+2);
  await check(review(item,admin,{case_id,revision:fresh.revision,...failed}));

  const next = await ended();
  const first = await open(next);
  await check(review(next,admin,{case_id:first.id,...failed}));
  await check(api(reports+'/'+next.requestId,owner.token,{version:1,reason:'redirect'}),201);
  assert.equal((await read(next)).state,'appealable');
  const incident = (await check(api(reports,admin))).find(d=>d.title===next.title);
  await check(api(reports+'/'+incident.id+'/resolve',admin,{decision:'redirect',checked:true}));
  const appeal = await read(next);
  assert.equal(appeal.state,'appeal');
  assert.equal(appeal.accepted_amount,null);
  assert.equal(appeal.cases[1].opened_by,'system');
  assert.equal(appeal.evidence.page_reviews[0].state,'redirect');
  await check(review(next),404);
});

test('role loss while a ruling is waiting for the campaign lock keeps both the decision and the reserve untouched',async () => {
  const item = await ended();
  const first = await open(item);
  await check(review(item,admin,{...failed,case_id:first.id}));
  const staffer = await market.member('Reviewer');
  const token = await promote(staffer);
  const appeal = await open(item,first.id);
  const {revision} = await check(review(item,token));
  const result = await require('../testing/whileBlocked')(database,
    client=>client.query('SELECT id FROM campaigns WHERE id=$1 FOR UPDATE',[item.campaignId]),
    ()=>review(item,token,{case_id:appeal.id,revision,...failed}),
    client=>client.query('UPDATE users SET is_moderator=0 WHERE id=$1',[staffer.id]));
  assert.equal(result.status,404);
  const data = await read(item);
  assert.equal(data.cases[1].assigned,false);
  assert.equal(data.cases[1].ruled_at,null);
  assert.equal(data.accepted_amount,null);
  const draft = (await check(api('campaigns/drafts',buyer.token))).find(d=>d.id===item.campaignId);
  assert.equal(draft.reserved_total,'40.25');
});

test('one-cent concession on appeal cannot carry the first reviewer’s volume into a report',async () => {
  const item = await ended();
  const first = await open(item);
  const claim = {method:'other',purpose:'delivery',verified:true,source:'External placement log 712, page 6'};
  const decide = verified_volume => review(item,admin,{...full,case_id:first.id,
    note:'External delivery log checked',delivery_basis:{...claim,verified_volume}});
  for (const invalid of [-1,0,1.5,'1',2147483648]) await check(decide(invalid),400);
  await check(decide(850));
  const token = await promote(await market.member('Reviewer'));
  const appeal = await open(item,first.id);
  const concession = {method:'other',purpose:'concession',verified:true,source:'Signed addendum 10, clause 3'};
  await check(review(item,token,{case_id:appeal.id,outcome:'partial',amount:40.24,
    fault:'none',note:'Agreed price reduced by one cent',delivery_basis:concession}));
  const data = await read(item);
  assert.equal(data.accepted_amount,'40.24');
  assert.equal(data.cases[0].delivery_basis.verified_volume,850);
  assert.deepEqual(data.cases[1].delivery_basis,concession);
  const [history] = await check(api('campaigns/reputation/history?id='+item.id,owner.token));
  assert.equal(history.volume.actual,null);
});
