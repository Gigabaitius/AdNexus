const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day } = require('../testing/marketplace');
const { check, login } = require('../testing/pilotChecks');
const { confirmedPlacement } = require('../testing/reports');
const { requestPlacement } = require('../testing/tasks');
const { reserve } = require('../testing/reservations');

let api, market;
before(async () => {
  market = marketplace(await start());
  api = market.api;
});
after(stop);

const root = 'campaigns/';
const path = (id,source) => root+'drafts/'+id+'/replacements/'+source;
const read = (user,id,source) => check(api(path(id,source),user.token));
const draft = async (user,id) => (await check(api(root+'drafts',user.token))).find(d=>d.id===id);
const send = (user,id,source,choice) => api(path(id,source),user.token,{action:'send',confirmed:true,choice});
const finish = (user,id,source) => api(path(id,source),user.token,{action:'finish',confirmed:true});
const close = (user,id) => api(root+'settlement/campaigns/'+id+'/close',user.token,{});
const request = id => root+'requests/'+id;
const status = (user,id,status) => api(request(id),user.token,{status});
const candidate = (data,site) => data.options.find(option=>option.id===site.id);
const choose = async (item,site) => candidate(await read(item.buyer,item.id,item.source),site);

async function fixture() {
  const buyer = await market.member('Agency');
  const owner = await market.member('First');
  const original = await market.publish(owner);
  const {campaignId:id,id:source} = await requestPlacement(market,buyer,original);
  await check(status(owner,source,'declined'));
  const publisher = await market.member('Next');
  const site = await market.publish(publisher);
  return {buyer,owner,original,id,source,publisher,site};
}

test('decline leads to one explicit fresh request, scoped to the advertiser and the campaign',async()=>{
  const item = await fixture();
  const {buyer,owner,id,source,site,publisher,original} = item;
  const url = path(id,source);
  await check(api(url,owner.token),404);
  await check(finish(publisher,id,source),404);
  const own = await market.publish(buyer);
  const wrongFormat = await market.publish(publisher,{ad_formats:{supports_banner:true}});
  const other = await market.publish(publisher);
  const options = await read(buyer,id,source);
  for (const excluded of [original,own,wrongFormat]) assert.equal(candidate(options,excluded),undefined);
  assert.equal((await draft(buyer,id)).requested.length,1);
  const choice = candidate(options,site);
  assert.equal(choice.format,'native');
  assert.equal(choice.blocked,null);
  await check(api(url,buyer.token,{action:'send',choice}),400);
  await check(api(url,buyer.token,{action:'send',choice,confirmed:'true'}),400);
  await check(api(url,buyer.token,{action:'send',choice,confirmed:true,message:'Old brief'}),400);
  await check(send(buyer,id,source,{...choice,id:original.id}),409);
  await check(send(buyer,id,source,{...choice,format:'banner'}),409);
  const race = await Promise.all([choice,candidate(options,other)].map(option=>send(buyer,id,source,option)));
  assert.deepEqual(race.map(r=>r.status).sort(),[201,409]);
  const next = race.find(r=>r.status===201).data.replacement_id;
  assert.ok(next>source);
  await check(finish(buyer,id,source),409);
  const saved = await draft(buyer,id);
  assert.equal(saved.replacements[0].replacement_id,next);
  assert.equal(saved.requested.length,2);
  assert.equal(saved.reserved_total,'0.00');
  const [incoming] = await check(api(root+'requests?box=incoming&id='+next,publisher.token));
  assert.equal(incoming.message,'');
  for (const key of ['source_id','replacements','budget_remaining','replacement_id']) assert.ok(!(key in incoming));
  assert.ok(!JSON.stringify(incoming).includes(original.url));
  await check(api(url,publisher.token),404);
  await check(api(path(id,next),buyer.token),409);
  await check(status(publisher,next,'declined'));
  const retry = await read(buyer,id,next);
  assert.ok(!retry.options.some(option=>saved.requested.includes(option.id)));
  await check(finish(buyer,id,next));
  await check(close(buyer,id));
  const history = (await draft(buyer,id)).replacements;
  assert.equal(history.length,2);
  assert.equal(history.find(r=>r.source_id===next).decision,'finish');
  await check(send(buyer,id,source,choice),409);
});

test('one free cent buys a 14.99 CPM impression, but not a half-cent rounding tie at 15.00',async()=>{
  const buyer=await market.member('Agency'), owner=await market.member('First');
  const {campaignId:id}=await reserve(api,buyer,owner,await market.publish(owner),5,1,'native',{budget:40.26,volume:1000});
  const first=await market.publish(owner);
  const [declined]=await check(api(root+'requests',buyer.token,{campaignId:id,object_version:1,
    platforms:[{id:first.id,format:'native',currency:'EUR',model:'cpm',rate:10}]}),201);
  await check(status(owner,declined.id,'declined'));
  const publisher=await market.member('Other');
  const fits=await market.publish(publisher,{pricing:{cpm:14.99}});
  const tie=await market.publish(publisher,{pricing:{cpm:15}});
  const hybrid=await market.publish(publisher,{pricing_model:'hybrid',pricing:{flat_daily:0.01,cpm:0.01}});
  const data=await read(buyer,id,declined.id);
  const small=candidate(data,fits), over=candidate(data,tie), mixed=candidate(data,hybrid);
  assert.equal(data.budget_remaining,'0.01');
  assert.deepEqual([small.volume,small.blocked],[1,null]);
  assert.deepEqual([over.volume,over.blocked],[0,'rate']);
  assert.deepEqual([mixed.fixed,mixed.volume,mixed.blocked],[0.01,499,null]);
  await check(send(buyer,id,declined.id,over),409);
  const sent=await check(send(buyer,id,declined.id,small),201);
  await check(status(publisher,sent.replacement_id,'accepted'));
  const route=request(sent.replacement_id);
  const propose=(volume,previous_id=null)=>api(route+'/proposals',buyer.token,
    {previous_id,start_date:day(9),end_date:day(9),volume});
  const book=proposal_id=>api(route+'/book',publisher.token,{proposal_id});
  // Negotiation may anticipate released reserves, but a booking must fit the free cent.
  const large=await check(propose(2),201);
  assert.equal(Number(large.agreed_price),0.03);
  await check(book(large.id),409);
  assert.equal((await draft(buyer,id)).budget_remaining,'0.01');
  const offer=await check(propose(small.volume,large.id),201);
  const placed=await check(book(offer.id),201);
  assert.equal(Number(placed.agreed_price),0.01);
  assert.equal((await draft(buyer,id)).budget_remaining,'0.00');
});

test('a rounded zero is never a free placement and the upper bound fits the accepted volume range',()=>{
  const { maxVolume, placementPrice } = require('../frontend/js/placementPrice.mjs');
  const tiny={model:'cpm',rate:0.01};
  assert.equal(placementPrice(tiny,1,499).total,0n);
  assert.equal(placementPrice(tiny,1,500).total,1n);
  assert.equal(maxVolume(tiny,1,0n),0);
  assert.equal(maxVolume(tiny,1,1n),1499);
  assert.equal(placementPrice(tiny,1,1499).total,1n);
  assert.equal(placementPrice(tiny,1,1500).total,2n);
  assert.equal(maxVolume(tiny,1,100000000n),2147483647);
  const hybrid={model:'hybrid',period:'weekly',rate:10,metric:'cpm',metricRate:14.99};
  assert.equal(maxVolume(hybrid,14,2001n),1);
  assert.equal(placementPrice(hybrid,14,1).total,2001n);
});

test('finish, a new request and final campaign closure cannot contradict each other',async()=>{
  const item=await fixture();
  const {buyer,id,source,site}=item;
  const choice=await choose(item,site);
  const results=await Promise.all([close(buyer,id),send(buyer,id,source,choice)]);
  assert.equal(results.filter(r=>r.status===200 || r.status===201).length,1);
  const current=await draft(buyer,id);
  assert.equal(!!current.settled_at,results[0].status===200);
  assert.equal(current.requested.length,current.settled_at ? 1 : 2);
  const second=await fixture();
  const a=await choose(second,second.site);
  const decide=await Promise.all([finish(second.buyer,second.id,second.source),send(second.buyer,second.id,second.source,a)]);
  assert.equal(decide.filter(r=>r.status===409).length,1);
  assert.equal(decide.filter(r=>[200,201].includes(r.status)).length,1);
});

test('quote is invalidated by changed prices, access, object version, blocked dates or pilot pause',async t=>{
  const item=await fixture();
  const {buyer,id,source,site,publisher}=item;
  const submit=choice=>send(buyer,id,source,choice);
  const url='platforms/'+site.id;
  const before=await choose(item,site);
  await check(api(url+'/pricing',publisher.token,{price_cpm:12},'PUT'));
  await check(submit(before),409);
  const fresh=await choose(item,site);
  await check(api(url+'/availability',publisher.token,{day:fresh.dates.slot.start_date,blocked:true},'PUT'));
  await check(submit(fresh),409);
  const moved=await choose(item,site);
  assert.notDeepEqual(fresh.dates.slot,moved.dates.slot);
  await check(api(url+'/status',publisher.token,{action:'pause'}));
  await check(submit(moved),409);
  await check(api(url+'/status',publisher.token,{action:'resume'}));
  t.after(()=>delete process.env.PILOT_PLACEMENTS_PAUSED);
  process.env.PILOT_PLACEMENTS_PAUSED='true';
  await check(submit(moved),403);
  delete process.env.PILOT_PLACEMENTS_PAUSED;
  const {details,approval}=require('../testing/adObjects');
  await check(api(root+'objects/'+id,buyer.token,{...details,previous_version:1}),201);
  await check(submit(moved),409);
  await check(api(root+'objects/'+id+'/review',await login(api,'DemoAdmin'),{...approval,version:2}));
  await check(submit(moved),409);
  const current=await choose(item,site);
  assert.equal(current.object_version,2);
  assert.equal((await draft(buyer,id)).requested.length,1);
  await check(submit(current),201);
});

async function cancel(buyer,owner,booking) {
  const url=root+'bookings/'+booking.id;
  const change=await check(api(url+'/changes',buyer.token,{kind:'cancel',previous_id:null,note:'Cancel this placement'}),201);
  await check(api(path(booking.campaignId,booking.requestId),buyer.token),409);
  await check(api(url+'/decision',owner.token,{change_id:change.id,decision:'approved'}));
}

async function offer(buyer,owner,requestId,amount,extra={}) {
  await check(status(owner,requestId,'accepted'));
  const proposal = await check(api(request(requestId)+'/proposals',buyer.token,
    {previous_id:null,platform_version:1,start_date:day(9),end_date:day(9),volume:1000,agreed_price:amount,...extra}),201);
  return () => api(request(requestId)+'/book',owner.token,{proposal_id:proposal.id});
}

test('01–04 · settled, disputed, cancelled and a single booking on the last free cent through an appeal',async t=>{
  const buyer=await market.member('Agency'), owner=await market.member('First');
  const first=await confirmedPlacement(database,market,buyer,owner,{budget:121,volume:1000});
  const id=first.campaignId;
  const report=root+'bookings/'+first.id+'/report';
  const submitted=await check(api(report,owner.token,{publication_id:first.publicationId,previous_id:null,
    impressions:1000,clicks:20,conversions:1}),201);
  await check(api(report+'/review',buyer.token,{submission_id:submitted.id,decision:'confirmed'}));
  const dispute=await confirmedPlacement(database,market,buyer,owner,{campaignId:id,volume:1000});
  const cancelled=await reserve(api,buyer,owner,await market.publish(owner),5,1,'native',{campaignId:id});
  const claimPath=root+'settlement/'+dispute.id;
  const claim=await check(api(claimPath,buyer.token,{action:'open',case_id:null,note:'No proof yet'}),201);
  const balances=async()=>{
    const d=await draft(buyer,id);
    return [d.accepted_total,d.reserved_total,d.budget_remaining];
  };
  assert.deepEqual(await balances(),['40.25','80.50','0.25']);
  await cancel(buyer,owner,cancelled);
  const source=cancelled.requestId;
  assert.deepEqual(await balances(),['40.25','40.25','40.50']);
  await check(api(path(id,first.requestId),buyer.token),409);
  await check(api(path(id,dispute.requestId),buyer.token),409);
  const reviewerPath=root+'settlement/reviews/'+dispute.id;
  await check(api(reviewerPath,await login(api,'DemoAdmin'),{case_id:claim.id,outcome:'failed',
    amount:0,fault:'publisher',note:'No proof'}));
  await check(api(path(id,dispute.requestId),buyer.token),409);
  const appeal=await check(api(claimPath,owner.token,{action:'appeal',case_id:claim.id,note:'Partial period'}),201);
  assert.deepEqual(await balances(),['40.25','40.25','40.50']);
  const publisher=await market.member('Other');
  const sites=[];
  for(const minimum_budget of [40.50,40.50,40.51]) {
    const site=await market.publish(publisher);
    await check(api('platforms/'+site.id+'/pricing',publisher.token,{minimum_budget,currency:'EUR'},'PUT'));
    sites.push(site);
  }
  const options=await read(buyer,id,source);
  const [a,b,over]=sites.map(site=>candidate(options,site));
  assert.equal(over.blocked,'minimum');
  assert.equal(a.volume,4050);
  await check(send(buyer,id,source,over),409);
  const race=await Promise.all([a,b].map(choice=>send(buyer,id,source,choice)));
  assert.deepEqual(race.map(r=>r.status).sort(),[201,409]);
  const winner=race.find(r=>r.status===201).data.replacement_id;
  const other=race[0].status===201 ? b : a;
  const [competing]=await check(api(root+'requests',buyer.token,{campaignId:id,object_version:1,
    platforms:[{id:other.id,platform_version:1,format:'native',...other.pricing}]}),201);
  const proposals=await Promise.all([winner,competing.id].map(r=>offer(buyer,publisher,r,40.50)));
  const bookings=await Promise.all(proposals.map(confirm=>confirm()));
  assert.deepEqual(bookings.map(r=>r.status).sort(),[201,409]);
  const replacement=bookings.find(r=>r.status===201).data.id;
  assert.deepEqual(await balances(),['40.25','80.75','0.00']);
  await check(close(buyer,id),409);
  const reviewer=await market.member('Reviewer');
  await database.run('UPDATE users SET is_moderator=1 WHERE id=$1',[reviewer.id]);
  t.after(()=>database.run('UPDATE users SET is_moderator=0 WHERE id=$1',[reviewer.id]));
  await require('../backend/services/campaign/settlement').sweep();
  await check(api(reviewerPath,await login(api,reviewer.username),{case_id:appeal.id,outcome:'partial',
    amount:12.35,fault:'publisher',note:'One verified interval',delivery_basis:{method:'other',source:'Checked statement'}}));
  assert.deepEqual(await balances(),['52.60','40.50','27.90']);
  assert.equal((await draft(buyer,id)).replacements.length,1);
  assert.equal((await draft(buyer,id)).results.impressions,1000);
  for (const table of ['booking_creatives','booking_publications','booking_reports','placement_feedback','booking_disputes']) {
    assert.deepEqual(await database.all('SELECT booking_id FROM '+table+' WHERE booking_id=$1',[replacement]),[]);
  }
});

test('05–06 · only a final failure permits a new order. Reopening the exact same site is excluded',async()=>{
  const buyer=await market.member('Buyer'), owner=await market.member('Editor');
  const site=await market.publish(owner);
  const original=await reserve(api,buyer,owner,site);
  const {campaignId:id,requestId:source}=original;
  const dispute=await check(api(root+'settlement/'+original.id,buyer.token,
    {action:'open',case_id:null,note:'Missing placement'}),201);
  await check(api(root+'settlement/reviews/'+original.id,await login(api,'DemoAdmin'),
    {case_id:dispute.id,outcome:'failed',amount:0,fault:'unknown',note:'Not placed'}));
  await check(api(path(id,source),buyer.token),409);
  await database.run('UPDATE booking_disputes SET appeal_until=$1 WHERE id=$2',[day(-1),dispute.id]);
  const publisher=await market.member('Second');
  const alternative=await market.publish(publisher);
  // A deleted address reappears under a new ID after transfer.
  await database.run('UPDATE platforms SET deleted_at=now() WHERE id=$1',[site.id]);
  const alias=await market.publish(publisher,{url:site.url});
  const options=await read(buyer,id,source);
  assert.equal(candidate(options,alias),undefined);
  const [aliasCard]=await check(api('platforms/search?ids='+alias.id));
  const item={id:alias.id,platform_version:aliasCard.platform_version,format:'native'};
  await check(api(root+'requests',buyer.token,{campaignId:id,object_version:1,
    platforms:[{...item,...aliasCard.pricing}]}),409);
  await check(api(root+'drafts/'+id+'/selection',buyer.token,{revision:0,add:[item]}),409);
  assert.equal((await draft(buyer,id)).replacements[0].outcome,'failed');
  const sent=await check(send(buyer,id,source,candidate(options,alternative)),201);
  const confirm=await offer(buyer,publisher,sent.replacement_id,10);
  const booking=await check(confirm(),201);
  assert.notEqual(booking.id,original.id);
  assert.equal((await draft(buyer,id)).budget_remaining,'90.00');
  const [card]=await check(api(root+'bookings?id='+booking.id,publisher.token));
  assert.equal(card.creative_status,'empty');
  assert.equal(card.feedback_enabled,false);
  assert.ok(!JSON.stringify(card).includes(site.url));
});

test('07–10 · weekly and hybrid rates, no remaining days and all owners declining',async()=>{
  const buyer=await market.member('Agency');
  const items=[];
  for (let i=0;i<4;i++) {
    const owner=await market.member('First');
    const booking=await reserve(api,buyer,owner,await market.publish(owner),5,1);
    await cancel(buyer,owner,booking);
    items.push(booking);
  }
  const [a,b,c,d]=items;
  const publisher=await market.member('New');
  const weekly=await market.publish(publisher,{pricing_model:'flat_rate',pricing:{flat_weekly:50}});
  const hybrid=await market.publish(publisher,{pricing_model:'hybrid',pricing:{flat_daily:40,cpc:0.50}});
  const options=async i=>read(buyer,i.campaignId,i.requestId);
  await database.run('UPDATE campaigns SET end_date=$2 WHERE id=$1',[a.campaignId,day(6)]);
  const short=candidate(await options(a),weekly);
  assert.equal(short.blocked,'dates');
  await check(send(buyer,a.campaignId,a.requestId,short),409);
  await database.run('UPDATE campaigns SET end_date=$2 WHERE id=$1',[a.campaignId,day(7)]);
  const exact=candidate(await options(a),weekly);
  assert.equal(exact.fixed,50);
  assert.equal(exact.dates.slot.end_date,day(7));
  const sent=await check(send(buyer,a.campaignId,a.requestId,exact),201);
  await check(status(publisher,sent.replacement_id,'declined'));
  await check(finish(buyer,a.campaignId,sent.replacement_id));
  await check(close(buyer,a.campaignId));
  const mixed=candidate(await options(b),hybrid);
  assert.equal(mixed.fixed,40);
  assert.equal(mixed.volume,120);
  await check(send(buyer,c.campaignId,c.requestId,mixed),409);
  await check(finish(buyer,b.campaignId,b.requestId));
  await check(send(buyer,b.campaignId,b.requestId,mixed),409);
  await database.run('UPDATE campaigns SET start_date=$2,end_date=$3 WHERE id=$1',[c.campaignId,day(-2),day(0)]);
  assert.equal((await options(c)).blocked,'dates');
  await check(finish(buyer,c.campaignId,c.requestId));
  await check(close(buyer,c.campaignId));
  await check(finish(buyer,d.campaignId,d.requestId));
  await check(close(buyer,d.campaignId));
});

test('if saving the link fails, the request, selection and notification roll back together',async t=>{
  const item=await fixture();
  const {buyer,id,source,site,publisher}=item;
  const initial=await choose(item,site);
  await check(api(root+'drafts/'+id+'/selection',buyer.token,{revision:0,add:[
    {id:site.id,platform_version:initial.platform_version,format:initial.format}
  ]}));
  await check(send(buyer,id,source,initial),409);
  const choice=await choose(item,site);
  const notifications=()=>database.all("SELECT id FROM notifications WHERE user_id=$1 AND type='placement_requested'",[publisher.id]);
  const get=database.get.bind(database);
  const log=t.mock.method(require('../backend/utils/logger'),'error',()=>{});
  const fault=t.mock.method(database,'get',async(sql,...args)=>{
    if (sql.includes('INSERT INTO campaign_replacements')) throw new Error('Simulated decision write failure');
    return get(sql,...args);
  });
  await check(send(buyer,id,source,choice),500);
  fault.mock.restore();
  assert.ok(log.mock.calls.some(call=>call.arguments[1]?.body?.choice==='[REDACTED]'));
  log.mock.restore();
  assert.deepEqual(await notifications(),[]);
  const before=await draft(buyer,id);
  assert.equal(before.requested.length,1);
  assert.equal(before.replacements[0].decision,null);
  assert.equal(before.selection.items[0].id,site.id);
  await check(send(buyer,id,source,choice),201);
  assert.equal((await notifications()).length,1);
  assert.deepEqual((await draft(buyer,id)).selection.items,[]);
});
