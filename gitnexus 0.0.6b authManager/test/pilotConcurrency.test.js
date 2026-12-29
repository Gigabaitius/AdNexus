const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, password } = require('../testing/marketplace');
const { prepareReservation } = require('../testing/reservations');
const { check, once } = require('../testing/pilotChecks');

let market, api, admin;
const settlement = 'campaigns/settlement/';
async function login(username) {
  const result = await api('users/login',null,{usernameOrEmail:username,password});
  assert.equal(result.status,200);
  return result.accessToken;
}

before(async () => {
  market = marketplace(await start());
  api = market.api;
  admin = await login('DemoAdmin');
});
after(stop);

async function prepare(buyer,owner,site,budget,campaignId) {
  const offer = await prepareReservation(api,buyer,owner,site,12,1,'native',{campaignId,budget,volume:1000});
  return {...offer,buyer,owner};
}

// Send every confirmation twice, including previously booked requests.
// Accept any order but never let the same request win a second time.
async function compete(offers,count) {
  const batch = [...offers,...offers.slice().reverse()];
  const results = await Promise.all(batch.map(o=>o.confirm()));
  const winners = [];
  for (const [i,response] of results.entries()) {
    const offer = batch[i];
    if (response.status===201) {
      assert.equal(offer.id,undefined,'request already booked: '+offer.requestId);
      offer.id = response.data.id;
      winners.push(offer);
    } else {
      assert.equal(response.status,409,response.message);
    }
  }
  assert.equal(winners.length,count);
  for (const {id,buyer,owner} of winners) {
    const notices = await database.all(`SELECT type,user_id FROM notifications
      WHERE type IN ('placement_booked','platform_booked') AND action_url=$1 ORDER BY type`,
      ['/pages/account.html#bookings/'+id]);
    assert.deepEqual(notices,[{type:'placement_booked',user_id:buyer.id},{type:'platform_booked',user_id:owner.id}]);
    const [card] = await check(api('campaigns/bookings?id='+id,owner.token));
    assert.equal(card.budget_remaining,null);
  }
  return winners;
}

async function balance({buyer,campaignId},reserved,free,bookings) {
  const drafts = await check(api('campaigns/drafts',buyer.token));
  const campaign = drafts.find(c=>c.id===campaignId);
  assert.deepEqual([campaign.booked_total,campaign.budget_remaining],[reserved,free]);
  assert.deepEqual(campaign.placements.map(p=>p.id),bookings.map(o=>o.id).sort((a,b)=>a-b));
  return campaign;
}

async function cancellation(item) {
  const path = 'campaigns/bookings/'+item.id;
  const change = await check(api(path+'/changes',item.buyer.token,{kind:'cancel',previous_id:null}),201);
  return () => api(path+'/decision',item.owner.token,{change_id:change.id,decision:'approved'});
}

function rejectDelivery(item,case_id,token) {
  return api(settlement+'reviews/'+item.id,token,{case_id,outcome:'failed',amount:0,
    fault:'publisher',note:'Publisher confirmed withdrawal'});
}

async function provisional(item) {
  const path = settlement+item.id;
  const claim = await check(api(path,item.buyer.token,{action:'open',case_id:null,note:'Publisher withdrew'}),201);
  await check(rejectDelivery(item,claim.id,admin));
  assert.equal((await check(api(path,item.owner.token))).state,'appealable');
  return claim.id;
}

// An appeal must not count twice and neither a cancellation nor a replacement
// should erase the original ruling or turn into another reliability penalty.
async function failures(offers,expected) {
  const ids = offers.filter(o=>o.id).map(o=>o.id);
  const rows = await database.all(`SELECT booking_id,publisher_failure,advertiser_failure
    FROM placement_facts WHERE booking_id=ANY($1) ORDER BY booking_id`,[ids]);
  assert.deepEqual(rows,expected.map(o=>({booking_id:o.id,publisher_failure:true,advertiser_failure:false})));
}

async function closeUnused(offers) {
  for (const {buyer,requestId,id} of offers) {
    if (id) continue;
    const [request] = await check(api('campaigns/requests?box=sent&id='+requestId,buyer.token));
    await check(api('campaigns/requests/'+requestId+'/close',buyer.token,
      {proposal_id:request.proposal.id,reason:'Other placement chosen'}));
  }
}

const close = offer => api(settlement+'campaigns/'+offer.campaignId+'/close',offer.buyer.token,{});

test('eight publishers compete for three reserves during cancellation and an appeal',async t=>{
  const buyer = await market.member('Brand');
  const offers = [];
  for (let i=0;i<8;i++) {
    const owner = await market.member('Publisher');
    offers.push(await prepare(buyer,owner,await market.publish(owner),120.75,offers[0]?.campaignId));
  }
  const booked = await compete(offers,3);
  const [cancelled,failed] = booked;
  const approve = await cancellation(cancelled);
  const first = await provisional(failed);
  await compete(offers,0);
  await balance(cancelled,'120.75','0.00',booked);
  await once(approve,200);
  await balance(cancelled,'80.50','40.25',booked);
  booked.push(...await compete(offers,1));

  const reviewer = await market.member('Reviewer');
  await database.run('UPDATE users SET is_moderator=1 WHERE id=$1',[reviewer.id]);
  t.after(()=>database.run('UPDATE users SET is_moderator=0 WHERE id=$1',[reviewer.id]));
  const independent = await login(reviewer.username);
  const appeal = await once(()=>api(settlement+failed.id,failed.owner.token,
    {action:'appeal',case_id:first,note:'Please recheck the withdrawal'}),201);
  await check(rejectDelivery(failed,appeal.id,admin),404);
  await check(approve(),409);
  await compete(offers,0);
  await balance(failed,'120.75','0.00',booked);
  await failures(offers,[]);
  await once(()=>rejectDelivery(failed,appeal.id,independent),200);
  await balance(failed,'80.50','40.25',booked);
  booked.push(...await compete(offers,1));
  await balance(failed,'120.75','0.00',booked);
  for (const item of booked.slice(2)) {
    const confirmCancellation = await cancellation(item);
    await check(confirmCancellation());
  }
  await check(close(failed),409);
  await closeUnused(offers);
  await once(()=>close(failed),200);
  await compete(offers,0);
  const final = await balance(failed,'0.00','120.75',booked);
  assert.deepEqual(final.placements.map(p=>p.state).sort(),['cancelled','cancelled','cancelled','cancelled','failed']);
  assert.ok(final.settled_at);
  await failures(offers,[failed]);
});

test('eight advertisers retry the same day after an expired ruling and a calendar block',async ()=>{
  const owner = await market.member('Publisher');
  const site = await market.publish(owner);
  const date = day(12);
  const path = 'platforms/'+site.id+'/availability';
  const block = blocked => api(path,owner.token,{day:date,blocked},'PUT');
  const calendar = async () => {
    const month = await check(api(path+'?month='+date.slice(0,7)));
    return month.days.find(d=>d.day===date).status;
  };
  const offers = [];
  for (let i=0;i<8;i++) {
    offers.push(await prepare(await market.member('Brand'),owner,site,40.25));
  }
  async function checkAll(active) {
    for (const offer of offers) {
      const [reserved,free] = offer===active ? ['40.25','0.00'] : ['0.00','40.25'];
      await balance(offer,reserved,free,offer.id?[offer]:[]);
    }
  }

  const [original] = await compete(offers,1);
  const first = await provisional(original);
  await Promise.all([check(block(true),409),compete(offers,0)]);
  assert.equal(await calendar(),'booked');
  await checkAll(original);
  await failures(offers,[]);

  // Simulate the end of the appeal period without advancing the placement date.
  await database.run('UPDATE booking_disputes SET appeal_until=$1 WHERE id=$2',[day(-1),first]);
  assert.equal(await calendar(),'available');
  await check(block(true));
  await compete(offers,0);
  assert.equal(await calendar(),'blocked');
  await checkAll(null);
  await failures(offers,[original]);
  await check(block(false));

  const lateAppeal = () => api(settlement+original.id,owner.token,
    {action:'appeal',case_id:first,note:'Reopen the original placement'});
  await check(lateAppeal(),409);
  const [[replacement],late] = await Promise.all([compete(offers,1),lateAppeal()]);
  // Before replacement the old ruling is final (409). Afterwards the original
  // booking has been retired and is no longer an active target for writes (404).
  assert.ok([409,404].includes(late.status),late.message);
  await check(lateAppeal(),404);
  await once(()=>close(original),200);
  await check(block(true),409);
  await checkAll(replacement);
  assert.equal(await calendar(),'booked');
  const history = await check(api(settlement+original.id,owner.token));
  assert.equal(history.state,'failed');
  assert.deepEqual(history.cases.map(c=>c.id),[first]);
  const rows = await database.all('SELECT id,status FROM campaign_platforms WHERE platform_id=$1 ORDER BY id',[site.id]);
  assert.deepEqual(rows,[{id:original.id,status:'rejected'},{id:replacement.id,status:'approved'}]);

  await closeUnused(offers);
  await once(await cancellation(replacement),200);
  assert.equal(await calendar(),'available');
  await Promise.all(offers.filter(o=>o!==original).map(o=>check(close(o))));
  await compete(offers,0);
  await checkAll(null);
  await failures(offers,[original]);
  assert.equal(await calendar(),'available');
});
