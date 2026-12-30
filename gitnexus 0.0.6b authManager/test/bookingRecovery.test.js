const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day } = require('../testing/marketplace');
const { reserve } = require('../testing/reservations');
const { approvedBooking, setWindow } = require('../testing/publications');
const { confirmedPlacement } = require('../testing/reports');
const { sweep } = require('../backend/services/campaign/settlement');

let market, api;
before(async () => { market = marketplace(await start()); api = market.api; });
after(stop);

const corrections = {decision:'changes_requested', comment:'Review the evidence'};
const report = {impressions:100, clicks:4, conversions:1, source:'Daily stats'};
const publication = {creative_version:1, previous_id:null, publication_url:'https://example.com/publication'};
const tasks = async user => (await api('campaigns/tasks',user.token)).data.map(t => [t.action,t.due_on]);
const checks = [
  ['review_publication','publication_review','booking_publications','submitted_at'],
  ['correct_publication','publication_revise','booking_publications','reviewed_at'],
  ['submit_report','report_submit','booking_publications','reviewed_at'],
  ['review_report','report_review','booking_reports','submitted_at'],
  ['correct_report','report_revise','booking_reports','reviewed_at']
];

for (const [obligation,action,table,column] of checks) {
  test(obligation+' stays actionable through the UTC deadline, then locks before the worker runs', async () => {
    const buyer = await market.member('Buyer');
    const host = await market.member('Owner');
    const proof = obligation.endsWith('publication');
    const item = proof ? await approvedBooking(market,buyer,host) : await confirmedPlacement(database,market,buyer,host);
    const kind = proof ? 'publication' : 'report';
    const url = 'campaigns/bookings/'+item.id+'/'+kind;
    const review = obligation.startsWith('review');
    const actor = review ? buyer : host;
    const send = previous_id => api(url,host.token,proof ? {...publication,previous_id} :
      {...report,publication_id:item.publicationId,previous_id});
    if (proof) await setWindow(database,item);
    let id = null;
    if (obligation !== 'submit_report') {
      const first = await send(null);
      assert.equal(first.status,201,first.message);
      id = first.data.id;
      if (!review) assert.equal((await api(url+'/review',buyer.token,{...corrections,submission_id:id})).status,200);
    }
    await setWindow(database,item,-7,-6);
    // Terms allow three days. Cross UTC midnight without changing the server clock.
    const move = days => database.run(`UPDATE ${table} SET ${column}=now() - $1::int * interval '24 hours'
      WHERE booking_id=$2`,[days,item.id]);
    await move(3);
    assert.deepEqual(await tasks(actor),[[action,day(0)]]);
    await sweep();
    const settlement = async () => (await api('campaigns/settlement/'+item.id,buyer.token)).data;
    assert.equal((await settlement()).state,'open');
    await move(4);
    const late = review ? await api(url+'/review',buyer.token,{decision:'confirmed',submission_id:id}) : await send(id);
    assert.equal(late.status,409);
    assert.deepEqual(await tasks(actor),[]);
    for (const user of [buyer,host]) {
      const row = (await api('campaigns/bookings?id='+item.id,user.token)).data[0];
      assert.equal(row.review_pending,true);
      assert.equal(row.settlement_due,day(-1));
      assert.equal(row.obligation,obligation);
      assert.equal(row.editable,false);
      assert.equal(row[kind+'_status'],proof ? 'unavailable' : 'disputed');
      const panel = await api(url,user.token);
      for (const key of [kind+'_status','obligation','settlement_due','settlement_status','review_pending']) {
        assert.equal(panel[key],row[key],key);
      }
      assert.deepEqual((await api('campaigns/execution/'+item.id,user.token)).actions,[]);
    }
    await Promise.all([sweep(),sweep()]);
    const result = await settlement();
    assert.equal(result.state,'disputed');
    assert.equal(result.accepted_amount,null);
    assert.equal(result.cases.length,1);
    assert.equal(result.cases[0].fault,null);
    assert.ok(result.cases[0].reason.includes(obligation));
  });
}

test('an unresolved change cannot be approved or advertised once independent review is due', async () => {
  const buyer = await market.member('Buyer');
  const host = await market.member('Owner');
  const item = await reserve(api,buyer,host,await market.publish(host));
  const path = 'campaigns/bookings/'+item.id;
  const change = await api(path+'/changes',buyer.token,{kind:'cancel',previous_id:null});
  assert.equal(change.status,201);
  await setWindow(database,item,-11,-7);
  assert.deepEqual(await tasks(host),[['change_cancel',day(0)]]);
  await setWindow(database,item,-11,-8);
  assert.equal((await api(path+'/decision',host.token,{change_id:change.data.id,decision:'approved'})).status,409);
  assert.deepEqual(await tasks(host),[]);
  const row = (await api('campaigns/bookings?id='+item.id,host.token)).data[0];
  assert.equal(row.editable,false);
  assert.equal(row.pending,null);
  assert.equal(row.review_pending,true);
  assert.equal((await api('campaigns/settlement/'+item.id,host.token)).data.can_open,false);
});
