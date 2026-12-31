const { priceApproval } = require('../testing/reports');
const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, password } = require('../testing/marketplace');
const { reserve } = require('../testing/reservations');
const { approvedBooking, setWindow } = require('../testing/publications');
const { confirmedPlacement } = require('../testing/reports');
const execution = require('../backend/services/campaign/execution');
let market, api, admin;
before(async () => {
  market = marketplace(await start());
  api = market.api;
  admin = (await api('users/login',null,{usernameOrEmail:'DemoAdmin',password})).accessToken;
});
after(stop);

async function fixture(stage='empty') {
  const buyer = await market.member('Buyer');
  const owner = await market.member('Owner');
  let item;
  if (stage==='approved') item = await approvedBooking(market,buyer,owner);
  else if (stage==='published') item = await confirmedPlacement(database,market,buyer,owner);
  else {
    const site = await market.publish(owner);
    item = await reserve(api,buyer,owner,site,9,3,'native',{materialDays:3});
    item.siteId = site.id;
  }
  const base = 'campaigns/bookings/'+item.id;
  const row = async user => (await api('campaigns/bookings?id='+item.id,user.token)).data[0];
  const tasks = async user => (await api('campaigns/tasks',user.token)).data.map(t=>[t.action,t.due_on]);
  const change = (start_date,previous_id=null) => api(base+'/changes',buyer.token,
    {kind:start_date?'reschedule':'cancel',start_date,previous_id});
  const answer = (id,decision='approved') => api(base+'/decision',
    decision==='withdrawn'?buyer.token:owner.token,{change_id:id,decision});
  const access = async action => assert.equal((await api('platforms/'+item.siteId+'/status',owner.token,{action})).status,200);
  const submit = () => api(base+'/creative',buyer.token,{action:'submit',revision:0,headline:'Our city',
    body:'Walking tour',cta:'Visit',landing_url:'https://example.com/guide'},'PUT');
  const approve = () => api(base+'/creative/review',owner.token,{decision:'approved',revision:1});
  return {buyer,owner,item,base,row,tasks,change,answer,access,submit,approve};
}

test('loss of platform access stops sending and approval but independent verification restores existing work', async () => {
  const {buyer,owner,item,base,row,tasks,access,submit,approve} = await fixture();
  await access('pause');
  assert.equal((await submit()).status,200);
  await access('report_loss');
  assert.equal((await approve()).status,409);
  for (const actor of [buyer,owner]) {
    const state = await row(actor);
    assert.equal(state.creative_status,'submitted');
    assert.match((await api(base+'/creative',actor.token)).locked,/access/i);
    assert.deepEqual(await tasks(actor),[['change_access',day(8)]]);
  }
  await market.verify(owner,item.siteId,admin);
  assert.equal((await row(buyer)).published,false);
  assert.deepEqual(await tasks(owner),[['creative_review',day(8)]]);
  assert.equal((await approve()).status,200);
  assert.equal((await row(buyer)).budget_remaining,'59.75');
});

test('loss before handoff keeps the original reserve until mutual cancellation and rejects stale submissions', async () => {
  const {buyer,owner,row,access,submit,change,answer,tasks} = await fixture();
  await access('report_loss');
  assert.equal((await submit()).status,409);
  const id = (await change()).data.id;
  assert.deepEqual(await tasks(owner),[['change_cancel',day(8)]]);
  assert.deepEqual(await tasks(buyer),[]);
  assert.equal((await row(buyer)).budget_remaining,'59.75');
  const replies = await Promise.all([answer(id),answer(id)]);
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,409]);
  assert.equal((await row(buyer)).budget_remaining,'100.00');
  for (const actor of [buyer,owner]) assert.deepEqual(await tasks(actor),[]);
});

test('an earlier move is valid through its material cutoff and both parties can resolve it after the cutoff', async () => {
  const {buyer,owner,item,row,tasks,change,answer} = await fixture();
  const id = (await change(day(3))).data.id;
  assert.deepEqual(await tasks(owner),[['change_reschedule',day(0)]]);
  assert.equal((await row(owner)).pending.due_on,day(0));
  await database.run('UPDATE booking_changes SET start_date=$2,end_date=$3 WHERE id=$1',[id,day(2),day(4)]);
  assert.equal((await answer(id)).status,409);
  assert.deepEqual(await tasks(owner),[['change_decline',day(8)]]);
  assert.deepEqual(await tasks(buyer),[['change_withdraw',day(8)]]);
  for (const actor of [owner,buyer]) {
    const pending = (await row(actor)).pending;
    assert.equal(pending.blocked_reason,'too_late');
    assert.equal(pending.due_on,null);
  }
  const results = await Promise.all([answer(id,'withdrawn'),answer(id,'declined')]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const current = await row(buyer);
  assert.equal(current.start_date,day(9));
  assert.equal(current.budget_remaining,'59.75');
  assert.deepEqual(await tasks(buyer),[['creative_prepare',day(6)]]);
  const next = await change(day(3),id);
  assert.equal((await answer(next.data.id)).status,200);
  assert.equal((await row(buyer)).material_due,day(0));
  assert.equal((await row(buyer)).id,item.id);
});

test('a pending move follows current duration limits for both parties without releasing the original dates', async () => {
  const {owner,buyer,item,row,change,answer,tasks} = await fixture();
  const id = (await change(day(12))).data.id;
  const minimum = (minimum_duration_days,pricing_revision) => api('platforms/'+item.siteId+'/pricing',
    owner.token,{minimum_duration_days,pricing_revision},'PUT');
  const raised = await minimum(4,1);
  assert.equal(raised.status,200);
  for (const actor of [owner,buyer]) {
    const state = await row(actor);
    assert.equal(state.can_reschedule,false);
    assert.equal(state.move_min_days,4);
    assert.equal(state.pending.blocked_reason,'duration');
    assert.equal(state.pending.due_on,null);
  }
  assert.deepEqual(await tasks(owner),[['change_decline',day(8)]]);
  assert.deepEqual(await tasks(buyer),[['change_withdraw',day(8)]]);
  assert.equal((await answer(id)).status,409);
  assert.equal((await row(buyer)).start_date,day(9));
  assert.equal((await minimum(3,raised.data.pricing_revision)).status,200);
  assert.deepEqual(await tasks(owner),[['change_reschedule',day(8)]]);
  assert.deepEqual(await tasks(buyer),[]);
  assert.equal((await row(buyer)).pending.blocked_reason,null);
  assert.equal((await answer(id)).status,200);
  assert.equal((await row(buyer)).start_date,day(12));
  const next = (await change(day(18),id)).data.id;
  await database.run('UPDATE platform_availability SET max_booking_duration_days=2 WHERE platform_id=$1',[item.siteId]);
  assert.equal((await row(owner)).move_max_days,2);
  assert.equal((await row(owner)).pending.blocked_reason,'duration');
  assert.equal((await answer(next,'withdrawn')).status,200);
  assert.equal((await row(buyer)).can_reschedule,false);
  const cancellation = await change(undefined,next);
  assert.equal(cancellation.status,201,cancellation.message);
  const cancel = cancellation.data.id;
  assert.equal((await row(owner)).pending.blocked_reason,null);
  assert.equal((await answer(cancel)).status,200);
});

test('a pending move cannot override lost access or a newly blocked day and can be declined', async () => {
  const {owner,buyer,item,row,change,answer,access,tasks} = await fixture();
  const id = (await change(day(12))).data.id;
  await database.run('INSERT INTO platform_blocked_days(platform_id,day) VALUES ($1,$2)',[item.siteId,day(13)]);
  assert.equal((await row(owner)).pending.blocked_reason,'dates_unavailable');
  assert.equal((await answer(id)).status,409);
  await access('report_loss');
  assert.equal((await row(buyer)).pending.blocked_reason,'platform_unavailable');
  assert.deepEqual(await tasks(owner),[['change_decline',day(8)]]);
  assert.equal((await answer(id)).status,409);
  assert.equal((await answer(id,'declined')).status,200);
  assert.deepEqual(await tasks(buyer),[['change_access',day(8)]]);
});

test('after a missed handoff both sides see the remaining settlement window even with no room to move', async () => {
  const {buyer,owner,item,row,change,tasks,answer} = await fixture();
  await setWindow(database,item,0,2);
  await database.run('UPDATE campaigns SET end_date=$2 WHERE id=$1',[item.campaignId,day(4)]);
  await Promise.all([execution.sweep(),execution.sweep()]);
  for (const actor of [buyer,owner]) {
    const state = await row(actor);
    assert.equal(state.delay,'material_late');
    assert.equal(state.can_reschedule,false);
    assert.deepEqual(await tasks(actor),[['change_cancel_only',state.settlement_due]]);
  }
  assert.equal((await change(day(3))).status,400);
  const id = (await change()).data.id;
  assert.equal((await answer(id)).status,200);
  assert.equal((await row(buyer)).budget_remaining,'100.00');
});

test('an unresolved move at launch with an approved ad leaves only the original publication actionable', async () => {
  const {buyer,owner,item,row,change,tasks,answer,access} = await fixture('approved');
  const id = (await change(day(12))).data.id;
  await setWindow(database,item);
  await database.run(`UPDATE booking_changes SET original_start=$2,original_end=$2,
    created_at=now()-interval '2 days' WHERE id=$1`,[id,day(0)]);
  assert.equal((await answer(id)).status,409);
  for (const actor of [owner,buyer]) {
    const state = await row(actor);
    assert.equal(state.pending,null);
    assert.equal(state.latest_change_status,'expired');
    assert.equal(state.start_date,day(0));
    assert.equal(state.editable,false);
  }
  assert.deepEqual(await tasks(owner),[['publication_submit',day(0)]]);
  await access('report_loss');
  for (const actor of [owner,buyer]) {
    assert.deepEqual(await tasks(actor),[['publication_access',(await row(actor)).settlement_due]]);
  }
});

test('confirmed placement still permits reporting and acceptance after access loss', async () => {
  const {buyer,owner,item,base,row,tasks,access} = await fixture('published');
  await access('report_loss');
  assert.deepEqual(await tasks(owner),[['report_submit',(await row(owner)).settlement_due]]);
  const sent = await api(base+'/report',owner.token,{publication_id:item.publicationId,previous_id:null,
    impressions:300,clicks:6,conversions:2,source:'Daily stats'});
  assert.equal(sent.status,201);
  assert.deepEqual(await tasks(buyer),[['report_review',(await row(buyer)).settlement_due]]);
  assert.equal((await api(base+'/report/review',buyer.token,{submission_id:sent.data.id,decision:'confirmed',...priceApproval()})).status,200);
  assert.deepEqual(await tasks(owner),[]);
});

test('only an interruption spanning the material cutoff removes a late handoff from reliability', async () => {
  const {item,owner,buyer,access,base} = await fixture('published');
  const sent = await api(base+'/report',owner.token,{publication_id:item.publicationId,previous_id:null,
    impressions:300,clicks:6,conversions:2,source:'Daily stats'});
  assert.equal((await api(base+'/report/review',buyer.token,{submission_id:sent.data.id,decision:'confirmed',...priceApproval()})).status,200);
  const facts = async () => (await api('campaigns/requests?box=incoming&id='+item.requestId,owner.token))
    .data[0].advertiser_reputation.facts;
  const interruption = async () => database.get(`SELECT id,to_char(lost_on,'YYYY-MM-DD') AS lost,
    to_char(restored_on,'YYYY-MM-DD') AS restored FROM platform_access_interruptions WHERE platform_id=$1`,[item.siteId]);
  // The fixture uses yesterday's placement and a one-day preparation period.
  const baseline = await facts();
  assert.equal(baseline.material_total,1);
  assert.equal(baseline.material,0);
  await access('report_loss');
  const open = await interruption();
  assert.equal(open.lost,day(0));
  assert.equal(open.restored,null);
  assert.deepEqual(await facts(),baseline);
  await market.verify(owner,item.siteId,admin);
  assert.equal((await interruption()).restored,day(0));
  const move = (start,end) => database.run(
    'UPDATE platform_access_interruptions SET lost_on=$2,restored_on=$3 WHERE id=$1',[open.id,day(start),day(end)]);
  await move(-3,-2);
  assert.deepEqual(await facts(),baseline);
  await move(-2,-1);
  assert.deepEqual(await facts(),{...baseline,material_total:0});
  await database.run(`UPDATE booking_creatives SET submitted_at=now()-interval '72 hours' WHERE booking_id=$1`,[item.id]);
  assert.deepEqual(await facts(),{...baseline,material:1});
});

test('the longer platform lead time applies to the card, task, approval and a single reminder', async () => {
  const {item,owner,buyer,tasks,row,change,answer} = await fixture();
  await database.run('UPDATE platform_availability SET advance_booking_days=4 WHERE platform_id=$1',[item.siteId]);
  assert.equal((await row(buyer)).move_from,day(4));
  assert.equal((await change(day(3))).status,409);
  const move = await change(day(4));
  assert.equal(move.status,201);
  assert.equal((await row(owner)).pending.due_on,day(0));
  assert.deepEqual(await tasks(owner),[['change_reschedule',day(0)]]);
  const deadlines = require('../backend/services/campaign/deadlines');
  const mailbox = require('../testing/mailbox');
  await Promise.all([deadlines.run(),deadlines.run()]);
  const letters = mailbox.letters.filter(m=>m.text.trim().endsWith('#bookings/'+item.id));
  assert.equal(letters.length,1);
  assert.equal(letters[0].to,owner.username+'@example.com');
  assert.ok(letters[0].text.includes('Due by the end of '+day(0)+' UTC.'));
  assert.equal((await answer(move.data.id)).status,200);
  assert.equal((await row(buyer)).start_date,day(4));
});
