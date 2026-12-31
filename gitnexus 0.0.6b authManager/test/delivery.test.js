const { before, after, beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, password } = require('../testing/marketplace');
const { approvedBooking, setWindow } = require('../testing/publications');
const { sweep } = require('../backend/services/campaign/settlement');

let market, api, buyer, owner, other, admin;
const login = async username => (await api('users/login',null,{usernameOrEmail:username,password})).accessToken;
before(async () => {
  market = marketplace(await start());
  api = market.api;
  admin = await login('DemoAdmin');
  other = await market.member('Other');
});
beforeEach(async () => {
  buyer = await market.member('Brand');
  owner = await market.member('Host');
});
after(stop);

const root = 'campaigns/settlement/';
async function setup(privatePost=false) {
  const channel = 'https://t.me/NewsDesk'+owner.id;
  const original = channel+'/350';
  const replacement = channel+'/351';
  const item = await approvedBooking(market,buyer,owner,false,
    {allowReference:privatePost,platform:{url:channel}});
  const base = 'campaigns/bookings/'+item.id;
  const path = 'campaigns/execution/'+item.id;
  const read = (user=buyer) => api(path,user.token);
  const post = async (user,kind,fields={},state) => {
    const { publication_id,previous_id,start_date } = state ?? await read(user);
    return api(path,user.token,{publication_id,previous_id,start_date,kind,note:'Evidence for '+kind,...fields});
  };
  await setWindow(database,item,-2,0);
  const link = privatePost ? {evidence_reference:'Channel post 77'} : {publication_url:original};
  const sent = await api(base+'/publication',owner.token,{previous_id:null,creative_version:1,...link});
  assert.equal(sent.status,201,sent.message);
  const publication_id = sent.data.id;
  const confirm = () => api(base+'/publication/review',buyer.token,{submission_id:publication_id,decision:'confirmed'});
  const campaign = async () => (await api('campaigns/drafts',buyer.token)).data.find(c=>c.id===item.campaignId);
  return {item,base,path,read,post,publication_id,confirm,campaign,original,replacement,channel};
}

test('Telegram aliases use the ownership key for initial and replacement posts',async () => {
  const name = 'CityDesk'+owner.id;
  const platform = {type:'telegram_channel',url:'https://WWW.Telegram.DOG/S/'+name+'/57'};
  const item = await approvedBooking(market,buyer,owner,false,{platform});
  await setWindow(database,item);
  const path = 'campaigns/bookings/'+item.id+'/publication';
  const publish = publication_url => api(path,owner.token,{publication_url,previous_id:null,creative_version:1});
  const domains = ['t.me','www.t.me','telegram.me','www.telegram.me','telegram.dog','www.telegram.dog'];
  assert.equal((await api(path,buyer.token)).public_channel,name.toLowerCase());
  for (const host of domains) {
    assert.equal((await publish('https://'+host+'/s/SomeoneElse/1')).status,400);
  }
  const sent = await publish('https://www.T.ME/'+name.toUpperCase()+'/9');
  assert.equal(sent.status,201);
  assert.equal((await api(path+'/review',buyer.token,{submission_id:sent.data.id,decision:'confirmed'})).status,200);
  const events = 'campaigns/execution/'+item.id;
  const post = async (user,kind,replacement_url) => {
    const { publication_id,previous_id,start_date } = await api(events,user.token);
    return api(events,user.token,{publication_id,previous_id,start_date,kind,replacement_url,note:'Delivery record'});
  };
  assert.equal((await post(buyer,'removed')).status,201);
  for (const host of domains) {
    assert.equal((await post(owner,'republished','https://'+host+'/OtherChannel/2')).status,400);
  }
  assert.equal((await post(owner,'republished','https://www.telegram.me/S/'+name.toLowerCase()+'/12')).status,201);
});

test('removal, replacement and recheck are separate observations tied to the original confirmed post',async () => {
  const {item,base,read,post,confirm,publication_id,original,replacement,channel} = await setup();
  assert.equal((await post(buyer,'removed')).status,409);
  assert.equal((await confirm()).status,200);
  assert.equal((await read(other)).status,404);
  assert.equal((await post(owner,'removed')).status,409);
  const first = await read();
  assert.equal((await post(buyer,'removed',{publication_id:publication_id+1})).status,409);
  assert.equal((await post(buyer,'removed',{created_at:day(-2)})).status,400);
  assert.equal((await post(buyer,'removed')).status,201);
  assert.equal((await post(buyer,'removed',{},first)).status,409);
  assert.equal((await post(buyer,'republished',{replacement_url:replacement})).status,409);
  assert.equal((await post(owner,'republished')).status,409);
  for (const replacement_url of ['javascript:alert(1)','https://t.me/OtherChannel/77',channel]) {
    assert.equal((await post(owner,'republished',{replacement_url})).status,400);
  }
  await database.run('UPDATE platforms SET access_lost=true WHERE id=$1',[item.siteId]);
  assert.equal((await post(owner,'republished',{replacement_url:replacement})).status,409);
  await database.run('UPDATE platforms SET access_lost=false WHERE id=$1',[item.siteId]);
  const problem = await read(owner);
  const reply = () => post(owner,'republished',{replacement_url:replacement},problem);
  assert.deepEqual((await Promise.all([reply(),reply()])).map(r=>r.status).sort(),[201,409]);
  assert.equal((await post(owner,'live_again')).status,409);
  assert.equal((await post(buyer,'live_again',{replacement_url:replacement})).status,400);
  assert.equal((await post(buyer,'live_again')).status,201);
  const journal = await read();
  assert.equal(journal.check_due,null);
  assert.deepEqual(journal.incident.events.map(e=>e.observation),['removed','republished','live_again']);
  assert.ok(journal.data.every(e=>e.publication_id===publication_id));
  assert.equal(journal.incident.events[1].replacement_url,replacement);
  const history = await api(base+'/publication',owner.token);
  assert.equal(history.data.length,1);
  assert.equal(history.data[0].publication_url,original);
  assert.equal(history.data[0].published_at,null);
  await setWindow(database,item,-3,-1);
  assert.equal((await post(buyer,'removed')).status,201);
  assert.equal((await post(owner,'republished',{replacement_url:replacement})).status,409);
  assert.equal((await post(buyer,'live_again')).status,409);
  assert.equal((await post(owner,'reply')).status,201);
});

test('private proof stays private, review is explicit and bound to the latest incident and amount',async () => {
  const {item,base,post,confirm,publication_id,campaign,replacement} = await setup(true);
  await confirm();
  assert.equal((await post(buyer,'removed')).status,201);
  assert.equal((await post(owner,'republished',{replacement_url:replacement})).status,409);
  assert.equal((await post(owner,'republished',{note:'New private post 82'})).status,201);
  await setWindow(database,item,-3,-1);
  const url = base+'/report';
  const sent = await api(url,owner.token,{previous_id:null,publication_id,impressions:220,clicks:10,conversions:1,
    source:'Private channel totals for posts 77 and 82',proposed_amount:20.01,note:'Reduced for interruption'});
  assert.equal(sent.status,201);
  const read = async () => (await api(url,buyer.token)).incident;
  const review = acceptance => api(url+'/review',buyer.token,{submission_id:sent.data.id,decision:'confirmed',comment:'Adjusted amount for lost exposure',acceptance});
  const accept = async () => ({amount:20.01,event_id:(await read()).event_id,reviewed:true});
  assert.equal((await review(await accept())).status,409);
  await post(buyer,'resolved');
  const stale = await accept();
  await post(buyer,'issue');
  await post(buyer,'resolved');
  const current = await accept();
  assert.notEqual(current.event_id,stale.event_id);
  assert.equal((await read()).count,2);
  assert.equal((await review(stale)).status,409);
  for (const fields of [{amount:20},{event_id:null},{event_id:current.event_id+1}]) {
    assert.equal((await review({...current,...fields})).status,409);
  }
  for (const fields of [{amount:'20.01'},{amount:20.011},{reviewed:false},{reviewed:'true'}]) {
    assert.equal((await review({...current,...fields})).status,400);
  }
  assert.equal((await campaign()).budget_remaining,'59.75');
  const pair = await Promise.all([review(current),review(current)]);
  assert.deepEqual(pair.map(r=>r.status).sort(),[200,409]);
  assert.equal((await campaign()).budget_remaining,'79.99');
  const [report] = (await api(url,owner.token)).data;
  assert.equal(report.acceptance_checked,true);
  assert.equal(report.acceptance_event_id,current.event_id);
  assert.equal((await post(buyer,'removed')).status,409);
});

test('a disputed gap is not counted as delivery, and appeal replaces the basis and amount once',async t => {
  const {item,post,confirm,campaign,publication_id,replacement} = await setup();
  await confirm();
  await post(buyer,'removed');
  await post(owner,'republished',{replacement_url:replacement});
  await post(buyer,'live_again');
  await setWindow(database,item,-3,-1);
  await database.run(`UPDATE booking_creatives SET submitted_at=now()-interval '5 days',
    reviewed_at=now()-interval '4 days' WHERE booking_id=$1`,[item.id]);
  const path = root+item.id;
  const open = await api(path,buyer.token,{action:'open',case_id:null,note:'Missing hours'});
  const case_id = open.data.id;
  const state = async user => (await api(path,user.token)).data;
  const snapshot = (await state(owner)).evidence;
  assert.deepEqual(snapshot.checks.map(e=>e.role),['advertiser','publisher','advertiser']);
  assert.equal(snapshot.checks[1].replacement_url,replacement);
  assert.equal((await post(buyer,'issue')).status,409);
  const rule = (delivery_basis,fields={},token=admin) => api(root+'reviews/'+item.id,token,
    {case_id,outcome:'partial',amount:12.50,fault:'publisher',note:'Two documented intervals',delivery_basis,...fields});
  const first = {from:day(-3)+'T00:00:00Z',until:day(-3)+'T01:00:00Z'};
  const last = {from:day(-1)+'T23:59:59Z',until:day(0)+'T00:00:00Z'};
  const evidence = {source:'Publisher delivery log, entries 11 and 27',method:'records',intervals:[first,last]};
  assert.equal((await rule()).status,400);
  assert.equal((await rule(undefined,{outcome:'fulfilled',amount:40.25,fault:'none'})).status,400);
  for (const fields of [{source:'  '},{method:'other'},{seconds:7200},{intervals:[]},
    {intervals:[first,first]},{intervals:[last,first]},{intervals:[{...first,until:first.from}]},
    {intervals:[{...first,from:day(-4)+'T23:59:59Z'}]},{intervals:[{...last,until:day(0)+'T00:00:01Z'}]},
    {intervals:[{...first,from:day(-3)+'T00:00:00+00:00'}]}]) {
    assert.equal((await rule({...evidence,...fields})).status,400,JSON.stringify(fields));
  }
  const publication_time = {publication_id,verified:true,source:'Original post',published_at:day(-3)+'T00:00:01Z'};
  assert.equal((await rule(evidence,{publication_time})).status,400);
  assert.equal((await rule(evidence)).status,200);
  assert.equal((await state(buyer)).cases[0].delivery_basis.seconds,3601);
  assert.equal((await campaign()).budget_remaining,'59.75');
  const appeal = await api(path,owner.token,{action:'appeal',case_id,note:'Use jointly accepted metrics'});
  await database.run('UPDATE users SET is_moderator=1 WHERE id=$1',[other.id]);
  t.after(()=>database.run('UPDATE users SET is_moderator=0 WHERE id=$1',[other.id]));
  const reviewer = await login(other.username);
  await sweep();
  const next = {case_id:appeal.data.id,amount:14.25,note:'Accepted volume only'};
  assert.equal((await rule(undefined,next,reviewer)).status,400);
  const final = {method:'other',source:'Counters agreed by both participants'};
  const decide = () => rule(final,next,reviewer);
  assert.deepEqual((await Promise.all([decide(),decide()])).map(r=>r.status).sort(),[200,409]);
  const result = await state(owner);
  assert.deepEqual(result.cases,(await state(buyer)).cases);
  assert.equal(result.cases[0].delivery_basis.seconds,3601);
  assert.deepEqual(result.cases[1].delivery_basis,final);
  assert.equal(Number(result.accepted_amount),14.25);
  assert.equal((await campaign()).budget_remaining,'85.75');
  assert.equal((await database.get('SELECT count(*)::int AS n FROM placement_facts WHERE booking_id=$1',[item.id])).n,1);
});

test('a concurrent removal notice and final acceptance have one winner and one budget outcome',async () => {
  const {item,base,read,post,confirm,campaign,publication_id} = await setup();
  assert.equal((await confirm()).status,200);
  await setWindow(database,item,-3,-1);
  const pending = await api(base+'/report',owner.token,{publication_id,previous_id:null,
    impressions:300,clicks:6,conversions:2,source:'Daily statistics',proposed_amount:10,note:'Lower volume'});
  assert.equal(pending.status,201);
  const state = await read();
  const accept = () => api(base+'/report/review',buyer.token,{submission_id:pending.data.id,decision:'confirmed',
    comment:'Accepted the lower volume',acceptance:{amount:10,event_id:null,reviewed:true}});
  const [notice,decision] = await Promise.all([post(buyer,'removed',{},state),accept()]);
  assert.ok((notice.status===201 && decision.status===409) || (notice.status===409 && decision.status===200));
  const history = await read();
  assert.equal(history.frozen,decision.status===200);
  assert.equal(history.incident?.count ?? 0,notice.status===201 ? 1 : 0);
  assert.equal((await campaign()).budget_remaining,decision.status===200?'90.00':'59.75');
  assert.equal((await accept()).status,409);
});
