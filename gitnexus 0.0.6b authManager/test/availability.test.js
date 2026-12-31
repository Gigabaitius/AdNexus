const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, unique, password } = require('../testing/marketplace');
const { approveObject } = require('../testing/adObjects');

let market, api, owner, buyer, site;
before(async () => { market = marketplace(await start()); api = market.api; });
after(stop);
beforeEach(async () => {
  buyer = await market.member('Brand');
  owner = await market.member('Host');
  site = await market.publish(owner, {pricing_model:'flat_rate', pricing:{flat_weekly:50}});
});
async function campaign(from, to, user = buyer) {
  const title = unique('Week');
  const draft = await api('campaigns/drafts', user.token, { title, currency:'EUR', budget_total:150,
    objective:'traffic', start_date:day(from), end_date:day(to) });
  assert.equal(draft.status,201);
  await approveObject(api,user.token,draft.data.id);
  return {...draft.data,title,user};
}
const slots = (draft, ids = [site.id], user = draft.user) =>
  api('campaigns/drafts/'+draft.id+'/availability', user.token, {platforms:ids});
const path = id => 'campaigns/requests/'+id;
const block = (n,blocked=true) => api('platforms/'+site.id+'/availability',owner.token,{day:day(n),blocked},'PUT');
async function send(draft, ...sites) {
  const platforms = [];
  for (const item of sites) {
    const row = (await api('platforms/search?ids='+item.id)).data[0];
    platforms.push({id:item.id,format:'native',platform_version:row.platform_version,...row.pricing});
  }
  return api('campaigns/requests',draft.user.token,{campaignId:draft.id,object_version:1,platforms});
}
async function propose(draft,start,previous_id=null) {
  const r = await send(draft,site);
  assert.equal(r.status,201,r.message);
  const id = r.data[0].id;
  assert.equal((await api(path(id),owner.token,{status:'accepted'})).status,200);
  const offer = await api(path(id)+'/proposals',draft.user.token,{start_date:day(start),end_date:day(start+6),previous_id});
  assert.equal(offer.status,201,offer.message);
  return {id,proposal_id:offer.data.id};
}
const book = ({id,proposal_id}) => api(path(id)+'/book',owner.token,{proposal_id});
const inbox = async ({id}) => (await api('campaigns/requests?box=incoming&id='+id,owner.token)).data[0];

test('two four-day gaps do not make a week and a mixed selection sends no notices',async () => {
  const good = site;
  site = await market.publish(owner,{pricing_model:'flat_rate',pricing:{flat_weekly:60}});
  const draft = await campaign(3,11);
  assert.equal((await block(7)).status,200);
  const result = await send(draft,good,site);
  assert.equal(result.status,409);
  assert.match(result.message,/consecutive/);
  assert.deepEqual(await database.all('SELECT id FROM placement_requests WHERE campaign_id=$1',[draft.id]),[]);
  assert.deepEqual(await database.all("SELECT id FROM notifications WHERE type='placement_requested' AND message LIKE $1",[draft.title+'%']),[]);
  const preview = await slots(draft,[site.id,good.id]);
  assert.equal(preview.status,200);
  assert.equal(preview.data[0].slot,null);
  assert.equal(preview.data[0].reason,'occupied');
  assert.equal(preview.data[1].slot.start_date,day(3));
  assert.equal((await block(7,false)).status,200);
  assert.equal((await send(draft,good,site)).status,201);
});

test('only the draft owner can preview and a stale version cannot silently change the dates', async () => {
  const draft = await campaign(3,14);
  assert.equal((await slots(draft,[site.id],owner)).status,404);
  for (const ids of [[],[site.id,site.id],Array.from({length:21},(_,i)=>i+1)]) {
    assert.equal((await slots(draft,ids)).status,400);
  }
  const stale = await api('campaigns/drafts/'+draft.id+'/availability',buyer.token,
    {platforms:[site.id],draft_version:2});
  assert.equal(stale.status,409);
  await database.run("UPDATE platforms SET orders_paused=true WHERE id=$1",[site.id]);
  const result = await slots(draft);
  assert.equal(result.data[0].reason,'unavailable');
  assert.equal(result.data[0].url,undefined);
});

test('the last week has one winner, no preview reservation, and a useful response for the other party', async () => {
  const a = await campaign(5,16);
  const b = await campaign(5,16,await market.member('Other'));
  await block(9);
  for (const draft of [a,b]) {
    const option = (await slots(draft)).data[0];
    assert.deepEqual(option.slot,{start_date:day(10),end_date:day(16)});
  }
  const offers = [await propose(a,10),await propose(b,10)];
  const replies = await Promise.all(offers.map(book));
  assert.deepEqual(replies.map(r=>r.status).sort(),[201,409]);
  const i = replies.findIndex(r=>r.status===409);
  assert.match(replies[i].message,/different period/);
  const row = await inbox(offers[i]);
  assert.equal(row.status,'accepted');
  assert.equal(row.proposal.agreed_price,50);
  assert.equal(row.availability.slot,null);
  assert.deepEqual(row.availability.conflicts,['dates']);
  assert.ok(!JSON.stringify(row.availability).includes([b,a][i].title));
  const later = await campaign(10,23);
  assert.equal((await slots(later)).data[0].slot.start_date,day(17));
  const unchanged = (await api('campaigns/drafts',[a,b][i].user.token)).data[0];
  assert.equal(unchanged.budget_remaining,'150.00');
  assert.equal(unchanged.placements.length,0);
});

test('open negotiations keep their weekly rate, report changed terms and permit a corrected offer', async () => {
  const draft = await campaign(1,60);
  const original = await propose(draft,5);
  await block(8);
  const address = 'https://example.com/new';
  await database.run('UPDATE platforms SET url=$2 WHERE id=$1',[site.id,address]);
  assert.equal((await inbox(original)).status,'unavailable');
  assert.equal((await book(original)).status,409);
  const admin = await api('users/login',null,{usernameOrEmail:'DemoAdmin',password});
  await market.verify(owner,site.id,admin.accessToken);
  const pricing = await api('platforms/'+site.id+'/pricing',owner.token,
    {price_flat_monthly:350, minimum_duration_days:8,minimum_budget:110},'PUT');
  assert.equal(pricing.status,200);
  const row = await inbox(original);
  assert.equal(row.proposal.agreed_price,50);
  assert.equal(row.availability.url,address);
  assert.equal(row.availability.required_days,14);
  assert.equal(row.availability.slot.start_date,day(9));
  assert.deepEqual(row.availability.conflicts,['dates','minimum','address']);
  assert.equal((await book(original)).status,409);
  const query = 'campaigns/requests?box=sent&id='+original.id+'&material_days=16';
  const revised = (await api(query,buyer.token)).data[0].availability;
  assert.deepEqual(revised.slot,{start_date:day(16),end_date:day(29)});
  const body = {...revised.slot,platform_version:row.platform_version,previous_id:original.proposal_id,material_days:16};
  assert.equal((await api(path(original.id)+'/proposals',buyer.token,body)).status,400);
  const fixed = await api(path(original.id)+'/proposals',buyer.token,{...body,agreed_price:115});
  assert.equal(fixed.status,201,fixed.message);
  assert.equal(fixed.data.calculated_total,'100.00');
  assert.deepEqual((await inbox(original)).availability.conflicts,[]);
  assert.equal((await book({id:original.id,proposal_id:fixed.data.id})).status,201);
});

test('monthly spans skip overlapping legacy closures without exposing notes, customer IDs or booking data',async () => {
  const monthly = await market.publish(owner,{pricing_model:'flat_rate',pricing:{flat_monthly:100},
    availability:{advance_booking_days:4}});
  const draft = await campaign(0,40);
  await database.run('UPDATE platform_availability SET blackout_dates=$2, booked_dates=$3 WHERE platform_id=$1',
    [monthly.id,JSON.stringify([{start:day(3),end:day(8),reason:'Hidden reason'}]),
      JSON.stringify([{start_date:day(7),end_date:day(10),customer:'Hidden customer'},
        {start:day(11),end:day(15),status:'cancelled'}])]);
  const result = await slots(draft,[monthly.id]);
  assert.equal(result.data[0].required_days,30);
  assert.deepEqual(result.data[0].slot,{start_date:day(11),end_date:day(40)});
  assert.doesNotMatch(JSON.stringify(result),/Hidden|booked_dates|blackout_dates|customer/);
  const sent = await send(draft,monthly);
  assert.equal(sent.status,201,sent.message);
});

test('a repeating closure defeats every weekly start even across a very long campaign',async () => {
  const draft = await campaign(0,80);
  const schedule = Object.fromEntries(['monday','tuesday','wednesday','thursday','friday','saturday'].map(d=>[d,{}]));
  await database.run("UPDATE platform_availability SET availability_type='scheduled',availability_schedule=$2 WHERE platform_id=$1",
    [site.id,JSON.stringify(schedule)]);
  await database.run("UPDATE campaigns SET end_date='9999-12-31' WHERE id=$1",[draft.id]);
  const option = (await slots(draft)).data[0];
  assert.equal(option.slot,null);
  assert.equal(option.reason,'schedule');
  assert.equal((await send(draft,site)).status,409);
});

test('minimum changes by one cent or to a different currency require review before confirmation', async () => {
  const request = await propose(await campaign(1,30),5);
  let pricing_revision = 1;
  async function minimum(amount, currency) {
    const update = await api('platforms/'+site.id+'/pricing',owner.token,
      {minimum_budget:amount,currency,pricing_revision},'PUT');
    assert.equal(update.status,200,update.message);
    pricing_revision = update.data.pricing_revision;
    return (await inbox(request)).availability.conflicts;
  }
  assert.deepEqual(await minimum(50.01,'EUR'),['minimum']);
  assert.equal((await book(request)).status,400);
  assert.deepEqual(await minimum(50.01,'USD'),['currency']);
  assert.equal((await book(request)).status,409);
  assert.deepEqual(await minimum(1,'USD'),['currency']);
  assert.equal((await book(request)).status,409);
  assert.deepEqual(await minimum(50,'EUR'),[]);
  assert.equal((await book(request)).status,201);
});

test('one replaced listing invalidates a batch from an old catalog without sending the first request',async () => {
  const draft = await campaign(3,30);
  const second = await market.publish(owner);
  const platforms = [];
  for (const {id} of [site,second]) {
    const row = (await api('platforms/search?ids='+id)).data[0];
    platforms.push({id,format:'native',platform_version:row.platform_version,...row.pricing});
  }
  const post = () => api('campaigns/requests',buyer.token,{campaignId:draft.id,object_version:1,platforms});
  await database.run('UPDATE platforms SET url=$2 WHERE id=$1',[second.id,second.url+'/new']);
  assert.equal((await post()).status,409);
  const admin = await api('users/login',null,{usernameOrEmail:'DemoAdmin',password});
  await market.verify(owner,second.id,admin.accessToken);
  assert.equal((await post()).status,409);
  delete platforms[1].platform_version;
  assert.equal((await post()).status,409);
  assert.deepEqual((await api('campaigns/drafts',buyer.token)).data[0].requested,[]);
  assert.equal((await api('campaigns/requests?box=incoming',owner.token)).data.length,0);
  const current = (await api('platforms/search?ids='+second.id)).data[0];
  assert.equal(current.platform_version,2);
  platforms[1].platform_version = current.platform_version;
  assert.equal((await post()).data.length,2);
});
