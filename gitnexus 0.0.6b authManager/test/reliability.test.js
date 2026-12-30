const { before, after, beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day } = require('../testing/marketplace');
const { check, login } = require('../testing/pilotChecks');
const { approvedBooking, setWindow } = require('../testing/publications');
const { addResult } = require('../testing/results');
const { reserve } = require('../testing/reservations');

let api, market, buyer, host, admin;
before(async()=>{
  market=marketplace(await start());
  api=market.api;
});
after(stop);
beforeEach(async()=>{
  buyer=await market.member('Brand');
  host=await market.member('Owner');
  admin=await login(api,'DemoAdmin');
});

const base='campaigns/reputation/';
const claims='campaigns/settlement/';
const facts=user=>api(base+'history',user.token);
const row=async(user,item)=>(await check(api(base+'history?id='+item.id,user.token)))[0];
const site=async item=>(await check(api('platforms/search?ids='+item.siteId)))[0].reputation;
const brand=async(item,user=host)=>(await check(api('campaigns/requests?box=incoming&id='+item.requestId,user.token)))[0].advertiser_reputation;
const finish=(options={},a=buyer,p=host)=>addResult(database,market,a,p,
  {impressions:100,clicks:20,conversions:3},options);
const timestamp=(offset,time='12:00:00')=>day(offset)+'T'+time+'Z';
const dispute=(item,user=buyer)=>check(api(claims+item.id,user.token,
  {action:'open',case_id:null,note:'Check actual delivery'}),201);
const fail=(item,case_id,fault)=>check(api(claims+'reviews/'+item.id,admin,
  {case_id,outcome:'failed',amount:0,fault,note:'Independent finding'}));
const expire=id=>database.run('UPDATE booking_disputes SET appeal_until=$2 WHERE id=$1',[id,day(-1)]);

// Each control uses a separate 100 EUR campaign. Reconcile both sides of
// the settlement and the remaining budget, including the reversed roles.
async function reconcile(...expected) {
  const rows=await database.all(`SELECT s.state,s.accepted_amount::numeric(12,2) AS amount,
      c.currency,c.budget_total,b.accepted_total,b.reserved_total,b.budget_remaining
    FROM campaigns c JOIN campaign_budget_summary b ON b.campaign_id=c.id
    JOIN booking_settlement s ON s.campaign_id=c.id
    WHERE c.user_id IN ($1,$2) ORDER BY s.booking_id`,[buyer.id,host.id]);
  assert.equal(rows.length,expected.length);
  for (const [i,row] of rows.entries()) {
    const state=expected[i];
    const accepted=state==='fulfilled' ? '40.25' : state==='partial' ? '20.00' : '0.00';
    const remaining=state==='fulfilled' ? '59.75' : state==='partial' ? '80.00' : '100.00';
    assert.deepEqual(row,{state,amount:accepted,currency:'EUR',budget_total:'100.00',
      accepted_total:accepted,reserved_total:'0.00',budget_remaining:remaining});
  }
}

for (const [label,role] of [['01','publisher'],['02','advertiser']]) {
  test(label+' · no missed handoff if the first dispute froze the '+role+' before the cutoff',async()=>{
    const publisher=role==='publisher';
    const item=publisher ? await approvedBooking(market,buyer,host)
      : await reserve(api,buyer,host,await market.publish(host));
    const {id}=await dispute(item);
    await fail(item,id,role);
    // Advance the clock of the test placement only. The first dispute was
    // opened on the last allowed day and the ruling has since become final.
    await setWindow(database,item,-6,-5);
    await database.run('UPDATE booking_creatives SET submitted_at=$2 WHERE booking_id=$1',[item.id,timestamp(-9)]);
    const due=publisher ? -6 : -7;
    const opened=date=>database.run('UPDATE booking_disputes SET opened_at=$2 WHERE id=$1',[id,date]);
    await opened(timestamp(due,'23:59:59'));
    await expire(id);
    const summary=async()=> (publisher ? await site(item) : await brand(item)).facts;
    const metric=publisher ? 'proof' : 'material';
    const user=publisher ? host : buyer;
    assert.equal((await summary()).failures,1);
    assert.equal((await summary())[metric+'_total'],0);
    const frozen=await row(user,item);
    assert.equal(frozen.events.find(e=>e.metric===metric).result,'frozen');
    assert.equal(frozen.failure,true);
    await opened(timestamp(due+1,'00:00:00'));
    assert.equal((await summary())[metric+'_total'],1);
    assert.equal((await summary())[metric],0);
    assert.equal((await row(user,item)).events.find(e=>e.metric===metric).result,'missing');
    await reconcile('failed');
  });
}

const rate=(item,user,score,owner_score)=>check(api(base+item.id,user.token,
  {score,owner_score,body:'Public review text'}),201);
const material=(item,offset)=>database.run(
  'UPDATE booking_creatives SET submitted_at=$2 WHERE booking_id=$1',[item.id,timestamp(offset)]);
async function dates(item,first=-8,last=-6) {
  await setWindow(database,item,first,last);
  await material(item,first-1);
  await database.run('UPDATE booking_publications SET submitted_at=$2,reviewed_at=$3 WHERE booking_id=$1',
    [item.id,timestamp(first),timestamp(first+1)]);
  await database.run('UPDATE booking_reports SET submitted_at=$2 WHERE booking_id=$1',[item.id,timestamp(last+1)]);
}
async function independent(t) {
  const reviewer=await market.member('Reviewer');
  await database.run('UPDATE users SET is_moderator=1 WHERE id=$1',[reviewer.id]);
  t.after(()=>database.run('UPDATE users SET is_moderator=0 WHERE id=$1',[reviewer.id]));
  return login(api,reviewer.username);
}

test('03 · UTC day 1, day 365 and day 366. Published reviews keep their own period',async()=>{
  const item=await finish();
  await dates(item);
  const blind=await row(host,item);
  assert.equal(blind.rating,null);
  assert.equal(blind.accepted,'40.25');
  assert.deepEqual(blind.volume,{field:'impressions',target:4500,actual:100});
  assert.equal(blind.final_day,day(0));
  assert.equal(blind.events.find(e=>e.metric==='completed').result,'full');
  assert.equal((await site(item)).facts.completed,1);
  await rate(item,buyer,4,5);
  assert.deepEqual(await row(host,item),blind);
  await rate(item,host,3);
  assert.deepEqual((await row(host,item)).rating,{score:4,owner_score:5,included:true});
  assert.deepEqual((await row(buyer,item)).rating,{score:3,owner_score:null,included:true});
  const response=await facts(buyer);
  assert.equal(response.since,day(-364));
  assert.equal(response.until,day(0));
  assert.equal(response.data[0].events.filter(e=>e.counted).length,3);
  assert.doesNotMatch(JSON.stringify(response),/Private|Public review text|author_id|feedback_id|moderation|evidence|publisher_id/);
  const age=date=>database.run('UPDATE booking_reports SET reviewed_at=$2 WHERE booking_id=$1',[item.id,date]);
  await dates(item,-375,-372);
  await age(timestamp(-364,'00:00:00'));
  assert.equal((await row(host,item)).excluded,null);
  assert.equal((await site(item)).facts.proof_total,1);
  await age(timestamp(-365,'23:59:59'));
  for (const user of [host,buyer]) {
    const past=await row(user,item);
    assert.equal(past.excluded,'outside_period');
    assert.ok(past.events.every(e=>!e.counted));
    assert.equal(past.rating.included,true);
  }
  assert.deepEqual((await site(item)).facts,{});
  assert.deepEqual((await brand(item)).facts,{});
  assert.equal((await site(item)).rating,4);
  assert.equal((await brand(item)).rating,3);
  await reconcile('fulfilled');
});

test('04–05 · interrupted access and a pending change excuse late submissions only at the cutoff',async()=>{
  const a=await finish(), b=await finish();
  for (const item of [a,b]) await dates(item);
  const event=async(user,item,metric)=>(await row(user,item)).events.find(e=>e.metric===metric);
  await database.run('INSERT INTO platform_access_interruptions(platform_id,lost_on,restored_on) VALUES ($1,$2,$3)',
    [a.siteId,day(-9),day(-7)]);
  assert.equal((await event(buyer,a,'material')).result,'on_time');
  assert.equal((await event(host,a,'proof')).result,'on_time');
  await database.run('UPDATE booking_publications SET submitted_at=$2 WHERE booking_id=$1',[a.id,timestamp(-7)]);
  assert.equal((await event(host,a,'proof')).result,'access_lost');
  assert.equal((await site(a)).facts.proof_total,0);
  await material(a,-8);
  assert.equal((await event(host,a,'proof')).result,'late_material');
  assert.equal((await event(buyer,a,'material')).result,'access_lost');
  await database.run(`INSERT INTO booking_changes
    (booking_id,author_id,kind,original_start,original_end,created_at,status,decided_at,decided_by)
    SELECT id,$2,'cancel',start_date,end_date,$3,'withdrawn',$4,$2 FROM campaign_platforms WHERE id=$1`,
  [b.id,buyer.id,timestamp(-9,'23:59:59'),timestamp(-8,'00:00:00')]);
  await material(b,-8);
  assert.equal((await event(buyer,b,'material')).result,'change_pending');
  assert.equal((await brand(a)).facts.material_total,0);
  await database.run('UPDATE booking_changes SET decided_at=created_at WHERE booking_id=$1',[b.id]);
  assert.equal((await event(buyer,b,'material')).result,'late');
  assert.equal((await brand(a)).facts.material_total,1);
  assert.equal((await brand(a)).facts.material,0);
  await reconcile('fulfilled','fulfilled');
});

test('06–08 · role reversal, held and removed reviews, appeal, transfer and isolation from a new owner',async t=>{
  const first=await finish();
  const reversed=await finish({},host,buyer);
  const item=await finish();
  await dates(item);
  assert.equal((await row(buyer,reversed)).role,'publisher');
  const list=await check(api(base+'history?role=advertiser',buyer.token));
  assert.deepEqual(list.map(i=>i.id),[item.id,first.id]);
  const before=await row(host,item);
  const own=(await rate(item,buyer,2,4)).own;
  assert.equal(own.moderation,'held');
  await rate(item,host,5);
  assert.deepEqual(await row(host,item),before);
  const queued=async token=>(await check(api(base+'reviews',token))).find(r=>r.id===own.id);
  const held=await queued(admin);
  assert.deepEqual(held.repeat,{placements:3,reversed:1});
  const act=(path,token,action,revision)=>check(api(base+path+'/'+own.id,token,
    {action,revision,reason:'Independent content check'}));
  const visible=await act('reviews',admin,'approved',held.revision);
  const rated=await row(host,item);
  assert.deepEqual(rated.rating,{score:2,owner_score:4,included:true});
  assert.equal((await site(item)).rating,2);
  const reported=await act('feedback',host.token,'reported',visible.revision);
  assert.deepEqual(await row(host,item),rated);
  const hidden=await act('reviews',admin,'hidden',reported.revision);
  assert.deepEqual(await row(host,item),before);
  assert.equal((await site(item)).rating,null);
  const appeal=await act('feedback',buyer.token,'appeal',hidden.revision);
  assert.equal(await queued(admin),undefined);
  await act('reviews',await independent(t),'approved',appeal.revision);
  assert.deepEqual(await row(host,item),rated);
  const successor=await market.member('Successor');
  await database.run('UPDATE platforms SET user_id=$2 WHERE id=$1',[item.siteId,successor.id]);
  const archive=await row(host,item);
  assert.equal(archive.excluded,'previous_listing');
  assert.equal(archive.rating.included,false);
  assert.equal(archive.rating.score,2);
  assert.ok(archive.events.every(e=>!e.counted));
  assert.equal((await row(buyer,item)).excluded,null);
  const entry={id:item.siteId,metrics:{}};
  await require('../backend/services/campaign/reputation').attachPlatforms([entry]);
  assert.deepEqual(entry.reputation.facts,{});
  assert.equal(entry.reputation.count,0);
  assert.equal(await row(successor,item),undefined);
  assert.deepEqual((await facts(successor)).data,[]);
  assert.deepEqual(await check(api(base+'history?id='+item.id,admin)),[]);
  await check(api(base+'history?user='+host.id,successor.token),400);
  await check(api(base+'history?role=moderator',successor.token),400);
  await check(api(base+'history?id='+item.id),401);
  await database.run('UPDATE platforms SET user_id=$2 WHERE id=$1',[item.siteId,host.id]);
  assert.equal((await row(host,item)).excluded,'previous_listing');
  await reconcile('fulfilled','fulfilled','fulfilled');
});

test('09–10 · cancellation and a failure without assigned responsibility change no denominator',async()=>{
  const a=await approvedBooking(market,buyer,host);
  const b=await approvedBooking(market,buyer,host);
  const path='campaigns/bookings/'+a.id;
  assert.equal((await row(host,a)).excluded,'open');
  const change=await check(api(path+'/changes',buyer.token,{kind:'cancel',previous_id:null,note:'By agreement'}),201);
  await check(api(path+'/decision',host.token,{change_id:change.id,decision:'approved'}));
  const {id}=await dispute(b);
  await fail(b,id,'unknown');
  await expire(id);
  await reconcile('cancelled','failed');
  for (const [item,excluded] of [[a,'cancelled'],[b,'unassigned']]) {
    const current=await row(host,item);
    assert.equal(current.excluded,excluded);
    assert.equal(current.failure,false);
    assert.equal(current.accepted,'0.00');
    assert.deepEqual(current.events,[]);
    assert.deepEqual((await site(item)).facts,{});
    assert.deepEqual((await brand(item)).facts,{});
  }
});

test('11 · a partial appeal supersedes a failure. No confirmed report and no second deadline',async t=>{
  const item=await finish({pending:true});
  const first=await dispute(item);
  assert.equal((await row(host,item)).excluded,'disputed');
  await fail(item,first.id,'publisher');
  const interim=await row(host,item);
  assert.equal(interim.excluded,'appealable');
  assert.equal(interim.accepted,null);
  assert.equal(interim.failure,false);
  const appeal=await check(api(claims+item.id,host.token,{action:'appeal',case_id:first.id,note:'Second opinion'}),201);
  assert.equal((await row(host,item)).excluded,'appeal');
  const token=await independent(t);
  await require('../backend/services/campaign/settlement').sweep();
  await check(api(claims+'reviews/'+item.id,token,{case_id:appeal.id,outcome:'partial',amount:20,
    fault:'advertiser',note:'Partial evidence',delivery_basis:{method:'other',source:'Case records'}}));
  await dates(item);
  await database.run('UPDATE booking_disputes SET opened_at=$2 WHERE id=$1',[first.id,timestamp(-4)]);
  const result=await row(buyer,item);
  assert.equal(result.appealed,true);
  assert.equal(result.excluded,null);
  assert.equal(result.accepted,'20.00');
  assert.equal(result.volume.actual,null);
  assert.equal(result.events.find(e=>e.kind==='report').result,'frozen');
  assert.equal((await brand(item)).facts.decision_total,1);
  assert.equal((await site(item)).facts.completed_total,0);
  assert.equal((await site(item)).facts.failures,0);
  assert.equal((await row(host,item)).events.find(e=>e.metric==='completed').result,'counterparty');
  assert.equal((await facts(host)).data.length,1);
  await reconcile('partial');
});

test('12–15 · CPC, CPA, hybrid and fixed terms. Only confirmed figures after corrections',async()=>{
  const models=[
    ['cpc',{cpc:1},20,'clicks',20],
    ['cpa',{cpa:2},4,'conversions',3],
    ['hybrid',{flat_daily:5,cpc:1},19,'clicks',20],
    ['flat_rate',{flat_daily:5},null,null,null]
  ];
  for (const [index,[pricing_model,pricing,volume,field,actual]] of models.entries()) {
    const owner=index<3 ? host : await market.member('Other');
    const item=await finish({platform:{pricing_model,pricing},volume,pending:index===0},buyer,owner);
    if (index===0) {
      const url='campaigns/bookings/'+item.id+'/report';
      await check(api(url+'/review',buyer.token,{submission_id:item.submission,
        decision:'changes_requested',comment:'Check conversions'}));
      const next=await check(api(url,owner.token,{previous_id:item.submission,publication_id:item.publicationId,
        impressions:150,clicks:20,conversions:4,proposed_amount:20,source:'Independent log',note:'Agreed reduction'}),201);
      await check(api(url+'/review',buyer.token,{submission_id:next.id,decision:'confirmed',
        acceptance:{reviewed:true,amount:20,event_id:null}}));
    }
    await dates(item);
    const current=await row(owner,item);
    assert.deepEqual(current.volume,field ? {field,target:volume,actual} : null);
    assert.equal(current.accepted,index===0 ? '20.00' : '40.25');
    assert.equal(current.events.find(e=>e.metric==='completed').result,index===0 ? 'not_full' : 'full');
    assert.equal((await site(item)).facts.completed,index===0 ? 0 : 1);
    const decisions=(await row(buyer,item)).events.filter(e=>e.metric==='decision' && e.counted);
    assert.equal(decisions.length,index===0 ? 3 : 2);
    assert.equal(decisions.filter(e=>e.result==='on_time').length,1);
  }
  await reconcile('partial','fulfilled','fulfilled','fulfilled');
  assert.deepEqual((await brandFromInbox()).facts,{material:4,material_total:4,decision:4,decision_total:9,failures:0});
  async function brandFromInbox() {
    return (await check(api('campaigns/requests?box=incoming',host.token)))[0].advertiser_reputation;
  }
});
