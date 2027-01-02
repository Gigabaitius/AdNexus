const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, unique, password } = require('../testing/marketplace');
const { approveObject, details, approval } = require('../testing/adObjects');
const { requestPlacement } = require('../testing/tasks');
const { reserve } = require('../testing/reservations');
const { sweep } = require('../backend/services/campaign/settlement');

let market, api, buyer, owner, admin;
before(async () => {
  market = marketplace(await start());
  api = market.api;
  admin = (await api('users/login',null,{usernameOrEmail:'DemoAdmin',password})).accessToken;
});
beforeEach(async () => {
  buyer = await market.member('Brand');
  owner = await market.member('Editor');
});
after(stop);

const requests = 'campaigns/requests';
const drafts = 'campaigns/drafts';
const settlement = 'campaigns/settlement/';
const draftFor = (from,to,amount=100) => ({title:unique('Pilot'),currency:'EUR',budget_total:amount,
  objective:'traffic',start_date:day(from),end_date:day(to)});
async function draft(from,to,amount) {
  const result = await api(drafts,buyer.token,draftFor(from,to,amount));
  assert.equal(result.status,201,result.error);
  await approveObject(api,buyer.token,result.data.id);
  return result.data.id;
}
async function listing(site) {
  const result = await api('platforms/search?ids='+site.id);
  return {id:site.id,format:'native',...result.data[0].pricing};
}
const send = (campaignId,...platforms) => api(requests,buyer.token,{campaignId,platforms,object_version:1});
const summary = async id => (await api(drafts,buyer.token)).data.find(item=>item.id===id);
const close = id => api(settlement+'campaigns/'+id+'/close',buyer.token,{});
const accept = id => api(requests+'/'+id,owner.token,{status:'accepted'});
const withdraw = id => api(requests+'/'+id+'/withdraw',buyer.token,{});
const weekly = {pricing_model:'flat_rate',pricing:{flat_weekly:50},availability:{advance_booking_days:3}};

test('a batch one day short of the lead time and full period leaves no requests or notifications',async () => {
  const valid = await listing(await market.publish(owner));
  const week = await listing(await market.publish(owner,weekly));
  const id = await draft(0,8);
  const title = (await summary(id)).title;
  assert.equal((await send(id,valid,week)).status,409);
  assert.deepEqual((await summary(id)).requested,[]);
  assert.deepEqual(await database.all('SELECT id FROM notifications WHERE message LIKE $1',[title+'%']),[]);
  const exact = await draft(0,9);
  const result = await send(exact,week);
  assert.equal(result.status,201);
  assert.equal((await accept(result.data[0].id)).status,200);
  assert.equal((await api(requests+'/'+result.data[0].id+'/proposals',buyer.token,
    {previous_id:null,start_date:day(3),end_date:day(9),valid_until:day(0)})).status,201);
});

test('a late campaign start can also leave fewer days than the billing period',async () => {
  const week = await listing(await market.publish(owner,weekly));
  assert.equal((await send(await draft(20,25),week)).status,409);
  assert.equal((await send(await draft(20,26),week)).status,201);
});

test('advertiser can withdraw an unanswered request when a listing becomes private',async () => {
  const site = await market.publish(owner);
  const item = await requestPlacement(market,buyer,site);
  await database.run("UPDATE platforms SET visibility='private' WHERE id=$1",[site.id]);
  assert.equal((await accept(item.id)).status,409);
  const sent = (await api(requests+'?box=sent&id='+item.id,buyer.token)).data[0];
  assert.equal(sent.status,'unavailable');
  assert.equal(sent.can_withdraw,true);
  assert.equal(sent.unavailable_reason,'Listing no longer published.');
  const received = (await api(requests+'?box=incoming&id='+item.id,owner.token)).data[0];
  assert.equal(received.unavailable_reason,sent.unavailable_reason);
  assert.equal((await withdraw(item.id)).status,200);
  assert.equal((await withdraw(item.id)).status,409);
  assert.equal((await close(item.campaignId)).status,200);
});

test('a campaign with only closed negotiations can finish once, without a fictitious booking',async () => {
  const site = await market.publish(owner);
  const item = await requestPlacement(market,buyer,site);
  assert.equal((await close(item.campaignId)).status,409);
  await accept(item.id);
  assert.equal((await close(item.campaignId)).status,409);
  assert.equal((await api(requests+'/'+item.id+'/close',owner.token,{proposal_id:null,reason:'Incompatible dates'})).status,200);
  const state = await summary(item.campaignId);
  assert.deepEqual(state.placements,[]);
  assert.equal(state.can_close,true);
  const results = await Promise.all([close(item.campaignId),close(item.campaignId)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.equal((await summary(item.campaignId)).budget_remaining,'250.00');
  assert.equal((await close(await draft(0,7))).status,409);
});

async function cancelled() {
  const site = await market.publish(owner);
  const b = await reserve(api,buyer,owner,site);
  const path = 'campaigns/bookings/'+b.id;
  const change = await api(path+'/changes',buyer.token,{previous_id:null,kind:'cancel'});
  assert.equal((await api(path+'/decision',owner.token,{change_id:change.data.id,decision:'approved'})).status,200);
  return b.campaignId;
}

test('closing a campaign prevents a stale tab from submitting a new advertising object',async () => {
  const id = await cancelled();
  assert.equal((await close(id)).status,200);
  assert.equal((await api('campaigns/objects/'+id,buyer.token,{...details,previous_version:1})).status,409);
  assert.equal((await summary(id)).ad_object.version,1);
});

test('a pending replacement is retired from moderation on campaign closure',async () => {
  const id = await cancelled();
  const url = 'campaigns/objects/'+id;
  assert.equal((await api(url,buyer.token,{...details,previous_version:1})).status,201);
  assert.equal((await close(id)).status,200);
  const result = await api(url+'/review',admin,{...approval,version:2});
  assert.equal(result.status,409);
  assert.equal((await summary(id)).ad_object.status,'withdrawn');
  assert.ok(!(await api('campaigns/objects/pending',admin)).data.some(item=>item.campaign_id===id));
});

test('a failed placement frees a future slot only once the ruling becomes final',async () => {
  const site = await market.publish(owner);
  const item = await reserve(api,buyer,owner,site,35,3);
  const path = settlement+item.id;
  const dispute = await api(path,buyer.token,{action:'open',case_id:null,note:'Cannot deliver'});
  const case_id = dispute.data.id;
  const ruling = await api(settlement+'reviews/'+item.id,admin,
    {case_id,outcome:'failed',amount:0,fault:'publisher',note:'Publisher confirmed withdrawal'});
  assert.equal(ruling.status,200);
  const slot = async () => (await api('platforms/'+site.id+'/availability?month='+day(35).slice(0,7)))
    .data.days.find(row=>row.day===day(35)).status;
  await sweep();
  assert.equal(await slot(),'booked');
  assert.equal((await summary(item.campaignId)).budget_remaining,'59.75');
  await database.run('UPDATE booking_disputes SET appeal_until=$1 WHERE id=$2',[day(-1),case_id]);
  assert.equal((await summary(item.campaignId)).budget_remaining,'100.00');
  assert.equal(await slot(),'available');
  const next = await reserve(api,buyer,owner,site,35,3);
  assert.notEqual(next.id,item.id);
  assert.equal(await slot(),'booked');
  await Promise.all([sweep(),sweep()]);
  assert.equal((await api(path,buyer.token)).data.state,'failed');
  assert.equal((await api('campaigns/bookings?id='+item.id,buyer.token)).data[0].settlement_status,'failed');
  assert.equal((await summary(next.campaignId)).budget_remaining,'59.75');
  assert.equal((await close(item.campaignId)).status,200);
});

test('releasing a failed slot permits a move into it, with the original evidence intact',async () => {
  const site = await market.publish(owner);
  const old = await reserve(api,buyer,owner,site,20,3);
  const live = await reserve(api,buyer,owner,site,40,3);
  const path = settlement+old.id;
  const opened = await api(path,buyer.token,{action:'open',case_id:null,note:'Cannot run'});
  const case_id = opened.data.id;
  const ruling = await api(settlement+'reviews/'+old.id,admin,
    {case_id,outcome:'failed',amount:0,fault:'publisher',note:'Publisher confirmed withdrawal'});
  assert.equal(ruling.status,200);
  const before = (await api(path,owner.token)).data.evidence;
  const move = () => api('campaigns/bookings/'+live.id+'/changes',buyer.token,
    {previous_id:null,kind:'reschedule',start_date:day(21)});
  assert.equal((await move()).status,409);
  await database.run('UPDATE booking_disputes SET appeal_until=$1 WHERE id=$2',[day(-1),case_id]);
  assert.equal((await close(old.campaignId)).status,200);
  const request = await move();
  assert.equal(request.status,201);
  const action = await api('campaigns/bookings/'+live.id+'/decision',owner.token,
    {change_id:request.data.id,decision:'approved'});
  assert.equal(action.status,200);
  const filtered = await api('campaigns/bookings?status=failed',buyer.token);
  assert.deepEqual(filtered.data.map(row=>row.id),[old.id]);
  const agenda = await api('campaigns/calendar?day='+day(21),owner.token);
  assert.deepEqual(agenda.data.map(row=>row.id),[live.id]);
  assert.deepEqual((await api(path,owner.token)).data.evidence,before);
  assert.equal((await summary(old.campaignId)).budget_remaining,'100.00');
  assert.equal((await summary(live.campaignId)).budget_remaining,'59.75');
});

test('closing a campaign and sending another request from a stale screen cannot both commit',async () => {
  const campaign = await cancelled();
  const next = await listing(await market.publish(owner));
  const [closed,sent] = await Promise.all([close(campaign),send(campaign,next)]);
  assert.ok(closed.status===200 && sent.status===404 || closed.status===409 && sent.status===201);
  const saved = await summary(campaign);
  assert.equal(!!saved.settled_at,closed.status===200);
  assert.equal(saved.requested.includes(next.id),sent.status===201);
  assert.equal(saved.budget_remaining,'100.00');
});

test('partial tariff edits cannot leave a listing with no bookable duration',async () => {
  const site = await market.publish(owner,{...weekly,availability:{max_booking_duration_days:13}});
  let revision = site.pricing.pricing_revision;
  const pricing = data => api('platforms/'+site.id+'/pricing',owner.token,{pricing_revision:revision,...data},'PUT');
  // One weekly period fits. A minimum of 8 would require two full weeks.
  const updated = await pricing({minimum_duration_days:7});
  assert.equal(updated.status,200);
  revision = updated.data.pricing_revision;
  assert.equal(revision,2);
  assert.equal((await pricing({minimum_duration_days:8})).status,400);
  assert.equal((await pricing({price_flat_monthly:100})).status,400);
  assert.equal((await pricing({minimum_budget:1000000.01})).status,400);
  const saved = await listing(site);
  assert.equal(saved.period,'weekly');
  assert.equal(saved.rate,50);
  assert.equal((await send(await draft(0,7),saved)).status,201);
});

test('draft edit checks both final values and rolls back an impossible calendar change',async () => {
  const name = unique('Weekly');
  const draft = await api('platforms',owner.token,{...weekly,name,type:'website',url:'https://example.com/'+name,
    currency:'EUR',audience_size:2000,ad_formats:{supports_native:true},availability:{max_booking_duration_days:7}});
  assert.equal(draft.status,201,draft.message);
  const path = 'platforms/'+draft.data.id;
  const impossible = await api(path,owner.token,{name:'Invalid duration',availability:{max_booking_duration_days:6}},'PUT');
  assert.equal(impossible.status,400);
  const change = await api(path,owner.token,{pricing_model:'flat_rate',pricing:{flat_monthly:100},
    availability:{max_booking_duration_days:30}},'PUT');
  assert.equal(change.status,200,change.message);
  assert.equal(change.data.name,name);
  assert.equal(change.data.availability.max_booking_duration_days,30);
  const stale = await api(path,owner.token,{name:'Old tab',pricing_model:'flat_rate',pricing:{flat_weekly:50},
    pricing_revision:draft.data.pricing.pricing_revision},'PUT');
  assert.equal(stale.status,409);
  const listing = (await api(path,owner.token)).data;
  assert.equal(listing.name,name);
  assert.equal(Number(listing.pricing.price_flat_monthly),100);
});

test('one writer wins a tariff race and legacy edits cannot restore the old rate',async () => {
  const site = await market.publish(owner,{pricing_model:'hybrid',pricing:{flat_daily:100,cpm:2}});
  const path = 'platforms/'+site.id+'/pricing';
  const save = data => api(path,owner.token,data,'PUT');
  const first = site.pricing.pricing_revision;
  assert.equal(first,1);
  const writes = await Promise.all([120,130].map(price_flat_daily =>
    save({pricing_revision:first,price_flat_daily,price_cpm:2})));
  assert.deepEqual(writes.map(r=>r.status).sort(),[200,409]);
  const winner = writes.find(r=>r.status===200).data;
  assert.equal(winner.pricing_revision,2);
  assert.equal((await save({price_flat_daily:100,price_cpm:3})).status,409);
  assert.equal((await save({pricing_revision:first,price_flat_daily:100,price_cpm:3})).status,409);
  const saved = await listing(site);
  assert.equal(saved.rate,Number(winner.price_flat_daily));
  assert.equal(saved.metricRate,2);
  const retry = await save({pricing_revision:winner.pricing_revision,price_cpm:3});
  assert.equal(retry.status,200);
  assert.equal(retry.data.price_flat_daily,winner.price_flat_daily);
  assert.equal(Number(retry.data.price_cpm),3);
});
