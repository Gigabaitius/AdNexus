const assert = require('node:assert/strict');
const { database } = require('./app');
const { password } = require('./marketplace');
const money = cents => (cents/100).toFixed(2);

async function login(api,username) {
  const session = await api('users/login',null,{usernameOrEmail:username,password});
  assert.equal(session.status,200);
  return session.accessToken;
}

async function check(request, status=200) {
  const result = await request;
  assert.equal(result.status,status,result.message || result.error);
  return result.data;
}

async function once(request, success) {
  const results = await Promise.all([request(),request()]);
  assert.deepEqual(results.map(r=>r.status).sort(),[success,409]);
  return results.find(r=>r.status===success).data;
}

async function read(api,path,user) {
  const result = await api(path,user.token);
  assert.equal(result.status,200,path);
  return result.data;
}

// Shuffle six invalid actions per booking, mixing three clients at a time.
// The case number reproduces the order of requests, not the database scheduling.
async function rejectInvalidActions(group,api,outsider,seed) {
  const before = await group.summary();
  const commands = [];
  for (const item of group.items) {
    const {buyer,owner,report,dispute,feedback,path,id} = item;
    const add = (name,status,send) => commands.push({name,status,send,id});
    add('replay booking',409,item.confirm);
    add('premature review',404,()=>api(feedback,buyer.token,{score:5,owner_score:5,body:'Already delivered'}));
    add('unrelated dispute',404,()=>api(dispute,outsider.token,{action:'open',case_id:null,note:'Wrong booking'}));
    add('absent change',409,()=>api(path+'/decision',owner.token,{change_id:2147483647,decision:'approved'}));
    add('impossible totals',400,()=>api(report,owner.token,
      {publication_id:id,previous_id:null,impressions:0,clicks:1,conversions:0}));
    add('unrelated cancellation',404,()=>api(path+'/changes',outsider.token,{kind:'cancel',previous_id:null}));
  }
  let state = seed;
  for (let i=commands.length-1;i>0;i--) {
    state = (Math.imul(state,1664525)+1013904223) >>> 0;
    const j = Math.floor(state*(i+1)/4294967296);
    [commands[i],commands[j]] = [commands[j],commands[i]];
  }
  for (let i=0;i<commands.length;i+=3) {
    const batch = commands.slice(i,i+3);
    const results = await Promise.all(batch.map(command=>command.send()));
    batch.forEach(({name,status,id},index)=>{
      assert.equal(results[index].status,status,`seed ${seed}, command ${i+index}, booking ${id}: ${name}`);
    });
  }
  assert.deepEqual(await group.summary(),before);
}

// Never derive the expected balance from the server's own totals. Inspect
// both roles and every placement again after closing the campaign twice.
async function reconcile(group, expected, api, closed=false) {
  const {items,summary,id,buyer,budget} = group;
  const draft = await summary();
  assert.equal(draft.budget_total,money(budget));
  const charged = expected.reduce((sum,[,amount])=>sum+amount,0);
  assert.equal(draft.booked_total,money(charged));
  assert.equal(draft.accepted_total,money(charged));
  assert.equal(draft.reserved_total,'0.00');
  assert.equal(draft.budget_remaining,money(budget-charged));
  assert.equal(Boolean(draft.settled_at),closed);
  assert.equal(draft.can_close,!closed);
  assert.deepEqual(draft.placements.map(p=>[p.id,p.state,p.amount]),
    expected.map(([state,cents],i)=>[items[i].id,state,cents/100]));
  const rows = await database.all(`SELECT booking_id,state,accepted_amount::numeric(12,2) AS amount
    FROM booking_settlement WHERE campaign_id=$1 ORDER BY booking_id`,[id]);
  assert.deepEqual(rows,expected.map(([state,cents],i)=>({booking_id:items[i].id,state,amount:money(cents)})));
  for (const [i,item] of items.entries()) {
    const [state,cents] = expected[i];
    const facts = await database.all('SELECT fulfilled,publisher_failure FROM placement_facts WHERE booking_id=$1',[item.id]);
    assert.deepEqual(facts,state==='cancelled'?[]:[{fulfilled:state==='fulfilled',publisher_failure:state==='failed'}]);
    for (const user of [buyer,item.owner]) {
      const [card] = await read(api,'campaigns/bookings?id='+item.id,user);
      assert.equal(card.id,item.id);
      assert.equal(card.settlement_status,state);
      assert.notEqual(card.accepted_amount,null);
      assert.equal(Number(card.accepted_amount),cents/100);
      assert.equal(card.feedback_enabled,cents>0 && !!item.publication);
      assert.equal(card.budget_remaining,user===buyer?draft.budget_remaining:null);
      const record = await read(api,item.dispute,user);
      assert.equal(record.state,state);
      assert.notEqual(record.accepted_amount,null);
      assert.equal(Number(record.accepted_amount),cents/100);
    }
  }
  const results = await api('campaigns/drafts/'+id+'/results',buyer.token);
  // A ruling settles the price without certifying a publisher's unapproved metrics.
  const reports = items.filter((item,i)=>item.metrics && expected[i][2]!=='ruling');
  assert.equal(results.status,200);
  assert.deepEqual(results.data.map(r=>r.booking_id).sort(),reports.map(r=>r.id).sort());
  for (const key of ['impressions','clicks','conversions']) {
    const sum = reports.reduce((n,item)=>n+item.metrics[key],0);
    assert.equal(results.totals[key],sum);
    assert.equal(draft.results?.[key] ?? 0,sum);
  }
  return draft;
}

module.exports = { login, check, once, rejectInvalidActions, reconcile };
