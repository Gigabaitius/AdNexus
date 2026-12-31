const { after, test } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day } = require('../testing/marketplace');
const { check, login } = require('../testing/pilotChecks');
const { reserve } = require('../testing/reservations');
const { setWindow } = require('../testing/publications');
const { addResult } = require('../testing/results');

after(stop);
const history='campaigns/reputation/history';
const stamp=offset=>day(offset)+'T12:00:00Z';

// Only move the clock of the test bookings. Each placement, acceptance,
// cancellation and review goes through the normal HTTP flow.
async function completed(market,buyer,{owner,site},second,index) {
  const item=await addResult(database,market,buyer,owner,{impressions:150,clicks:10,conversions:2},
    {site,volume:150,length:3});
  const first=second ? -8 : -14;
  const material=second && index<2 ? first : first-1;
  const proof=second && [2,3].includes(index) ? first+1 : first;
  await setWindow(database,item,first,first+2);
  await database.run('UPDATE booking_creatives SET submitted_at=$2 WHERE booking_id=$1',[item.id,stamp(material)]);
  await database.run('UPDATE booking_publications SET submitted_at=$2, reviewed_at=$3 WHERE booking_id=$1',
    [item.id,stamp(proof),stamp(first+2)]);
  await database.run('UPDATE booking_reports SET submitted_at=$2, reviewed_at=$3 WHERE booking_id=$1',
    [item.id,stamp(first+3),stamp(first+(second?7:5))]);
  if (!second || index!==4) {
    const route='campaigns/reputation/'+item.id;
    await check(market.api(route,buyer.token,{score:second?5:4,owner_score:second?3:5,body:'Confirmed delivery'}),201);
    await check(market.api(route,owner.token,{score:second?5-index:index+1,body:'Confirmed order'}),201);
  }
  return item;
}

async function cancel(api,buyer,{owner,site}) {
  const item=await reserve(api,buyer,owner,site);
  const path='campaigns/bookings/'+item.id;
  const change=await check(api(path+'/changes',buyer.token,{kind:'cancel',previous_id:null,note:'By agreement'}),201);
  await check(api(path+'/decision',owner.token,{change_id:change.id,decision:'approved'}));
  return item;
}

function reconcile(rows,summary,metrics) {
  const scores=rows.filter(r=>r.rating?.included).map(r=>r.rating);
  assert.equal(scores.length,summary.count);
  for (const [field,key] of [['score','rating'],['owner_score','owner_rating']]) {
    const values=scores.map(s=>s[field]).filter(n=>n!==null);
    const average=values.length ? Number((values.reduce((sum,n)=>sum+n,0)/values.length).toFixed(2)) : null;
    assert.equal(average,summary[key]);
  }
  const events=rows.flatMap(r=>r.events).filter(e=>e.counted);
  for (const key of metrics) {
    const sample=events.filter(e=>e.metric===key);
    assert.equal(sample.length,summary.facts[key+'_total']);
    assert.equal(sample.filter(e=>['on_time','full'].includes(e.result)).length,summary.facts[key]);
  }
  assert.equal(rows.filter(r=>r.failure).length,summary.facts.failures);
}

test('5 first placements and 10 repeat orders reconcile across history pages, public counts and 15 budgets',async()=>{
  const market=marketplace(await start());
  const {api}=market;
  const buyer=await market.member('Agency');
  const sites=[];
  const orders=[];
  for (let i=0;i<5;i++) {
    const owner=await market.member('Publisher');
    const pair={owner,site:await market.publish(owner)};
    sites.push(pair);
    orders.push(await completed(market,buyer,pair,false,i));
  }
  const first=await api(history,buyer.token);
  assert.equal(first.data.length,5);
  assert.equal(first.next_before,null);
  for (const [i,pair] of sites.entries()) {
    orders.push(await completed(market,buyer,pair,true,i));
    orders.push(await cancel(api,buyer,pair));
  }
  buyer.token=await login(api,buyer.username);
  const pages=[];
  let before;
  for (let page=0;page<3;page++) {
    const result=await api(history+'?role=advertiser'+(before?'&before='+before:''),buyer.token);
    assert.equal(result.status,200);
    assert.equal(result.data.length,5);
    pages.push(...result.data);
    before=result.next_before;
    assert.equal(before,page===2 ? null : pages.at(-1).id);
  }
  assert.deepEqual(pages.map(r=>r.id),orders.map(o=>o.id).reverse());
  assert.deepEqual(pages.slice(-5),first.data);
  for (const query of ['before=0','before=-5','before=2147483648','before=1&id=1','before=2.5']) {
    await check(api(history+'?'+query,buyer.token),400);
  }
  const [incoming]=await check(api('campaigns/requests?box=incoming',await login(api,sites[0].owner.username)));
  const advertiser=incoming.advertiser_reputation;
  assert.deepEqual(advertiser.facts,{material:8,material_total:10,decision:15,decision_total:20,failures:0});
  assert.equal(advertiser.rating,3.22);
  assert.equal(advertiser.count,9);
  reconcile(pages,advertiser,['material','decision']);
  for (const [index,{owner,site}] of sites.entries()) {
    const rows=await check(api(history+'?role=publisher',await login(api,owner.username)));
    assert.equal(rows.length,3);
    const [listed]=await check(api('platforms/search?ids='+site.id));
    const {reputation}=listed;
    assert.equal(reputation.rating,index===4?4:4.5);
    assert.equal(reputation.owner_rating,index===4?5:4);
    assert.deepEqual(reputation.facts,{proof:[2,3].includes(index)?1:2,proof_total:2,
      completed:2,completed_total:2,failures:0});
    reconcile(rows,reputation,['proof','completed']);
    assert.doesNotMatch(JSON.stringify(reputation),/booking_id|material_sent|response_events|accepted_amount|Private/);
  }
  const drafts=await check(api('campaigns/drafts',buyer.token));
  assert.equal(drafts.length,15);
  for (const item of orders) {
    const draft=drafts.find(d=>d.id===item.campaignId);
    const event=pages.find(e=>e.id===item.id);
    assert.equal(draft.budget_total,'100.00');
    assert.equal(draft.accepted_total,event.accepted);
    assert.equal(draft.reserved_total,'0.00');
    assert.equal(draft.budget_remaining,event.state==='cancelled'?'100.00':'59.75');
  }
  assert.equal(pages.filter(i=>i.state==='cancelled').length,5);
  assert.equal(pages.filter(i=>i.state==='fulfilled').length,10);
});
