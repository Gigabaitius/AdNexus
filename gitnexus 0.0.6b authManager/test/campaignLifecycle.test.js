const { before, after, beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, unique } = require('../testing/marketplace');
const { check, login } = require('../testing/pilotChecks');
const { details, approval, approveObject } = require('../testing/adObjects');
const { reserve, prepareReservation } = require('../testing/reservations');
const { confirmedPlacement, priceApproval } = require('../testing/reports');
const { requestPlacement } = require('../testing/tasks');
const whileBlocked = require('../testing/whileBlocked');

let market, api, admin, buyer, owner, site;
const drafts = 'campaigns/drafts';
const orders = 'campaigns/requests/';
const disputes = 'campaigns/settlement/';
const plan = () => ({title:unique('Plan'),budget_total:100,currency:'EUR',objective:'traffic',
  start_date:day(1),end_date:day(30)});
before(async()=>{
  market=marketplace(await start());
  api=market.api;
  admin=await login(api,'DemoAdmin');
});
after(stop);
beforeEach(async()=>{
  buyer=await market.member('Buyer');
  owner=await market.member('Host');
  site=await market.publish(owner);
});

const create = () => check(api(drafts,buyer.token,plan()),201);
const state = async (id,archived=false) =>
  (await check(api(drafts+(archived?'?archived=true':''),buyer.token))).find(item=>item.id===id);
const change = (id,action,draft_version=1,token=buyer.token) =>
  api(drafts+'/'+id+'/lifecycle',token,{action,draft_version});
const close = (id,body={}) => api(disputes+'campaigns/'+id+'/close',buyer.token,body);
const send = (campaignId,platform=site,object_version=1,draft_version=1) =>
  api('campaigns/requests',buyer.token,{campaignId,object_version,draft_version,platforms:[
    {id:platform.id,platform_version:1,model:'cpm',currency:'EUR',rate:10,format:'native'}]});
const incoming = async (id,who=owner) => (await check(api(orders+'?box=incoming&id='+id,who.token)))[0];
const placement = () => requestPlacement(market,buyer,site);
const balance = item => [item.accepted_total,item.reserved_total,item.budget_remaining];
const record = id => database.get(`SELECT status,launched_at,completed_at,settled_at,archived_at,planning_only,
  visibility,budget_spent FROM campaigns WHERE id=$1`,[id]);

test('cancel an unsent draft, archive and restore it without reviving orders or financial operations',async()=>{
  const {id}=await create();
  await check(change(id,'cancel',1,owner.token),404);
  await check(change(id,'pause'),409);
  await check(change(id,'archive'),409);
  await check(change(id,'close'),400);
  await check(change(id,'cancel','1'),400);
  await check(close(id),409);
  const updated=await check(api(drafts+'/'+id,buyer.token,{...plan(),draft_version:1},'PUT'));
  assert.equal(updated.draft_version,2);
  await check(change(id,'cancel'),409);
  const result=await check(change(id,'cancel',2));
  assert.equal(result.status,'cancelled');
  assert.ok(result.settled_at);
  assert.equal((await state(id)).can_close,false);
  assert.equal((await record(id)).launched_at,null);
  assert.deepEqual(await database.all('SELECT id FROM placement_requests WHERE campaign_id=$1',[id]),[]);
  await check(send(id),404);
  await check(api('campaigns/objects/'+id,buyer.token,details),409);
  await check(change(id,'archive',3));
  assert.equal(await state(id),undefined);
  assert.ok((await state(id,true)).archived_at);
  assert.deepEqual(await check(api(drafts+'?archived=true',owner.token)),[]);
  await check(change(id,'restore',3),409);
  await check(change(id,'restore',4));
  assert.equal((await state(id)).status,'cancelled');
  await check(change(id,'resume',5),409);
  await check(close(id),409);
});

test('first send and cancellation serialize. Neither a half-sent batch nor a cancelled order is possible',async()=>{
  const {id}=await create();
  await approveObject(api,buyer.token,id);
  const [submitted,cancelled]=await Promise.all([send(id),change(id,'cancel')]);
  const saved=await state(id);
  assert.ok((submitted.status===201 && cancelled.status===409) ||
    (submitted.status===404 && cancelled.status===200));
  assert.equal(saved.status,submitted.status===201?'active':'cancelled');
  assert.equal(saved.requested.length,submitted.status===201?1:0);
  assert.equal(saved.blockers.length,saved.requested.length);
});

test('the legacy funded campaign API and batch endpoint cannot change active or paused placements',async()=>{
  const {campaignId:id}=await placement();
  const first=await record(id);
  assert.equal(first.status,'active');
  assert.ok(first.launched_at);
  const legacy=action=>api('campaigns/'+id+'/status',buyer.token,{action});
  for (const action of ['launch','pause','complete','submit']) await check(legacy(action),400);
  const response=await api('campaigns/batch',buyer.token,{operation:'pause',campaignIds:[id]});
  assert.equal(response.status,200);
  const batch=response.results;
  assert.deepEqual(batch.success,[]);
  assert.equal(batch.failed.length,1);
  assert.equal((await record(id)).status,'active');
  await check(change(id,'pause'));
  for (const action of ['resume','complete']) await check(legacy(action),400);
  await check(change(id,'resume',2));
  assert.deepEqual(await record(id),first);
  const funds=await database.get('SELECT balance_on_hold FROM user_finances WHERE user_id=$1',[buyer.id]);
  assert.equal(Number(funds.balance_on_hold),0);
});

test('pause blocks orders, acceptance, proposals and booking, but preserves earlier offers, refusal and withdrawal',async()=>{
  const prepared=await prepareReservation(api,buyer,owner,site);
  const {campaignId:id,requestId}=prepared;
  const second=await market.publish(owner);
  const third=await market.publish(owner);
  const [pending]=await check(send(id,second),201);
  const [waiting]=await check(send(id,third),201);
  const fourth=await market.publish(await market.member('AnotherHost'));
  const previous=await incoming(requestId);
  await check(change(id,'pause'));
  const paused=await state(id);
  assert.equal(paused.status,'paused');
  assert.ok(paused.blockers.every(item=>item.reason==='resume_or_end'));
  assert.ok(!(await check(api(drafts+'/selections',buyer.token))).some(c=>c.id===id));
  await check(send(id,fourth,1,paused.draft_version),409);
  const held=await incoming(pending.id);
  assert.equal(held.status,'unavailable');
  assert.match(held.unavailable_reason,/paused/);
  assert.equal(held.can_decline,true);
  await check(api(orders+pending.id,owner.token,{status:'accepted'}),409);
  await check(api(orders+requestId+'/proposals',buyer.token,{previous_id:previous.proposal.id,
    platform_version:1,start_date:day(9),end_date:day(10),volume:1500}),409);
  await check(prepared.confirm(),409);
  await check(api(orders+pending.id,owner.token,{status:'declined'}));
  await check(api(orders+waiting.id+'/withdraw',buyer.token,{}));
  await check(change(id,'resume',1),409);
  await check(change(id,'resume',2));
  await check(change(id,'pause'),409);
  await check(send(id,fourth,1,1),409);
  assert.deepEqual((await incoming(requestId)).proposal,previous.proposal);
  await check(prepared.confirm(),201);
  assert.equal((await state(id)).reserved_total,'40.25');
  await check(send(id,fourth,1,3),201);
});

test('a booking waiting for the campaign lock rechecks pause before reserving any money',async()=>{
  const item=await prepareReservation(api,buyer,owner,site);
  const id=item.campaignId;
  const result=await whileBlocked(database,
    client=>client.query('SELECT id FROM campaigns WHERE id=$1 FOR UPDATE',[id]),
    item.confirm,client=>client.query("UPDATE campaigns SET status='paused',draft_version=draft_version+1 WHERE id=$1",[id]));
  assert.equal(result.status,409);
  assert.equal((await state(id)).reserved_total,'0.00');
  const pending=await incoming(item.requestId);
  await check(api(orders+item.requestId+'/close',owner.token,{proposal_id:pending.proposal.id,reason:'Not proceeding'}));
  assert.equal((await state(id)).can_close,true);
  await check(close(id,{draft_version:1}),409);
  await check(close(id,{draft_version:2}));
  assert.equal((await state(id)).status,'completed');
});

test('100 EUR, three publishers and two versions. Release the reserve only after mutual cancellation, then close before feedback',async()=>{
  const first=await confirmedPlacement(database,market,buyer,owner,{site,budget:100});
  const id=first.campaignId;
  const report='campaigns/bookings/'+first.id+'/report';
  const submitted=await check(api(report,owner.token,{previous_id:null,publication_id:first.publicationId,
    impressions:1700,clicks:20,conversions:1,source:'Partner statistics',proposed_amount:15.75,note:'Partial placement'}),201);
  await check(api(report+'/review',buyer.token,{submission_id:submitted.id,decision:'confirmed',...priceApproval(15.75)}));
  const other=await market.member('Second');
  const second=await reserve(api,buyer,other,await market.publish(other),7,1,'native',{campaignId:id});
  const last=await market.member('Third');
  const thirdSite=await market.publish(last);
  const object='campaigns/objects/'+id;
  await check(api(object,buyer.token,{...details,previous_version:1,name:'Second offer',destination:'https://example.com/v2'}),201);
  await check(send(id,thirdSite),409);
  await check(send(id,thirdSite,2),409);
  await check(api(object+'/review',admin,{...approval,version:2}));
  const [third]=await check(send(id,thirdSite,2),201);
  const active=await state(id);
  assert.deepEqual(balance(active),['15.75','40.25','44.00']);
  assert.deepEqual(active.blockers.map(b=>b.reason).sort(),['prepare_material','request']);
  for (const [request,user,version] of [[first.requestId,owner,1],[second.requestId,other,1],[third.id,last,2]]) {
    const order=await incoming(request,user);
    assert.equal(order.ad_object.version,version);
    assert.equal(order.ad_object.destination,version===1 ? details.destination : 'https://example.com/v2');
  }
  await check(api(drafts+'/'+id,buyer.token,{...plan(),draft_version:1},'PUT'),409);
  await check(change(id,'pause'));
  await check(close(id),409);
  const path='campaigns/bookings/'+second.id;
  const cancel=await check(api(path+'/changes',buyer.token,{kind:'cancel',previous_id:null,note:'Mutual cancellation'}),201);
  assert.deepEqual(balance(await state(id)),balance(active));
  assert.ok((await state(id)).blockers.some(b=>b.reason==='publisher_change'));
  await check(api(path+'/decision',other.token,{change_id:cancel.id,decision:'approved'}));
  await check(close(id),409);
  await check(api(orders+third.id,last.token,{status:'declined'}));
  const ready=await state(id);
  assert.equal(ready.can_close,true);
  assert.deepEqual(ready.blockers,[]);
  assert.deepEqual(balance(ready),['15.75','0.00','84.25']);
  const pair=await Promise.all([close(id),close(id)]);
  assert.deepEqual(pair.map(r=>r.status).sort(),[200,409]);
  const final=await state(id);
  assert.equal(final.status,'completed');
  assert.ok(final.settled_at);
  assert.ok((await record(id)).completed_at);
  assert.deepEqual(balance(final),balance(ready));
  await check(change(id,'archive',final.draft_version));
  await check(api('campaigns/reputation/'+first.id,buyer.token,
    {score:4,owner_score:5,body:'Delivered with an agreed adjustment'}),201);
  assert.equal((await state(id,true)).results.impressions,1700);
});

test('finishing ends new orders, preserves reports, and cannot reopen or close while the appeal window is live',async()=>{
  const first=await confirmedPlacement(database,market,buyer,owner,{site});
  const id=first.campaignId;
  const [second]=await check(send(id,await market.publish(owner)),201);
  await check(change(id,'finish'));
  assert.equal((await record(id)).status,'closing');
  await check(change(id,'resume',2),409);
  await check(change(id,'pause',2),409);
  await check(change(id,'cancel',2),409);
  await check(send(id,site,1,2),409);
  await check(api(orders+second.id,owner.token,{status:'accepted'}),409);
  await check(api(orders+second.id+'/withdraw',buyer.token,{}));
  const report='campaigns/bookings/'+first.id+'/report';
  await check(api(report,owner.token,{previous_id:null,publication_id:first.publicationId,
    impressions:4500,clicks:50,conversions:3,source:'Publisher statistics'}),201);
  assert.equal((await state(id)).blockers[0].reason,'review_report');
  const dispute=await check(api(disputes+first.id,buyer.token,{action:'open',case_id:null,note:'Check actual delivery'}),201);
  assert.equal((await state(id)).blockers[0].reason,'disputed');
  await check(api(disputes+'reviews/'+first.id,admin,{case_id:dispute.id,
    outcome:'fulfilled',amount:40.25,fault:'none',note:'Full price accepted'}));
  const provisional=await state(id);
  assert.equal(provisional.blockers[0].reason,'appealable');
  assert.equal(provisional.reserved_total,'40.25');
  await check(close(id),409);
  await check(api(disputes+first.id,owner.token,{action:'appeal',case_id:dispute.id,note:'Check the ruling'}),201);
  assert.equal((await state(id)).blockers[0].reason,'assign_reviewer');
  await check(close(id),409);
});

test('a late booking stops suggesting actions that are no longer available',async()=>{
  const item=await reserve(api,buyer,owner,site);
  const reason=async()=> (await state(item.campaignId)).blockers[0].reason;
  assert.equal(await reason(),'prepare_material');
  for (const [offset,expected] of [[0,'missed_material'],[-1,'missing_proof'],[-60,'automatic_review']]) {
    await database.run('UPDATE campaign_platforms SET start_date=$2,end_date=$2 WHERE id=$1',[item.id,day(offset)]);
    assert.equal(await reason(),expected);
    await check(close(item.campaignId),409);
  }
  assert.deepEqual(balance(await state(item.campaignId)),['0.00','40.25','59.75']);
});

test('the last date ends recruitment even before the worker runs. An outstanding report is still actionable',async()=>{
  const item=await confirmedPlacement(database,market,buyer,owner,{site});
  const id=item.campaignId;
  await check(change(id,'pause'));
  await database.run('UPDATE campaigns SET end_date=$2 WHERE id=$1',[id,day(-1)]);
  const expired=await state(id);
  assert.equal(expired.status,'closing');
  assert.equal(expired.expired,true);
  assert.equal(expired.blockers[0].reason,'submit_report');
  await check(change(id,'resume',2),409);
  await check(send(id,await market.publish(owner),1,2),409);
  await check(close(id),409);
  await require('../backend/services/campaign/deadlines').run();
  assert.equal((await record(id)).status,'closing');
  const path='campaigns/bookings/'+item.id+'/report';
  const sent=await check(api(path,owner.token,{previous_id:null,publication_id:item.publicationId,
    impressions:4500,clicks:30,conversions:3,source:'Approved segment'}),201);
  await check(api(path+'/review',buyer.token,{submission_id:sent.id,decision:'confirmed',...priceApproval()}));
  await check(close(id));
  assert.deepEqual(balance(await state(id)),['40.25','0.00','59.75']);
  assert.equal((await state(id)).status,'completed');
});

test('withdrawn requests are sufficient for closing. New offers cannot circumvent pause via a replacement',async()=>{
  const request=await placement();
  const id=request.campaignId;
  await check(api(orders+request.id+'/withdraw',buyer.token,{}));
  assert.equal((await state(id)).can_close,true);
  await check(close(id));
  assert.equal((await state(id)).status,'completed');
  const next=await placement();
  await check(api(orders+next.id,owner.token,{status:'declined'}));
  const url=drafts+'/'+next.campaignId+'/replacements/'+next.id;
  await market.publish(await market.member('Alternative'));
  const [choice]=(await check(api(url,buyer.token))).options;
  assert.ok(choice);
  await check(change(next.campaignId,'pause'));
  assert.equal((await check(api(url,buyer.token))).blocked,'stopped');
  await check(api(url,buyer.token,{action:'send',confirmed:true,choice}),409);
  assert.equal((await state(next.campaignId)).requested.length,1);
});
