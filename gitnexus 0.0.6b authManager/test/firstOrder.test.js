const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, unique, password } = require('../testing/marketplace');
const { login, check } = require('../testing/pilotChecks');
const { approveObject } = require('../testing/adObjects');
const { prepareReservation, reserve } = require('../testing/reservations');

let market, api, origin;
before(async () => {
  origin = await start();
  market = marketplace(origin);
  api = market.api;
});
after(stop);

async function fixture() {
  const buyer = await market.member('Agency');
  const owner = await market.member('Publisher');
  const site = await market.publish(owner);
  const draft = () => check(api('campaigns/drafts',buyer.token,{title:unique('Launch'),currency:'EUR',budget_total:100,
    objective:'traffic',start_date:day(1),end_date:day(20)}),201);
  const {id} = await draft();
  const path = 'campaigns/drafts/'+id+'/selection';
  const option = {id:site.id,platform_version:1,format:'native'};
  const update = (revision,change={},token=buyer.token) => api(path,token,{revision,...change});
  const read = async (token=buyer.token) => (await check(api('campaigns/drafts',token))).find(d=>d.id===id);
  const send = revision => api('campaigns/requests', buyer.token,{campaignId:id, object_version:1,selection_revision:revision,
    platforms:[{...option,model:'cpm',currency:'EUR',rate:10}]});
  return {buyer,owner,site,id,draft,option,update,read,send,path};
}

test('campaign shortlist survives a new session, stays private and clears only on successful send',async () => {
  const {buyer,owner,site,id,draft,option,update,read,send} = await fixture();
  const other = await draft();
  await check(update(0,{add:[option]},owner.token),404);
  await check(update(0,{add:[option,option]}),400);
  await check(update(0,{add:[{...option,platform_version:2}]}),409);
  await check(update(0,{add:[{...option,format:'audio'}]}),409);
  await check(update(0,{add:[{...option,url:'https://example.net'}]}),400);
  await check(update(0,{add:[option],remove:site.id}),400);
  await check(update(0,{add:Array.from({length:21},(_,i)=>({...option,id:i+1}))}),400);
  await check(update(0,{add:[option]}));
  const next = await login(api,buyer.username);
  const list = (await read(next)).selection;
  const target = (await check(api('campaigns/drafts/selections',next))).find(d=>d.id===id);
  assert.deepEqual(Object.keys(target).sort(),['id','requested','selection','title']);
  assert.deepEqual(target.selection,list);
  assert.deepEqual(await check(api('campaigns/drafts/selections',owner.token)),[]);
  assert.equal(list.revision,1);
  assert.equal(list.items.length,1);
  assert.equal(list.items[0].format,'native');
  assert.equal(list.items[0].url,site.url);
  assert.equal(list.items[0].pricing.rate,10);
  assert.equal((await read(owner.token)),undefined);
  assert.equal((await check(api('campaigns/drafts',next))).find(d=>d.id===other.id).selection.items.length,0);
  await check(send(1),409);
  assert.deepEqual((await read()).selection,list);
  await approveObject(api,buyer.token,id);
  await check(send(),409);
  await check(send(0),409);
  await check(send(1),201);
  assert.deepEqual((await read()).selection,{revision:2,items:[]});
  await check(update(1,{add:[option]}),409);
  await check(update(2,{add:[option]}),409);
});

test('a changed minimum invalidates old single and batch requests until the new selection is confirmed',async () => {
  const {buyer,owner,option,id,update,read} = await fixture();
  const second = {...option,id:(await market.publish(owner)).id};
  await approveObject(api,buyer.token,id);
  const initial = await check(update(0,{add:[option,second]}));
  const message = 'Both listings are in this proposal';
  const send = (platforms,revision=1) => api('campaigns/requests',buyer.token,
    {campaignId:id,selection_revision:revision,object_version:1,message,platforms});
  const offer = site => ({...site,model:'cpm',currency:'EUR',rate:10});
  const first = offer(option), old = offer(second);
  const current = {...old,minimum_budget:90};
  await check(api('platforms/'+second.id+'/pricing',owner.token,{minimum_budget:90,currency:'EUR'},'PUT'));
  for (const platforms of [[old],[first,old],[first,{...old,minimum_budget:0}],[first,current]]) {
    await check(send(platforms),409);
  }
  const unchanged = await read();
  assert.deepEqual(unchanged.requested,[]);
  assert.deepEqual(unchanged.selection,initial);
  assert.deepEqual(await database.all("SELECT id FROM notifications WHERE type='placement_requested' AND user_id=$1",[owner.id]),[]);
  const accepted = await check(update(1,{add:[second]}));
  assert.equal(accepted.items[1].pricing.minimum_budget,90);
  await check(send([{...current,minimum_budget:89.99}],accepted.revision),409);
  await check(send([first,current],accepted.revision),201);
  const incoming = await check(api('campaigns/requests?box=incoming',owner.token));
  assert.deepEqual(incoming.map(r=>r.message),[message,message]);
  assert.deepEqual((await read()).selection.items,[]);
});

test('one writer wins, a stale device cannot undo removal or send, unavailable sites can be removed',async () => {
  const {buyer,owner,site,id,option,update,read,send} = await fixture();
  const next = await login(api,buyer.username);
  const changes = await Promise.all([update(0,{add:[option]}),update(0,{add:[{...option,format:'banner'}]},next)]);
  assert.deepEqual(changes.map(r=>r.status).sort(),[200,409]);
  await approveObject(api,buyer.token,id);
  await check(api('platforms/'+site.id+'/status',owner.token,{action:'pause'}));
  await check(send(1),409);
  await check(update(1,{add:[option]}),409);
  await check(update(1,{remove:site.id},next));
  await check(api('platforms/'+site.id+'/status',owner.token,{action:'resume'}));
  await check(send(1),409);
  assert.deepEqual((await read()).selection,{revision:2,items:[]});
  await check(update(2,{add:[option]}));
  await database.run('UPDATE campaigns SET user_id=$1 WHERE id=$2',[owner.id,id]);
  assert.deepEqual((await read(owner.token)).selection,{revision:0,items:[]});
  await check(update(3,{remove:site.id}),404);
  await check(update(0,{add:[option]},owner.token),409);
});

test('the private instance checks the peer, ignores forwarded addresses and refuses traffic on invalid settings',async t=>{
  const get = path => fetch(origin+path,{headers:{'X-Forwarded-For':'127.0.0.2'}});
  t.after(()=>delete process.env.PILOT_ALLOWED_IPS);
  process.env.PILOT_ALLOWED_IPS='127.0.0.2';
  for (const path of ['/pages/index.html','/api/platforms/search','/api/users/login']) assert.equal((await get(path)).status,403);
  process.env.PILOT_ALLOWED_IPS='127.0.0.1,typo';
  assert.equal((await get('/pages/index.html')).status,403);
  process.env.PILOT_ALLOWED_IPS='127.0.0.1';
  assert.equal((await get('/pages/index.html')).status,200);
});

test('intake pause allows sign-in, withdrawals, declines, dispute and cancellation of existing orders',async t=>{
  const {buyer,owner,site,id,option,update,send}=await fixture();
  const args=[api,buyer,owner,site];
  const a=await reserve(...args,3);
  const b=await reserve(...args,7);
  const pending=await prepareReservation(...args,11);
  const request = async () => {
    const item = await require('../testing/tasks').requestPlacement(market,buyer,site);
    return 'campaigns/requests/'+item.id;
  };
  const path=await request(), other=await request();
  await approveObject(api,buyer.token,id);
  await check(update(0,{add:[option]}));
  t.after(()=>{
    delete process.env.PILOT_REGISTRATION_PAUSED;
    delete process.env.PILOT_PLACEMENTS_PAUSED;
  });
  process.env.PILOT_REGISTRATION_PAUSED='true';
  const username = unique('Guest');
  await check(api('users/register',null,{username,email:username+'@example.com',password}),403);
  const token=await login(api,buyer.username);
  process.env.PILOT_PLACEMENTS_PAUSED='true';
  await check(send(1),403);
  await check(api(path,owner.token,{status:'accepted'}),403);
  await check(api('campaigns/requests/'+pending.requestId+'/proposals',buyer.token,{}),403);
  await check(pending.confirm(),403);
  await check(api(path,owner.token,{status:'declined'}));
  await check(api(other+'/withdraw',token,{}));
  await check(api('campaigns/settlement/'+a.id,token,{action:'open',case_id:null,note:'Review this order'}),201);
  const cancel = await check(api('campaigns/bookings/'+b.id+'/changes',token,{kind:'cancel',previous_id:null,note:'Cancel before launch'}),201);
  await check(api('campaigns/bookings/'+b.id+'/decision',owner.token,{change_id:cancel.id,decision:'approved'}));
  process.env.PILOT_PLACEMENTS_PAUSED='false';
  await check(pending.confirm(),201);
});

test('creating a campaign with an unavailable selection rolls back the draft and keeps the previous selection',async ()=>{
  const {buyer,owner,site,option,update,read}=await fixture();
  const saved=await check(update(0,{add:[option]}));
  const title=unique('Campaign');
  const create = () => api('campaigns/drafts',buyer.token,{title,currency:'EUR',budget_total:100,objective:'traffic',
    start_date:day(1),end_date:day(18),selection:[option]});
  await check(api('platforms/'+site.id+'/status',owner.token,{action:'pause'}));
  await check(create(),409);
  assert.deepEqual(await database.all('SELECT id FROM campaigns WHERE title=$1',[title]),[]);
  await check(api('platforms/'+site.id+'/status',owner.token,{action:'resume'}));
  const second=await check(create(),201);
  assert.deepEqual(second.selection,saved);
  await check(update(1,{remove:site.id}));
  assert.equal((await read()).selection.items.length,0);
  assert.deepEqual((await check(api('campaigns/drafts',buyer.token))).find(d=>d.id===second.id).selection,saved);
});
