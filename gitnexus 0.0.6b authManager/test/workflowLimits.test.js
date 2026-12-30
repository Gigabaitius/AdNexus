const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, unique, password } = require('../testing/marketplace');
const { requestPlacement } = require('../testing/tasks');
const { reserve } = require('../testing/reservations');
const { confirmedPlacement } = require('../testing/reports');
const { approveObject } = require('../testing/adObjects');

let market, api, buyer, owner, site;
before(async () => {
  market = marketplace(await start());
  api = market.api;
  buyer = await market.member('Buyer');
  owner = await market.member('Owner');
  site = await market.publish(owner);
});
after(stop);

test('registration and re-entry at exact name and passphrase lengths, including a duplicate submit',async () => {
  const signup = (username,pw=password) => api('users/register',null,{username,email:username+'@example.com',password:pw});
  for (const [name,pw] of [['Aa',password],['A'.repeat(31),password],['Tiny','Abcde1!'],['Long','Aa1!'+'b'.repeat(69)]]) {
    assert.equal((await signup(name,pw)).status,400);
  }
  for (const [name,pw] of [['Ab2','Abcdef1!'],['B'.repeat(30),'Aa1!'+'c'.repeat(68)]]) {
    const pair = await Promise.all([signup(name,pw),signup(name,pw)]);
    assert.equal(pair.filter(r=>r.status===201).length,1);
    assert.ok(pair.every(r=>[201,400,409].includes(r.status)),JSON.stringify(pair.map(r=>r.status)));
    assert.equal((await api('users/login',null,{usernameOrEmail:name,password:pw})).status,200);
    assert.equal((await database.all('SELECT id FROM users WHERE username=$1',[name])).length,1);
  }
});

const drafts = 'campaigns/drafts';
const requests = 'campaigns/requests/';
const create = fields => api(drafts,buyer.token,{title:unique('Limits'),currency:'EUR',budget_total:10,
  objective:'traffic',start_date:day(0),end_date:day(1),...fields});

test('budget, calendar and brief limits on both sides of each boundary',async () => {
  for (const budget_total of [0,-1,9.99,10.001,1000000.01,'10',null]) {
    assert.equal((await create({budget_total})).status,400,'budget '+budget_total);
  }
  for (const fields of [{start_date:day(-1)},{end_date:day(0)},{end_date:'2099-02-29'},
    {end_date:'2100-02-29'},{title:'XY'},{title:'A'.repeat(101)},{description:'я'.repeat(1001)}]) {
    assert.equal((await create(fields)).status,400);
  }
  for (const fields of [{title:'ABC',description:'я'.repeat(1000)},
    {title:'Z'.repeat(100),budget_total:1000000,start_date:'2096-02-29',end_date:'2096-03-01'}]) {
    assert.equal((await create(fields)).status,201);
  }
});

async function negotiate(listing=site,end=380) {
  const item = await requestPlacement(market,buyer,listing,end);
  const path = requests+item.id;
  assert.equal((await api(path,owner.token,{status:'accepted'})).status,200);
  const propose = (fields={},user=buyer) => api(path+'/proposals',user.token,
    {previous_id:null,volume:1000,start_date:day(5),end_date:day(5),...fields});
  const book = (id,user=owner) => api(path+'/book',user.token,{proposal_id:id});
  return {item,propose,book};
}

test('one cent over budget, stale or self confirmation, exact balance and a simultaneous double click',async () => {
  const {item,propose,book} = await negotiate();
  const over = await propose({agreed_price:250.01},owner);
  assert.equal(over.status,201);
  assert.equal((await book(over.data.id,buyer)).status,409);
  const exact = await propose({agreed_price:250,previous_id:over.data.id});
  assert.equal(exact.status,201);
  assert.equal((await book(over.data.id,buyer)).status,409);
  assert.equal((await book(exact.data.id,buyer)).status,409);
  const attempts = await Promise.all([book(exact.data.id),book(exact.data.id)]);
  assert.deepEqual(attempts.map(r=>r.status).sort(),[201,409]);
  const campaign = (await api(drafts,buyer.token)).data.find(d=>d.id===item.campaignId);
  assert.equal(campaign.budget_remaining,'0.00');
  assert.equal(campaign.placements.length,1);
});

test('inclusive placement span and UTC cutoff, half-cent CPM rounding and maximum integer volume',async () => {
  const cheap = await market.publish(owner,{pricing:{cpm:0.01}});
  const {propose} = await negotiate(cheap);
  const dates = {start_date:day(10),end_date:day(375)};
  for (const fields of [{...dates,end_date:day(376)},{start_date:day(6)}, {volume:0},{volume:499},
    {volume:2147483648},{agreed_price:0.001},{material_days:0},{material_days:6},{valid_until:day(5)},
    {response_days:0},{correction_days:31},{dispute_days:31}]) {
    assert.equal((await propose(fields)).status,400,JSON.stringify(fields));
  }
  const exact = await propose({...dates,volume:500,material_days:10,valid_until:day(0),
    response_days:1,correction_days:30,dispute_days:30});
  assert.equal(exact.status,201,exact.message);
  assert.equal(exact.data.calculated_total,'0.01');
  const revised = await propose({previous_id:exact.data.id,volume:2147483647,agreed_price:1});
  assert.equal(revised.status,201,revised.message);
  assert.equal(revised.data.calculated_total,'21474.84');
});

test('batch limit and duplicates are rejected before creating a request',async () => {
  const id = (await create({end_date:day(12)})).data.id;
  await approveObject(api,buyer.token,id);
  const listing = {id:site.id,format:'native',...(await api('platforms/search?ids='+site.id)).data[0].pricing};
  for (const platforms of [[],[listing,listing],Array.from({length:21},(_,i)=>({...listing,id:i+1}))]) {
    assert.equal((await api('campaigns/requests',buyer.token,{campaignId:id,object_version:1,platforms})).status,400);
  }
  assert.deepEqual((await api(drafts,buyer.token)).data.find(d=>d.id===id).requested,[]);
});

test('report cannot inflate its agreed value, overflow counts or invert the conversion funnel',async () => {
  const item = await confirmedPlacement(database,market,buyer,owner);
  const path = 'campaigns/bookings/'+item.id+'/report';
  const send = (fields,user=owner) => api(path,user.token,{publication_id:item.publicationId,previous_id:null,
    impressions:2147483647,clicks:2147483647,conversions:2147483647,...fields});
  for (const fields of [{impressions:2147483648},{impressions:2147483646},{clicks:2147483646},
    {conversions:-1},{conversions:0.5},{proposed_amount:0},{proposed_amount:40.251}]) {
    assert.equal((await send(fields)).status,400);
  }
  assert.equal((await send({},buyer)).status,403);
  assert.equal((await send({proposed_amount:40.26})).status,409);
  assert.equal((await send({proposed_amount:40.24,note:'  '})).status,409);
  assert.equal((await send({proposed_amount:40.24,note:'One cent discount'})).status,409);
  const sent = await send({proposed_amount:40.24,note:'One cent discount',source:'Agreed correction'});
  assert.equal(sent.status,201);
  assert.equal((await send({})).status,409);
  const accept = user => api(path+'/review',user.token,{submission_id:sent.data.id,decision:'confirmed',
    comment:'Agreed reduction for shortfall', acceptance:{amount:40.24,event_id:null,reviewed:true}});
  assert.equal((await accept(owner)).status,403);
  assert.equal((await accept(buyer)).status,200);
  assert.equal((await accept(buyer)).status,409);
  const state = (await api(drafts,buyer.token)).data.find(d=>d.id===item.campaignId);
  assert.equal(state.budget_remaining,'59.76');
  assert.equal(state.results.impressions,2147483647);
  assert.equal(state.results.ctr,100);
});

// Independently model two tabs per party. Shuffle valid, obsolete, duplicated
// and wrong-role actions. A failing assertion contains the seed and step.
function randomFor(seed) {
  let state = seed;
  return n => {
    state = (Math.imul(state,1664525)+1013904223) >>> 0;
    return Math.floor(state*n / 4294967296);
  };
}
for (const seed of [27,314159,20261231]) {
  test('changes, stale decisions and cancellation preserve the booking and balance · seed '+seed,async () => {
    const random = randomFor(seed);
    const host = await market.member('Host');
    const ad = await market.publish(host);
    const item = await reserve(api,buyer,host,ad,10,3);
    const actors = [buyer,host];
    const path = 'campaigns/bookings/'+item.id;
    let pending = null, last = null, start = 10;
    const past = [];
    for (let step=0;step<48;step++) {
      const actor = random(2);
      const old = past.length && random(4)===0;
      const decision = ['withdrawn','approved','declined'][random(3)];
      const target = old ? past[random(past.length)] : last;
      const move = !pending || random(3)===0;
      const when = 5+random(25);
      const action = move ? {kind:'reschedule',previous_id:target,start_date:day(when)}
        : {change_id:target,decision};
      const trace = JSON.stringify({seed,step,actor,action});
      const result = await api(path+(move?'/changes':'/decision'),actors[actor].token,action);
      if (move) {
        const expected = pending || target!==last ? 409 : when===start ? 400 : 201;
        assert.equal(result.status,expected,trace);
        if (expected===201) {
          if (last!==null) past.push(last);
          last = result.data.id;
          pending = {actor,when};
        }
      } else {
        const valid = target===last && (pending.actor===actor)===(decision==='withdrawn');
        assert.equal(result.status,valid?200:409,trace);
        if (valid) {
          if (decision==='approved') start = pending.when;
          pending = null;
        }
      }
      const row = (await api('campaigns/bookings?id='+item.id,buyer.token)).data[0];
      assert.deepEqual([row.status,row.start_date,row.end_date,row.latest_id,row.budget_remaining],
        [pending?'pending':'confirmed',day(start),day(start+2),last,'59.75'],trace);
    }
    if (pending) {
      assert.equal((await api(path+'/decision',actors[pending.actor].token,{change_id:last,decision:'withdrawn'})).status,200);
    }
    const change = await api(path+'/changes',buyer.token,{kind:'cancel',previous_id:last});
    assert.equal(change.status,201);
    const confirm = () => api(path+'/decision',host.token,{change_id:change.data.id,decision:'approved'});
    assert.deepEqual((await Promise.all([confirm(),confirm()])).map(r=>r.status).sort(),[200,409]);
    const result = (await api('campaigns/bookings?id='+item.id,buyer.token)).data[0];
    assert.deepEqual([result.status,result.budget_remaining],['cancelled','100.00']);
  });
}

test('two submissions at the 20-listing limit commit one complete batch and one notice per listing',async () => {
  const id = (await create({end_date:day(15)})).data.id;
  await approveObject(api,buyer.token,id);
  const platforms = [];
  let seller;
  for (let i=0;i<20;i++) {
    if (i%3===0) seller = await market.member('Seller');
    const listing = await market.publish(seller);
    platforms.push({id:listing.id,format:'native',model:'cpm',rate:10,currency:'EUR'});
  }
  const send = () => api('campaigns/requests',buyer.token,
    {campaignId:id,object_version:1,platforms,message:'x'.repeat(1000)});
  assert.deepEqual((await Promise.all([send(),send()])).map(r=>r.status).sort(),[201,409]);
  const saved = (await api(drafts,buyer.token)).data.find(d=>d.id===id);
  assert.equal(new Set(saved.requested).size,20);
  assert.equal(saved.placements.length,0);
  assert.equal(saved.budget_remaining,'10.00');
  const notices = await database.all("SELECT id FROM notifications WHERE type='placement_requested' AND message LIKE $1",
    [saved.title+'%']);
  assert.equal(notices.length,20);
});

async function createDraftSite(member) {
  const name = unique('Gazette');
  return api('platforms',member.token,{name,type:'website',url:'https://example.com/'+name,
    pricing_model:'cpm',pricing:{cpm:10},currency:'EUR',audience_size:2000,
    ad_formats:{supports_native:true,supports_banner:true}});
}

test('removing a draft at the pilot limit releases exactly one place across concurrent tabs',async () => {
  const member = await market.member('News');
  const drafts = [];
  for (let i=0;i<3;i++) {
    const next = await createDraftSite(member);
    assert.equal(next.status,201);
    drafts.push(next.data.id);
  }
  assert.equal((await createDraftSite(member)).status,400);
  const remove = token => api('platforms/'+drafts[0],token,undefined,'DELETE');
  assert.equal((await remove(buyer.token)).status,404);
  assert.equal((await remove(member.token)).status,200);
  const both = await Promise.all([createDraftSite(member),createDraftSite(member)]);
  assert.deepEqual(both.map(r=>r.status).sort(),[201,400]);
  assert.equal((await api('platforms',member.token)).data.length,3);
  assert.equal((await database.get('SELECT count(*)::int AS n FROM platforms WHERE user_id=$1',[member.id])).n,4);
});

test('the discard action requires the latest draft and stops once moderation starts',async () => {
  const author = await market.member('Gazette');
  const draft = (await createDraftSite(author)).data;
  const path = 'platforms/'+draft.id;
  const read = async () => (await api('platforms',author.token)).data[0];
  const discard = (revision,token=author.token) => api(path+'/draft',token,{revision},'DELETE');
  const first = (await read()).draft_revision;
  assert.ok(first);
  assert.equal((await discard(first,buyer.token)).status,404);
  assert.equal((await discard(undefined)).status,400);
  assert.equal((await api(path,author.token,{audience_size:8200},'PUT')).status,200);
  assert.equal((await discard(first)).status,400);
  const updated = (await read()).draft_revision;
  assert.notEqual(updated,first);
  assert.equal((await api(path+'/submit-moderation',author.token,{})).status,200);
  assert.equal((await discard(updated)).status,400);
  assert.equal((await read()).id,draft.id);
  const another = (await createDraftSite(author)).data;
  const current = await read();
  assert.equal(current.id,another.id);
  const replies = await Promise.all([discardCurrent(),discardCurrent()]);
  function discardCurrent() {
    return api('platforms/'+current.id+'/draft',author.token,{revision:current.draft_revision},'DELETE');
  }
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,404]);
});

test('the private platform limit counts all drafts regardless of search and page size',async () => {
  const member = await market.member('Gazette');
  const path = 'users/'+member.id+'/subscription/features';
  const empty = await api(path,member.token);
  assert.equal(empty.status,200);
  assert.equal(empty.platforms_limit,3);
  assert.equal(empty.platforms_used,0);
  assert.equal((await api(path,buyer.token)).status,403);
  assert.equal((await api(path)).status,401);
  assert.equal((await api(path.replace(member.id,member.id+'x'),member.token)).status,400);
  for (let i=1;i<=3;i++) {
    assert.equal((await createDraftSite(member)).status,201);
    const info = await api(path,member.token);
    const list = await api('platforms?limit=1&search=nonexistent',member.token);
    assert.equal(list.data.length,0);
    assert.equal(info.platforms_used,i);
    assert.equal(info.platforms_remaining,3-i);
    assert.equal(list.capacity.platforms_limit,info.platforms_limit);
    assert.equal(list.capacity.platforms_used,i);
    assert.equal(list.capacity.platforms_remaining,3-i);
  }
});
