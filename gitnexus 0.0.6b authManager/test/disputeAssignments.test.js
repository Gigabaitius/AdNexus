const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, password } = require('../testing/marketplace');
const { confirmedPlacement } = require('../testing/reports');
const { sweep } = require('../backend/services/campaign/settlement');

const base = 'campaigns/settlement/';
const desk = base + 'attention';
let market, api, admin;
before(async () => {
  market = marketplace(await start());
  api = market.api;
  admin = (await api('users/login',null,{usernameOrEmail:'DemoAdmin',password})).accessToken;
});
after(stop);

async function fixture(t) {
  const buyer = await market.member('Buyer');
  const owner = await market.member('Owner');
  const item = await confirmedPlacement(database, market, buyer, owner);
  const open = async (action='open', case_id=null) => {
    const result = await api(base+item.id,buyer.token,{action,case_id,note:'Private evidence'});
    assert.equal(result.status,201,result.message);
    return result.data.id;
  };
  const id = await open();
  const accounts = [];
  const role = async (user,field='is_moderator',value=1) => {
    accounts.push(user.id);
    await database.run(`UPDATE users SET ${field}=$2 WHERE id=$1`,[user.id,value]);
  };
  const reviewer = async () => {
    const user = await market.member('Reviewer');
    await role(user);
    return user;
  };
  const decide = (case_id, token=admin) => api(base+'reviews/'+item.id, token,
    {case_id,outcome:'partial',delivery_basis:{method:'other',source:'Accepted campaign metrics'},amount:13,fault:'publisher',note:'Verified partial delivery'});
  const move = (case_id, revision=0, token=admin) => api(desk+'/'+item.id,token,{case_id,revision});
  const current = async () => (await api(desk,admin)).data.find(row=>row.booking_id===item.id);
  const due = (caseId,days) => database.run('UPDATE booking_disputes SET due_on=$2 WHERE id=$1',[caseId,day(days)]);
  const record = () => database.get('SELECT * FROM booking_settlement WHERE booking_id=$1',[item.id]);
  t.after(async () => {
    await database.run("UPDATE users SET is_moderator=0, is_admin=0 WHERE id=ANY($1::int[])",[accounts]);
  });
  return {buyer,owner,item,id,role,reviewer,decide,move,open,current,due,record};
}

test('even an admin participating in a booking cannot see or transfer it, and today is inclusive UTC', async t => {
  const {buyer,owner,id,item,role,reviewer,move,current,due,decide} = await fixture(t);
  const other = await reviewer();
  for (const token of [other.token,buyer.token]) {
    assert.equal((await api(desk,token)).status,403);
    assert.equal((await move(id,0,token)).status,403);
  }
  await due(id,0);
  assert.equal(await current(),undefined);
  assert.equal((await move(id)).status,409);
  await due(id,-1);
  for (const user of [buyer,owner]) {
    await role(user,'is_admin');
    const page = await api(desk,user.token);
    assert.equal(page.status,200);
    assert.equal(page.counts.total,0);
    assert.equal((await move(id,0,user.token)).status,404);
  }
  const row = await current();
  assert.equal(row.status,'assigned');
  assert.equal(row.overdue,true);
  assert.equal(row.can_assign,true);
  for (const key of ['evidence','reason','title','assigned_to','username','accepted_amount']) assert.equal(key in row,false);
  for (const query of ['?page=0','?page=1000001','?filter=other']) assert.equal((await api(desk+query,admin)).status,400);
  for (const input of [{},{case_id:id,revision:-1},{case_id:id,revision:0.1},{case_id:0,revision:0},
    {case_id:id,revision:0,assigned_to:other.id}]) assert.equal((await api(desk+'/'+item.id,admin,input)).status,400);
  assert.equal((await decide(id)).status,200);
});

test('two administrators acting on the same overdue case commit one handoff, with no change to deadline or reserve', async t => {
  const {id,item,due,reviewer,move,record,current,decide,buyer,role} = await fixture(t);
  await due(id,-1);
  assert.equal((await current()).can_assign,false);
  assert.equal((await move(id)).status,409);
  const other = await reviewer();
  const row = await current();
  const second = await market.member('Admin');
  await role(second,'is_admin');
  const results = await Promise.all([move(id,row.revision),move(id,row.revision,second.token)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const state = await record();
  assert.equal(state.assigned_to,other.id);
  assert.equal(state.accepted_amount,null);
  assert.equal(state.fault,null);
  assert.equal((await current()).due_on,day(-1));
  await role(second,'is_admin',0);
  assert.equal((await current()).can_assign,false);
  const draft = (await api('campaigns/drafts',buyer.token)).data.find(d=>d.id===item.campaignId);
  assert.equal(draft.budget_remaining,'59.75');
  const history = await database.all('SELECT * FROM dispute_assignments WHERE case_id=$1',[id]);
  assert.equal(history.length,1);
  assert.equal(history[0].reviewer_id,other.id);
  assert.ok([history[0].previous_id,second.id].includes(history[0].changed_by));
  const alerts = await database.all("SELECT id FROM notifications WHERE user_id=$1 AND type='dispute_assigned'",[other.id]);
  assert.equal(alerts.length,1);
  assert.equal((await decide(id)).status,404);
  assert.equal((await decide(id,other.token)).status,200);
  assert.equal(await current(),undefined);
  assert.equal((await move(id)).status,409);
});

test('an unassigned appeal excludes both parties and the original reviewer even after a role change', async t => {
  const {buyer,owner,item,id,role,open,decide,current,move,reviewer,record} = await fixture(t);
  assert.equal((await decide(id)).status,200);
  const appeal = await open('appeal',id);
  await role(buyer);
  await role(owner);
  const queue = await api(desk+'?filter=unassigned',admin);
  assert.deepEqual(queue.counts,{total:1,overdue:0,unassigned:1});
  assert.equal(queue.data[0].status,'unassigned');
  assert.equal(queue.data[0].can_assign,false);
  assert.equal((await move(appeal)).status,409);
  assert.equal((await api(base+'reviews/'+item.id,admin)).status,404);
  const first = await reviewer();
  assert.equal((await current()).can_assign,true);
  assert.equal((await move(id)).status,409);
  assert.equal((await move(appeal)).status,200);
  assert.equal((await record()).assigned_to,first.id);
  assert.equal(await current(),undefined);
  await role(first,'is_moderator',0);
  const unavailable = await current();
  assert.equal(unavailable.status,'unavailable');
  assert.equal(unavailable.can_assign,false);
  const replacement = await reviewer();
  await Promise.all([sweep(),move(appeal,unavailable.revision)]);
  assert.equal((await record()).assigned_to,replacement.id);
  assert.equal((await record()).accepted_amount,null);
  assert.equal((await move(appeal,unavailable.revision)).status,409);
  assert.equal((await decide(appeal,first.token)).status,403);
  assert.equal((await decide(appeal,replacement.token)).status,200);
  assert.equal((await record()).state,'partial');
});

test('a concurrent ruling or transfer wins exclusively, and the losing action cannot overwrite it', async t => {
  const {id,reviewer,decide,move,due,record} = await fixture(t);
  await due(id,-2);
  const next = await reviewer();
  const [ruling,transfer] = await Promise.all([decide(id),move(id)]);
  const row = await record();
  if (ruling.status===200) {
    assert.equal(transfer.status,409);
    assert.equal(row.state,'appealable');
  } else {
    assert.equal(ruling.status,404);
    assert.equal(transfer.status,200);
    assert.equal(row.assigned_to,next.id);
    assert.equal(row.state,'disputed');
    assert.equal((await decide(id,next.token)).status,200);
  }
});

test('a reviewer who gets a case back cannot rule using a form from their earlier assignment', async t => {
  const {item,id,role,reviewer,move,due,record,decide,current} = await fixture(t);
  const other = await reviewer();
  await due(id,-1);
  const path = base+'reviews/'+item.id;
  const before = (await api(path,admin)).data;
  assert.equal((await move(id)).status,200);
  await role(other,'is_moderator',0);
  await sweep();
  assert.equal((await record()).state,'disputed');
  assert.equal((await decide(id)).status,409);
  assert.equal((await move(id,0)).status,409);
  const fresh = (await api(path,admin)).data;
  assert.equal(before.revision,0);
  assert.ok(fresh.revision > before.revision);
  assert.ok((await current()).revision > 0);
  const submit = revision => api(path,admin,{case_id:id,revision,
    outcome:'partial',delivery_basis:{method:'other',source:'Accepted campaign metrics'},amount:13,fault:'publisher',note:'Checked after return'});
  assert.equal((await submit(before.revision)).status,409);
  assert.equal((await record()).accepted_amount,null);
  assert.equal((await submit(fresh.revision)).status,200);
});

test('a late statement invalidates an appeal ruling, even when it arrives concurrently', async t => {
  const {item,id,reviewer,owner,buyer,decide,open,record} = await fixture(t);
  const second = await reviewer();
  assert.equal((await decide(id)).status,200);
  const appeal = await open('appeal',id);
  const path = base+'reviews/'+item.id;
  const read = async () => (await api(path,second.token)).data;
  const statement = who => api(base+item.id,who.token,
    {case_id:appeal,action:'statement',note:'New supporting records'});
  const resolve = revision => api(path,second.token,{case_id:appeal,revision,
    outcome:'failed',amount:0,fault:'publisher',note:'No placement confirmed'});
  const initial = await read();
  assert.equal((await statement(owner)).status,201);
  assert.equal((await resolve(initial.revision)).status,409);
  assert.equal((await decide(appeal,second.token)).status,409);
  assert.equal((await record()).state,'appeal');
  const updated = await read();
  assert.equal(updated.cases.at(-1).statements.length,1);
  const [argument,ruling] = await Promise.all([statement(buyer),resolve(updated.revision)]);
  if (argument.status === 201) {
    assert.equal(ruling.status,409);
    const fresh = await read();
    assert.equal(fresh.cases.at(-1).statements.length,2);
    assert.equal((await resolve(fresh.revision)).status,200);
  } else {
    assert.equal(argument.status,409);
    assert.equal(ruling.status,200);
  }
  // The reviewer loses access on resolution, regardless of which write won.
  // Both participants retain the final case and exactly the accepted statements.
  assert.equal((await api(path,second.token)).status,404);
  assert.equal((await statement(buyer)).status,409);
  for (const actor of [buyer,owner]) {
    const final = await api(base+item.id,actor.token);
    assert.equal(final.status,200);
    assert.equal(final.data.state,'failed');
    const last = final.data.cases.at(-1);
    assert.equal(last.id,appeal);
    assert.deepEqual(last.statements.map(s=>s.role).sort(),
      argument.status===201 ? ['advertiser','publisher'] : ['publisher']);
  }
  assert.equal((await record()).state,'failed');
});
