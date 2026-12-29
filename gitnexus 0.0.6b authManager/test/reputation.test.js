const { before, after, beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, password, day } = require('../testing/marketplace');
const { approvedBooking, setWindow } = require('../testing/publications');
const { addResult } = require('../testing/results');
const { attachPlatforms } = require('../backend/services/campaign/reputation');
const { sweep } = require('../backend/services/campaign/settlement');

let market, api, buyer, host, other, admin;
before(async () => {
  market = marketplace(await start());
  api = market.api;
  other = await market.member('Other');
  admin = (await api('users/login', null, { usernameOrEmail: 'DemoAdmin', password })).accessToken;
});
beforeEach(async () => {
  buyer = await market.member('Buyer');
  host = await market.member('Host');
});
after(stop);

const root = 'campaigns/reputation/';
const finish = (options={}) => addResult(database,market,buyer,host,{impressions:100,clicks:20,conversions:3},options);
const platform = async item => (await api('platforms/search?ids='+item.siteId)).data[0].reputation;
const advertiser = async item => (await api('campaigns/requests?box=incoming&id='+item.requestId,host.token))
  .data[0].advertiser_reputation;
const left = {score:4,owner_score:5,body:'Accurate placement'};
const right = {score:3,body:'Clear brief'};
const rate = (item,person=buyer,body=left) => api(root+item.id,person.token,body);
const read = async (item,person) => (await api(root+item.id,person.token)).data;
const act = (item,token,action) => api(root+(['reported','appeal'].includes(action)?'feedback/':'reviews/')+item.id,
  token,{action,revision:item.revision,reason:'Check the public wording'});
async function moderator(t,person) {
  await database.run('UPDATE users SET is_moderator=1 WHERE id=$1',[person.id]);
  t.after(() => database.run('UPDATE users SET is_moderator=0 WHERE id=$1',[person.id]));
  return (await api('users/login',null,{usernameOrEmail:person.username,password})).accessToken;
}

test('only final placements, one role-specific review per side, no clues until release',async () => {
  const pending = await finish({pending:true});
  assert.equal((await rate(pending)).status,404);
  const item = await finish();
  assert.equal((await rate(item,other)).status,404);
  assert.equal((await rate(item,host)).status,400);
  assert.equal((await rate(item,buyer,right)).status,400);
  for (const score of [0,6,2.1,'4']) assert.equal((await rate(item,buyer,{...left,score})).status,400);
  const before = await read(item,host);
  const results = await Promise.all([rate(item),rate(item)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
  assert.deepEqual(await read(item,host),before);
  assert.equal((await platform(item)).rating,null);
  assert.equal((await rate(item,host,right)).status,201);
  const site = await platform(item);
  assert.equal(site.rating,4);
  assert.equal(site.owner_rating,5);
  assert.equal(site.count,1);
  assert.deepEqual(site.latest,[left]);
  const brand = await advertiser(item);
  assert.equal(brand.rating,3);
  assert.deepEqual(brand.latest,[{...right,owner_score:null}]);
  assert.equal((await read(item,buyer)).received.body,right.body);
  assert.doesNotMatch(JSON.stringify([site,brand]),/Private|author_id|booking_id|evidence|publisher_id/);
});

test('one review releases after the last UTC review day, returning to a URL cannot recover its score',async () => {
  const item = await finish();
  await rate(item);
  const age = n => database.run("UPDATE booking_reports SET reviewed_at=now()-$2*interval '1 day' WHERE booking_id=$1",[item.id,n]);
  await age(14);
  assert.equal((await read(item,host)).can_submit,true);
  assert.equal((await platform(item)).count,0);
  await age(15);
  assert.equal((await rate(item,host,right)).status,409);
  assert.equal((await platform(item)).count,1);
  const {url} = await database.get('SELECT url FROM platforms WHERE id=$1',[item.siteId]);
  for (const next of [url+'/different',url]) {
    await database.run('UPDATE platforms SET url=$2 WHERE id=$1',[item.siteId,next]);
    const entry = {id:item.siteId,metrics:{rating:5}};
    await attachPlatforms([entry]);
    assert.deepEqual(entry.metrics,{rating:null,reviews_count:0});
    assert.deepEqual(entry.reputation.facts,{});
  }
});

test('complaint, independent decision, stale request and appeal recalculate both scores',async t => {
  const item = await finish();
  await rate(item);
  await rate(item,host,right);
  const review = (await read(item,host)).received;
  assert.equal((await act(review,buyer.token,'reported')).status,403);
  assert.equal((await act(review,host.token,'reported')).status,200);
  assert.equal((await platform(item)).rating,4);
  const queue = async token => (await api(root+'reviews',token)).data.find(row=>row.id===review.id);
  const waiting = await queue(admin);
  assert.equal(waiting.history[0].action,'reported');
  const self = await moderator(t,host);
  assert.equal(await queue(self),undefined);
  assert.equal((await act(waiting,self,'hidden')).status,404);
  assert.equal((await act(review,admin,'hidden')).status,409);
  const actions = await Promise.all([act(waiting,admin,'hidden'),act(waiting,admin,'hidden')]);
  assert.equal(actions.filter(r=>r.status===200).length,1);
  assert.equal((await platform(item)).owner_rating,null);
  assert.equal((await advertiser(item)).count,1);
  assert.equal((await read(item,host)).received,undefined);
  assert.equal((await read(item,buyer)).own.removal_reason,'Check the public wording');
  assert.equal((await act((await read(item,buyer)).own,buyer.token,'appeal')).status,200);
  assert.equal(await queue(admin),undefined);
  const second = await moderator(t,other);
  const appeal = await queue(second);
  assert.equal(appeal.history.length,3);
  assert.equal((await act(appeal,second,'approved')).status,200);
  assert.equal((await platform(item)).rating,4);
  assert.equal((await act((await read(item,host)).received,host.token,'reported')).status,403);
});

test('third similar placement within a week needs moderation, even across listings',async () => {
  let item;
  for (let i=0;i<3;i++) {
    item = await finish();
    await rate(item);
    await rate(item,host,right);
    assert.equal((await platform(item)).count,i===2?0:1);
  }
  assert.equal((await advertiser(item)).count,2);
  const held = (await api(root+'reviews',admin)).data.filter(r=>r.moderation==='held');
  assert.equal(held.length,2);
  assert.equal((await act(held.find(r=>r.owner_score),admin,'approved')).status,200);
  assert.equal((await platform(item)).rating,4);
  assert.equal((await advertiser(item)).count,2);
});

test('UTC deadlines, denominator, delayed materials, interruption and 365-day cutoff',async () => {
  const item = await finish();
  const edit = (table,changes) => database.run('UPDATE '+table+' SET '+changes+' WHERE booking_id=$1',[item.id]);
  await setWindow(database,item,-9,-6);
  await edit('booking_creatives',"submitted_at=now()-interval '10 days'");
  await edit('booking_publications',"submitted_at=now()-interval '9 days',reviewed_at=now()-interval '6 days'");
  await edit('booking_reports',"submitted_at=now()-interval '5 days'");
  assert.deepEqual((await platform(item)).facts,{completed:1,completed_total:1,proof:1,proof_total:1,failures:0});
  assert.deepEqual((await advertiser(item)).facts,{material:1,material_total:1,decision:1,decision_total:2,failures:0});
  await edit('booking_creatives',"submitted_at=now()-interval '9 days'");
  assert.equal((await platform(item)).facts.proof_total,0);
  assert.equal((await advertiser(item)).facts.material,0);
  await edit('booking_reports',"reviewed_at=now()-interval '365 days'");
  assert.deepEqual((await advertiser(item)).facts,{});
  await edit('booking_reports',"reviewed_at=now()");
  await database.run(`INSERT INTO booking_execution_events(booking_id,original_start,original_end,actor_id,kind,note)
    SELECT id,start_date,end_date,$2,'unreachable','Temporary interruption' FROM campaign_platforms WHERE id=$1`,
  [item.id,buyer.id]);
  assert.deepEqual((await platform(item)).facts,{completed:1,completed_total:1,proof:0,proof_total:0,failures:0});
  assert.deepEqual((await advertiser(item)).facts,{material:0,material_total:1,decision:1,decision_total:2,failures:0});
});

test('only an actual block at the UTC deadline excuses a missed handoff',async () => {
  const item = await finish();
  await setWindow(database,item,-8,-6);
  await database.run(`INSERT INTO booking_changes
    (booking_id,author_id,kind,original_start,original_end,created_at,status,decided_at,decided_by)
    SELECT id,$2,'cancel',start_date,end_date,$3,'withdrawn',$4,$2 FROM campaign_platforms WHERE id=$1`,
  [item.id,buyer.id,day(-9)+'T23:59:59Z',day(-8)+'T00:00:00Z']);
  assert.equal((await advertiser(item)).facts.material_total,0);
  assert.equal((await platform(item)).facts.completed,1);
  await database.run('UPDATE booking_changes SET decided_at=created_at WHERE booking_id=$1',[item.id]);
  assert.equal((await advertiser(item)).facts.material_total,1);
  await database.run("UPDATE booking_creatives SET submitted_at=now()-interval '9 days' WHERE booking_id=$1",[item.id]);
  assert.equal((await platform(item)).facts.proof_total,1);
  assert.equal((await platform(item)).facts.proof,0);
  await database.run(`INSERT INTO platform_access_interruptions(platform_id,lost_on,restored_on)
    VALUES ($1,$2,$3)`,[item.siteId,day(-8),day(-7)]);
  assert.equal((await platform(item)).facts.proof_total,0);
  assert.equal((await advertiser(item)).facts.material,1);
  await database.run("UPDATE booking_publications SET submitted_at=now()-interval '8 days' WHERE booking_id=$1",[item.id]);
  assert.equal((await platform(item)).facts.proof,1);
  assert.equal((await advertiser(item)).facts.decision_total,1);
});

test('appeal does not turn a response frozen during the first dispute into a missed deadline',async t => {
  const item = await finish({pending:true});
  const path = 'campaigns/settlement/';
  const first = (await api(path+item.id,buyer.token,{action:'open',case_id:null,note:'Check delivery'})).data.id;
  const rule = (token,case_id) => api(path+'reviews/'+item.id,token,
    {case_id,outcome:'partial',delivery_basis:{method:'other',source:'Accepted campaign metrics'},amount:20,fault:'advertiser',note:'Late material'});
  assert.equal((await rule(admin,first)).status,200);
  const appeal = await api(path+item.id,host.token,{case_id:first,action:'appeal',note:'Please recheck'});
  const second = await moderator(t,other);
  await sweep();
  assert.equal((await rule(second,appeal.data.id)).status,200);
  await database.run("UPDATE booking_reports SET submitted_at=now()-interval '5 days' WHERE booking_id=$1",[item.id]);
  await database.run("UPDATE booking_disputes SET opened_at=now()-interval '4 days' WHERE id=$1",[first]);
  assert.equal((await advertiser(item)).facts.decision_total,0);
  await database.run("UPDATE booking_disputes SET opened_at=now()-interval '1 day' WHERE id=$1",[first]);
  assert.equal((await advertiser(item)).facts.decision_total,1);
  assert.equal((await advertiser(item)).facts.decision,0);
});

test('open case and preliminary finding do not count, final responsibility counts once even without reviews',async t => {
  const item = await approvedBooking(market,buyer,host);
  await setWindow(database,item,-10,-9);
  await database.run("UPDATE booking_creatives SET submitted_at=now()-interval '12 days' WHERE booking_id=$1",[item.id]);
  await sweep();
  const url = 'campaigns/settlement/';
  const current = (await api(url+item.id,buyer.token)).data;
  const rule = (token,case_id,fault) => api(url+'reviews/'+item.id,token,
    {case_id,outcome:'failed',amount:0,fault,note:'Placement not published.'});
  assert.deepEqual((await platform(item)).facts,{});
  assert.equal((await rule(admin,current.case_id,'advertiser')).status,200);
  assert.deepEqual((await advertiser(item)).facts,{});
  const appealed = await api(url+item.id,buyer.token,{case_id:current.case_id,action:'appeal',note:'Ad delivered on time'});
  assert.equal(appealed.status,201);
  const second = await moderator(t,other);
  await sweep();
  assert.equal((await rule(second,appealed.data.id,'publisher')).status,200);
  const site = await platform(item);
  assert.equal(site.rating,null);
  assert.deepEqual(site.facts,{failures:1,completed:0,completed_total:1,proof:0,proof_total:1});
  assert.equal((await advertiser(item)).facts.failures,0);
  await database.run(`INSERT INTO booking_execution_events(booking_id,original_start,original_end,actor_id,kind,note)
    SELECT id,start_date,end_date,$2,'unreachable','Temporary interruption' FROM campaign_platforms WHERE id=$1`,
  [item.id,buyer.id]);
  const after = await platform(item);
  assert.equal(after.facts.failures,1);
  assert.equal(after.facts.proof_total,1);
  assert.equal((await rate(item)).status,404);
});

test('no review or negative fact for mutual cancellation, even after the planned dates',async () => {
  const item = await approvedBooking(market,buyer,host);
  await database.run("UPDATE campaign_platforms SET status='cancelled' WHERE id=$1",[item.id]);
  await setWindow(database,item,-5,-3);
  assert.equal((await rate(item)).status,404);
  assert.deepEqual((await platform(item)).facts,{});
  assert.deepEqual((await advertiser(item)).facts,{});
});

test('partial ruling opens reviews only after appeal time, then counts one incomplete placement',async () => {
  const item = await finish({pending:true});
  const path = 'campaigns/settlement/';
  const opened = await api(path+item.id,buyer.token,{action:'open',case_id:null,note:'Only part delivered'});
  assert.equal(opened.status,201);
  const case_id = opened.data.id;
  const ruling = await api(path+'reviews/'+item.id,admin,
    {case_id,outcome:'partial',delivery_basis:{method:'other',source:'Accepted campaign metrics'},amount:15,fault:'publisher',note:'Partial evidence confirmed'});
  assert.equal(ruling.status,200);
  assert.equal((await rate(item)).status,404);
  assert.deepEqual((await platform(item)).facts,{});
  await database.run("UPDATE booking_disputes SET appeal_until=(now() AT TIME ZONE 'UTC')::date-1 WHERE id=$1",[case_id]);
  assert.equal((await rate(item)).status,201);
  assert.equal((await rate(item,host,right)).status,201);
  const site = await platform(item);
  assert.equal(site.rating,4);
  assert.equal(site.facts.completed_total,1);
  assert.equal(site.facts.completed,0);
  assert.equal(site.facts.failures,0);
});

test('same-day repeat check is independent of booking number and submission order',async () => {
  const first = await finish();
  await finish();
  await finish();
  const result = await rate(first);
  assert.equal(result.data.own.moderation,'held');
  assert.equal((await api(root+'reviews',admin)).data.some(r=>r.id===result.data.own.id),false);
  await rate(first,host,right);
  assert.equal((await platform(first)).count,0);
  assert.equal((await api(root+'reviews',admin)).data.some(r=>r.id===result.data.own.id),true);
});
