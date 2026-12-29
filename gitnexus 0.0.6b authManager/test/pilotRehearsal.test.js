const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, unique, password } = require('../testing/marketplace');
const { prepareReservation } = require('../testing/reservations');
const { rejectInvalidActions, reconcile } = require('../testing/pilotChecks');
const { details, approval } = require('../testing/adObjects');
const { sweep } = require('../backend/services/campaign/settlement');

let market, api, admin, outsider;
const settlement = 'campaigns/settlement/';
const price = 4025; // cents, as negotiated by reserve()
const money = cents => (cents/100).toFixed(2);
const counts = {impressions:1200,clicks:36,conversions:4};
const ad = {action:'submit',revision:0,headline:'Guide',body:'City walks',cta:'Visit',landing_url:'https://example.com/guide'};

async function check(request, status=200) {
  const result = await request;
  assert.equal(result.status,status,result.message || result.error);
  return result.data;
}

async function once(request, success) {
  const results = await Promise.all([request(),request()]);
  assert.deepEqual(results.map(r=>r.status).sort(),[success,409]);
  return results.find(r=>r.status===success).data;
}

async function login(username) {
  const session = await api('users/login',null,{usernameOrEmail:username,password});
  assert.equal(session.status,200);
  return session.accessToken;
}

before(async () => {
  market = marketplace(await start());
  api = market.api;
  admin = await login('DemoAdmin');
  outsider = await market.member('Other');
});
after(stop);

// All business decisions go through HTTP. Only advance fixture dates in the
// disposable database so a single run can cover several UTC deadlines.
async function windowFor(item, start, end=start) {
  await database.run('UPDATE campaign_platforms SET start_date=$2,end_date=$3 WHERE id=$1',
    [item.id,day(start),day(end)]);
}

function booking(offer,id) {
  const path = 'campaigns/bookings/'+id;
  return {...offer,id,path,proof:path+'/publication',report:path+'/report',dispute:settlement+id,
    events:'campaigns/execution/'+id,feedback:'campaigns/reputation/'+id};
}

async function campaign(compete) {
  const buyer = await market.member('Brand');
  buyer.token = await login(buyer.username);
  const offers = [];
  const budget = price*(compete?2:3);
  const listings = [
    {type:'telegram_channel',url:'https://t.me/'+unique('News')},
    {pricing_model:'flat_rate',pricing:{flat_daily:12}},
    {pricing_model:'hybrid',pricing:{flat_daily:5,cpm:10}}
  ];
  for (const listing of listings) {
    const owner = compete || !offers.length ? await market.member('Publisher') : offers[0].owner;
    if (compete || !offers.length) owner.token = await login(owner.username);
    const site = await market.publish(owner,listing);
    const offer = await prepareReservation(api,buyer,owner,site,10,1,'native',{
      campaignId:offers[0]?.campaignId,budget:budget/100,volume:1000,allowReference:offers.length===1
    });
    offers.push({...offer,buyer,owner,site});
  }
  const id = offers[0].campaignId;
  const close = () => api(settlement+'campaigns/'+id+'/close',buyer.token,{});
  const summary = async () => (await check(api('campaigns/drafts',buyer.token))).find(d=>d.id===id);
  const items = [];
  if (compete) {
    const results = await Promise.all(offers.map(o=>o.confirm()));
    assert.deepEqual(results.map(r=>r.status).sort(),[201,201,409]);
    results.forEach((result,i)=>{
      if (result.status===201) items.push(booking(offers[i],result.data.id));
    });
    items.sort((a,b)=>a.id-b.id);
    const blocked = offers[results.findIndex(r=>r.status===409)];
    assert.equal((await summary()).budget_remaining,'0.00');
    const first = items[0];
    const request = await check(change(first,buyer,'cancel'),201);
    await check(blocked.confirm(),409);
    await once(()=>decide(first,first.owner,request.id),200);
    assert.equal((await summary()).budget_remaining,money(price));
    const retry = await once(blocked.confirm,201);
    items.push(booking(blocked,retry.id));
    await check(api(items[1].dispute,blocked.owner.token),404);
    await check(api(items[2].proof,first.owner.token),404);
  } else {
    for (const offer of offers) items.push(booking(offer,(await check(offer.confirm(),201)).id));
  }
  await database.run('UPDATE campaigns SET start_date=$2 WHERE id=$1',[id,day(-30)]);
  const initial = await summary();
  assert.equal(initial.budget_remaining,'0.00');
  assert.equal(initial.placements.length,3);
  assert.equal(initial.can_close,false);
  await check(close(),409);
  return {id,buyer,budget,items,summary,close};
}

async function creative(item, revise=false) {
  const path = item.path+'/creative';
  const save = revision => api(path,item.buyer.token,{...ad,revision},'PUT');
  const review = (revision,decision) => api(path+'/review',item.owner.token,
    {revision,decision,comment:'Check headline'});
  await check(save(0));
  if (revise) {
    await check(review(1,'changes_requested'));
    await check(save(2));
    await check(review(1,'approved'),409);
  }
  await check(review(revise?3:1,'approved'));
  item.version = revise ? 2 : 1;
}

function publish(item, fields={}) {
  return api(item.proof,item.owner.token,{creative_version:item.version,previous_id:null,
    publication_url:item.site.url+'/101',...fields});
}

function review(item, path, submission_id, fields={}) {
  return api(path+'/review',item.buyer.token,{submission_id,decision:'confirmed',...fields});
}

async function live(item, options={}) {
  await creative(item,options.revise);
  await windowFor(item,options.start ?? 0,0);
  if (options.beforeProof) await options.beforeProof(item);
  const fields = options.private ? {publication_url:undefined,evidence_reference:'Subscriber archive 77'} : {};
  const proof = await check(publish(item,fields),201);
  await check(review(item,item.proof,proof.id));
  item.publication = proof.id;
}

async function submit(item, fields={}) {
  await windowFor(item,-1);
  const body = {...counts,previous_id:null,publication_id:item.publication,...fields};
  const report = await check(api(item.report,item.owner.token,body),201);
  item.submission = report.id;
  item.metrics = body;
}

const accept = (item,fields={}) => review(item,item.report,item.submission,fields);
const assent = (amount,event_id=null) => ({acceptance:{reviewed:true,amount,event_id}});
async function complete(item, fields={}) {
  await submit(item,fields);
  await check(accept(item));
}

function rehearsal(name, expected, run, {compete=false}={}) {
  test(name,async t => {
    const group = await campaign(compete);
    const [a,b,c] = group.items;
    await rejectInvalidActions(group,api,outsider,Number(name.slice(0,2)));
    await check(api('campaigns/drafts/'+group.id+'/results',a.owner.token),404);
    await run(a,b,c,group);
    await reconcile(group,expected,api);
    await once(group.close,200);
    for (const [i,item] of group.items.entries()) {
      await check(api(item.dispute,item.owner.token,{action:'open',case_id:null,note:'Reopen after closure'}),404);
      await check(api(item.path+'/changes',item.buyer.token,{kind:'cancel',previous_id:null}),409);
      if (item.submission) await check(accept(item),409);
      if (!item.publication || !expected[i][1]) {
        await check(api(item.feedback,item.buyer.token,{score:5,owner_score:5,body:'Unavailable'}),404);
      }
    }
    const {booked_total,budget_remaining} = await reconcile(group,expected,api,true);
    t.diagnostic(`EUR · accepted ${booked_total} · remaining ${budget_remaining}`);
  });
}

const full = ['fulfilled',price];
const cancelled = ['cancelled',0];
const failed = ['failed',0,'ruling'];

rehearsal('01–03 · CPM, fixed and hybrid fees, zero and maximum counts, blind feedback',[full,full,full],async (a,b,c) => {
  for (const item of [a,b,c]) await live(item);
  await complete(a);
  await complete(b,{impressions:0,clicks:0,conversions:0});
  await complete(c,{impressions:2147483647,clicks:2147483647,conversions:2147483647});
  for (const item of [c,b,a]) {
    const post = () => api(item.feedback,item.buyer.token,{score:5,owner_score:4,body:'Delivered'});
    const result = await once(post,201);
    assert.equal(result.own.moderation,item===c?'held':'normal');
    assert.equal((await check(api(item.feedback,item.owner.token))).received,undefined);
    const reply = await check(api(item.feedback,item.owner.token,{score:4,body:'Clear brief'}),201);
    assert.equal(!!reply.received,item!==c);
  }
});

rehearsal('04–06 · stale ad, replaced proof and returned report',[full,full,full],async (a,b,c) => {
  await live(a,{revise:true});
  await complete(a);
  await creative(b);
  await windowFor(b,0);
  const original = await check(publish(b),201);
  await check(review(b,b.proof,original.id,{decision:'changes_requested',comment:'Use the exact link'}));
  const next = await check(publish(b,{previous_id:original.id,publication_url:b.site.url+'/102'}),201);
  await check(review(b,b.proof,original.id),409);
  await check(review(b,b.proof,next.id));
  b.publication=next.id;
  await complete(b);
  await live(c);
  await submit(c);
  const first = c.submission;
  await check(review(c,c.report,first,{decision:'changes_requested',comment:'Remove duplicates'}));
  await submit(c,{previous_id:first,impressions:836});
  await check(review(c,c.report,first),409);
  await once(()=>accept(c),200);
});

rehearsal('07–09 · one cent, partial fee and one cent below full price',
  [['partial',1],['partial',2110],['partial',4024]],async (a,b,c) => {
    for (const [item,amount] of [[a,0.01],[b,21.10],[c,40.24]]) {
      await live(item);
      await submit(item,{proposed_amount:amount,note:'Partial delivery',source:'Agreed correction'});
      await check(accept(item),409);
      await check(accept(item,assent(price/100)),409);
      await once(()=>accept(item,assent(amount)),200);
    }
  });

function change(item,user,kind,fields={}) {
  return api(item.path+'/changes',user.token,{kind,previous_id:null,...fields});
}
function decide(item,user,id,decision='approved') {
  return api(item.path+'/decision',user.token,{change_id:id,decision});
}

rehearsal('10–12 · competing moves, withdrawn cancellation and missed handoff',
  [full,cancelled,cancelled],async (a,b,c,group) => {
    const move = start => change(a,a.owner,'reschedule',{start_date:day(start)});
    const results = await Promise.all([move(11),move(13)]);
    assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
    const winner = results.find(r=>r.status===201).data;
    await check(decide(a,a.owner,winner.id),409);
    await once(()=>decide(a,a.buyer,winner.id),200);
    const [card] = await check(api('campaigns/bookings?id='+a.id,a.buyer.token));
    assert.equal(card.start_date,day(results[0].status===201?11:13));
    await live(a);
    await complete(a);

    const first = await check(change(b,b.buyer,'cancel'),201);
    await check(decide(b,b.buyer,first.id,'withdrawn'));
    const next = await check(change(b,b.owner,'cancel',{previous_id:first.id}),201);
    await check(decide(b,b.owner,first.id),409);
    await once(()=>decide(b,b.buyer,next.id),200);
    assert.equal((await group.summary()).budget_remaining,'40.25');
    await check(group.close(),409);

    await windowFor(c,0);
    await check(api(c.path+'/creative',c.buyer.token,ad,'PUT'),409);
    const late = await check(change(c,c.buyer,'cancel'),201);
    await once(()=>decide(c,c.owner,late.id),200);
    const history = await api(c.events,c.owner.token);
    assert.equal(history.data.filter(e=>e.kind==='material_late').length,1);
  });

async function event(item,user,kind,fields={},expected=201) {
  const {publication_id,previous_id,start_date} = await api(item.events,user.token);
  return check(api(item.events,user.token,{publication_id,previous_id,start_date,
    kind,note:'Check delivery '+kind,...fields}),expected);
}

rehearsal('13–15 · replaced post, private evidence and loss of ownership',[full,full,full],async (a,b,c) => {
  await live(a);
  await event(a,a.buyer,'removed');
  await event(a,a.owner,'republished',{replacement_url:'https://t.me/AnotherChannel/22'},400);
  await event(a,a.owner,'republished',{replacement_url:a.site.url+'/102'});
  const restored = await event(a,a.buyer,'live_again');
  await submit(a);
  await check(accept(a,assent(40.25,null)),409);
  await check(accept(a,assent(40.25,restored.id)));

  await live(b,{private:true});
  await event(b,b.buyer,'removed');
  await event(b,b.owner,'republished',{replacement_url:'https://example.com/post'},409);
  await event(b,b.owner,'republished');
  const resolved = await event(b,b.buyer,'live_again');
  await submit(b);
  await check(accept(b,assent(40.25,restored.id)),409);
  await check(accept(b,assent(40.25,resolved.id)));
  await check(api(b.proof,outsider.token),404);

  await live(c,{beforeProof:async item=>{
    const url = 'platforms/'+item.site.id+'/status';
    await check(api(url,item.owner.token,{action:'report_loss'}));
    await check(publish(item),409);
    await market.verify(item.owner,item.site.id,admin);
    assert.deepEqual(await check(api('platforms/search?ids='+item.site.id)),[]);
  }});
  await complete(c);
});

function contest(item,user,action='open',case_id=null) {
  return api(item.dispute,user.token,{action,case_id,note:'Please review the delivery record'});
}

function rule(item,case_id,cents,token=admin) {
  const outcome = cents===price?'fulfilled':cents===0?'failed':'partial';
  return api(settlement+'reviews/'+item.id,token,{case_id,outcome,amount:cents/100,
    delivery_basis:outcome==='partial'?{method:'other',source:'Checked publisher records'}:undefined,
    fault:outcome==='fulfilled'?'none':'publisher',note:'Checked available evidence'});
}

rehearsal('16–18 · missed proof, unanswered report and overdue report correction',
  [failed,['fulfilled',price,'ruling'],['partial',1750,'ruling']],async (a,b,c,group) => {
    await creative(a);
    await windowFor(a,-10);
    await check(publish(a),409);
    for (const item of [b,c]) {
      await live(item);
      await submit(item);
      await windowFor(item,-7);
    }
    await check(review(c,c.report,c.submission,{decision:'changes_requested',comment:'Check totals'}));
    await database.run(`UPDATE booking_reports SET submitted_at=now()-interval '5 days',
      reviewed_at=CASE WHEN status='changes_requested' THEN now()-interval '4 days' END
      WHERE booking_id=ANY($1)`,[[b.id,c.id]]);
    await check(accept(b),409);
    await check(api(c.report,c.owner.token,{...c.metrics,previous_id:c.submission}),409);
    await Promise.all([sweep(),sweep()]);
    for (const [item,amount] of [[a,0],[b,price],[c,1750]]) {
      const current = await check(api(item.dispute,item.buyer.token));
      assert.equal(current.state,'disputed');
      assert.equal(current.cases.length,1);
      assert.equal(current.cases[0].opened_by,'system');
      await once(()=>rule(item,current.case_id,amount),200);
      assert.equal((await group.summary()).budget_remaining,'0.00');
    }
    await check(group.close(),409);
    await database.run('UPDATE booking_disputes SET appeal_until=$2 WHERE booking_id=ANY($1)',
      [[a.id,b.id,c.id],day(-1)]);
    await sweep();
  });

rehearsal('19–21 · appeals increase, reduce or reject the amount without double release',
  [['fulfilled',price,'ruling'],['partial',15,'ruling'],failed],async (a,b,c,group) => {
    const second = await market.member('Reviewer');
    await database.run('UPDATE users SET is_moderator=1 WHERE id=$1',[second.id]);
    const independent = await login(second.username);
    let remaining = 0;
    for (const [item,provisional,final] of [[a,800,price],[b,price,15],[c,1300,0]]) {
      await live(item);
      await submit(item);
      const first = await once(()=>contest(item,item.buyer),201);
      await check(accept(item),409);
      await check(rule(item,first.id,provisional));
      const appeal = await once(()=>contest(item,item.owner,'appeal',first.id),201);
      await check(rule(item,appeal.id,final),404);
      await check(group.close(),409);
      assert.equal((await group.summary()).budget_remaining,money(remaining));
      await once(()=>rule(item,appeal.id,final,independent),200);
      remaining += price-final;
      const decision = await check(api(item.dispute,item.owner.token));
      assert.deepEqual(decision.cases.map(entry=>entry.amount),[provisional/100,final/100]);
      assert.equal((await group.summary()).budget_remaining,money(remaining));
    }
  });

rehearsal('22–24 · swapped evidence, competing report decisions and cross-booking replays',
  [full,full,full],async (a,b,c,group) => {
    for (const item of [a,b,c]) {
      await live(item);
      await windowFor(item,-1);
    }
    for (const [item,other] of [[a,b],[b,c],[c,a]]) {
      await check(api(item.report,item.owner.token,
        {...counts,previous_id:null,publication_id:other.publication}),409);
      await submit(item);
    }
    await check(review(a,a.report,b.submission),409);
    await check(api(c.report+'/review',c.owner.token,{submission_id:c.submission,decision:'confirmed'}),403);
    const decisions = await Promise.all([accept(b),review(b,b.report,b.submission,
      {decision:'changes_requested',comment:'Review counts'})]);
    assert.deepEqual(decisions.map(r=>r.status).sort(),[200,409]);
    if (decisions[1].status===200) {
      await submit(b,{previous_id:b.submission,clicks:35});
      await check(accept(b));
    }
    await check(group.close(),409);
    await Promise.all([once(()=>accept(a),200),once(()=>accept(c),200)]);
  });

rehearsal('25–27 · three publishers compete for two fees and reuse one released reserve',
  [cancelled,full,full],async (a,b,c) => {
    await Promise.all([live(b),live(c)]);
    await Promise.all([complete(b),complete(c)]);
    await check(a.confirm(),409);
  },{compete:true});

rehearsal('28–30 · page changed after booking, complaint, attempted destination swap and exit',
  [full,cancelled,cancelled],async (a,b,c,group) => {
    await live(a);
    await complete(a);
    const objects = 'campaigns/objects/';
    const reports = objects+'reports';
    const destination = 'https://example.org/replacement';
    await check(api(objects+group.id,b.buyer.token,{...details,previous_version:1,destination}),201);
    await check(api(objects+group.id+'/review',admin,{...approval,version:2}));
    const flag = (item,version) => api(reports+'/'+item.requestId,item.owner.token,{version,reason:'redirect'});
    await check(flag(a,1),409);
    await check(flag(b,2),409);
    await once(()=>flag(b,1),201);
    await check(flag(c,1),409);
    const report = (await check(api(reports,admin))).find(row=>row.title===a.title);
    await check(api(reports+'/'+report.id+'/resolve',admin,{decision:'redirect',checked:true}));
    for (const item of [b,c]) {
      await check(api(item.path+'/creative',item.buyer.token,{...ad,landing_url:destination},'PUT'),409);
      const [card] = await check(api('campaigns/bookings?id='+item.id,item.owner.token));
      assert.equal(card.ad_object.destination,details.destination);
      assert.equal(card.ad_object.page_review,'redirect');
      const request = await check(change(item,item.owner,'cancel'),201);
      await check(decide(item,item.buyer,request.id));
    }
    assert.equal((await group.summary()).ad_object.destination,destination);
  });
