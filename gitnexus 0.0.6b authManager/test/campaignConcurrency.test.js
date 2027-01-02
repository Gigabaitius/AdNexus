const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace } = require('../testing/marketplace');
const { check, once } = require('../testing/pilotChecks');
const { prepareReservation } = require('../testing/reservations');

let market, api, owner, site;
const money = cents => (cents / 100).toFixed(2);
const price = 4025;

before(async () => {
  market = marketplace(await start());
  api = market.api;
  owner = await market.member('Publisher');
  site = await market.publish(owner);
});
after(stop);

// Exercise both serial orders explicitly, then race requests in both submission
// orders. Never depend on a timer or on which HTTP request acquires the lock.
async function compete(order, confirm, pause) {
  if (order === 'pause first') await pause();
  const confirmations = () => Promise.all([confirm(),confirm()]);
  let results;
  if (order === 'race pause') {
    [,results] = await Promise.all([pause(),confirmations()]);
  } else if (order === 'race booking') {
    [results] = await Promise.all([confirmations(),pause()]);
  } else {
    results = await confirmations();
    if (order === 'book first') await pause();
  }
  const winner = results.find(r => r.status === 201);
  assert.deepEqual(results.map(r => r.status).sort(),winner ? [201,409] : [409,409]);
  if (order === 'pause first') assert.ok(!winner);
  if (order === 'book first') assert.ok(winner);
  return winner?.data;
}

async function verifyNotices(id,buyer,initiator,other) {
  const notes = await database.all(`SELECT type,user_id FROM notifications WHERE action_url=$1
    AND type IN ('placement_booked','platform_booked','booking_cancel_requested','booking_cancel_approved')
    ORDER BY type`,['/pages/account.html#bookings/'+id]);
  assert.deepEqual(notes,[
    {type:'booking_cancel_approved',user_id:initiator.id},
    {type:'booking_cancel_requested',user_id:other.id},
    {type:'placement_booked',user_id:buyer.id},
    {type:'platform_booked',user_id:owner.id}
  ]);
}

async function exercise(buyer,budget,order,initiator,other) {
  // Reuse the same date and platform. Any stale slot prevents the next booking.
  const offer = await prepareReservation(api,buyer,owner,site,12,1,'native',{budget:budget/100,volume:1000});
  const id = offer.campaignId;
  const read = async (archive=false) => {
    const rows = await check(api('campaigns/drafts'+(archive?'?archived=true':''),buyer.token));
    return rows.find(row=>row.id===id);
  };
  const change = (action,draft_version) =>
    api('campaigns/drafts/'+id+'/lifecycle',buyer.token,{action,draft_version});
  const close = draft_version => api('campaigns/settlement/campaigns/'+id+'/close',buyer.token,{draft_version});

  let booking = await compete(order,offer.confirm,()=>check(change('pause',1)));
  const paused = await read();
  assert.equal(paused.status,'paused');
  assert.equal(paused.reserved_total,money(booking ? price : 0));
  await check(close(2),409);
  if (!booking) {
    await once(()=>change('resume',2),200);
    booking = await once(offer.confirm,201);
    await check(change('pause',3));
  }
  const current = await read();
  assert.equal(current.reserved_total,money(price));
  assert.equal(current.budget_remaining,money(budget-price));
  assert.deepEqual(current.blockers.map(row=>row.booking_id),[booking.id]);
  assert.deepEqual(current.placements.map(row=>row.id),[booking.id]);
  const version = current.draft_version;
  await once(()=>change('finish',version),200);
  await check(change('resume',version+1),409);
  await check(close(version+1),409);

  const path = 'campaigns/bookings/'+booking.id;
  const request = await once(()=>api(path+'/changes',initiator.token,{kind:'cancel',previous_id:null}),201);
  await check(close(version+1),409);
  assert.equal((await read()).reserved_total,money(price));
  await once(()=>api(path+'/decision',other.token,{change_id:request.id,decision:'approved'}),200);
  await once(()=>close(version+1),200);
  await once(()=>change('archive',version+2),200);
  assert.equal(await read(),undefined);
  const archived = await read(true);
  assert.equal(archived.status,'completed');
  assert.equal(archived.budget_remaining,money(budget));
  assert.equal(archived.reserved_total,'0.00');
  assert.equal(archived.accepted_total,'0.00');
  assert.deepEqual(archived.blockers,[]);
  assert.deepEqual(archived.placements.map(p=>[p.id,p.state]),[[booking.id,'cancelled']]);
  await once(()=>change('restore',version+3),200);
  await check(change('resume',version+4),409);
  assert.deepEqual((await read()).placements,archived.placements);
  await verifyNotices(booking.id,buyer,initiator,other);
  return booking.id;
}

for (const budget of [price,price+1,10000]) {
  test('eight bookings, pause and mutual cancellation with a budget of '+money(budget)+' EUR', async t => {
    const buyer = await market.member('Buyer');
    const bookings = new Set();
    for (const [first,other] of [[buyer,owner],[owner,buyer]]) {
      for (const order of ['pause first','book first','race pause','race booking']) {
        const id = await exercise(buyer,budget,order,first,other);
        bookings.add(id);
        t.diagnostic('Booking #'+id+' · '+order+' · cancelled by agreement at the request of the '+
          (first===buyer?'advertiser':'publisher')+' · '+money(budget)+' EUR free · four notices');
      }
    }
    assert.equal(bookings.size,8);
  });
}
