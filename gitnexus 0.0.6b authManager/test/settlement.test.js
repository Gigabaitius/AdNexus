const { login } = require('../testing/pilotChecks');
const { priceApproval } = require('../testing/reports');
const { before, after, beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, password } = require('../testing/marketplace');
const { confirmedPlacement } = require('../testing/reports');
const { reserve } = require('../testing/reservations');
const { approvedBooking, setWindow } = require('../testing/publications');
const { sweep } = require('../backend/services/campaign/settlement');

let market, api, buyer, host, other, admin;
before(async () => {
  market = marketplace(await start());
  api = market.api;
  other = await market.member('Other');
});
beforeEach(async () => {
  // A slow run can outlast the access token from the first placement.
  admin = await login(api, 'DemoAdmin');
  buyer = await market.member('Buyer');
  host = await market.member('Host');
});
after(stop);

const root = 'campaigns/settlement/';
const route = item => 'campaigns/bookings/' + item.id;
const create = () => confirmedPlacement(database, market, buyer, host);
const book = async () => reserve(api, buyer, host, await market.publish(host));
const details = async item => (await api(root + item.id, buyer.token)).data;
const campaign = async item => (await api('campaigns/drafts', buyer.token)).data.find(d => d.id === item.campaignId);
const close = item => api(root + 'campaigns/' + item.campaignId + '/close', buyer.token, {});
const submit = (item, overrides = {}) => api(route(item) + '/report', host.token, {
  publication_id: item.publicationId, previous_id: null, impressions: 1200, clicks: 30, conversions: 5,
  source: 'Publisher statistics, campaign segment', ...overrides
});
const accept = (item, id, amount) => api(route(item) + '/report/review', buyer.token,
  { submission_id: id, decision: 'confirmed', ...priceApproval(amount) });
const dispute = (item, action = 'open', case_id = null, user = buyer) =>
  api(root + item.id, user.token, { action, case_id, note: 'Evidence for ' + action });
const rule = (item, case_id, input = {}, token = admin) => api(root + 'reviews/' + item.id, token,
  { case_id, outcome: 'partial', amount: 12.35,
    delivery_basis:input.outcome && input.outcome!=='partial' ? undefined : {method:'other',source:'Publisher statistics'}, fault: 'publisher', note: 'Only the first placement was live.', ...input });
const expire = async id => database.run("UPDATE booking_disputes SET appeal_until=$2 WHERE id=$1", [id,day(-1)]);

test('the first publication confirmation cannot close a multi-day placement or unlock an early report', async () => {
  const item = await create();
  await setWindow(database, item, -1, 2);
  const read = await api(route(item) + '/report', buyer.token);
  assert.equal(read.report_status, 'awaiting_end');
  assert.equal(read.report_from, day(3));
  assert.equal((await submit(item)).status, 409);
  await setWindow(database, item, -3, 0);
  assert.equal((await submit(item)).status, 409);
  assert.equal((await close(item)).status, 409);
  await setWindow(database, item, -4, -1);
  assert.equal((await submit(item, { source: '  ' })).status, 400);
  assert.equal((await submit(item, { proposed_amount: 41 })).status, 409);
  assert.equal((await submit(item, { proposed_amount: 15 })).status, 409);
  const sent = await submit(item, { proposed_amount: 15.75, note: 'Only two days' });
  assert.equal(sent.status, 201);
  assert.equal((await accept(item,sent.data.id)).status,409);
  const [record] = (await api(route(item) + '/report', buyer.token)).data;
  assert.equal(record.proposed_amount, 15.75);
  assert.equal(record.source, 'Publisher statistics, campaign segment');
  assert.equal((await campaign(item)).budget_remaining, '59.75');
  const results = await Promise.all([accept(item, sent.data.id,15.75), accept(item, sent.data.id,15.75)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200,409]);
  assert.equal((await campaign(item)).budget_remaining, '84.25');
  const resultsPage = await api('campaigns/drafts/' + item.campaignId + '/results', buyer.token);
  assert.deepEqual([resultsPage.data[0].accepted_amount, resultsPage.data[0].agreed_price], ['15.75', '40.25']);
  assert.equal((await details(item)).state, 'partial');
  assert.equal((await dispute(item)).status, 409);
  assert.equal((await close(item)).status, 200);
  assert.equal((await close(item)).status, 409);
  const final = await campaign(item);
  assert.ok(final.settled_at);
  assert.equal(final.placements[0].amount, 15.75);
  assert.equal(final.can_close, false);
});

test('a report dispute freezes acceptance and retains all evidence and statements until a final ruling', async () => {
  const item = await create();
  const report = await submit(item);
  assert.equal((await api(root + item.id, other.token)).status, 404);
  assert.equal((await dispute(item, 'open', null, other)).status, 404);
  const opening = await dispute(item);
  assert.equal(opening.status, 201, opening.message);
  const id = opening.data.id;
  assert.equal((await dispute(item)).status, 409);
  assert.equal((await accept(item, report.data.id)).status, 409);
  assert.equal((await rule(item,id,{},host.token)).status, 403);
  const before = (await api(root + 'reviews/' + item.id, admin)).data;
  assert.equal((await dispute(item,'statement',id,host)).status, 201);
  assert.equal((await dispute(item,'statement',id,host)).status, 409);
  const review = (await api(root + 'reviews/' + item.id, admin)).data;
  assert.equal(review.cases[0].statements[0].role, 'publisher');
  assert.equal(review.evidence.publications[0].creative_version, 1);
  assert.equal(review.evidence.ads[0].status, 'approved');
  assert.equal(review.evidence.reports[0].id, report.data.id);
  assert.equal(review.evidence.terms.agreed_price, 40.25);
  assert.equal(review.assignment_revision,before.assignment_revision);
  assert.notEqual(review.revision,before.revision);
  assert.equal((await rule(item,id,{revision:before.revision})).status,409);
  assert.equal((await rule(item,id)).status,409); // Old clients must refresh too.
  const revision = review.revision;
  assert.equal((await rule(item,id,{revision,amount:42})).status, 400);
  const decisions = await Promise.all([rule(item,id,{revision}),rule(item,id,{revision})]);
  assert.deepEqual(decisions.map(r => r.status).sort(), [200,409]);
  assert.equal((await details(item)).state, 'appealable');
  assert.equal((await campaign(item)).budget_remaining, '59.75');
  assert.equal((await close(item)).status, 409);
  await expire(id);
  assert.equal((await dispute(item,'appeal',id)).status, 409);
  assert.equal((await details(item)).state, 'partial');
  assert.equal((await campaign(item)).budget_remaining, '87.65');
  assert.equal((await close(item)).status, 200);
});

test('a late advertiser response escalates once without inferring blame', async () => {
  const item = await create();
  const report = await submit(item);
  await database.run("UPDATE booking_reports SET submitted_at=now()-interval '5 days' WHERE id=$1",[report.data.id]);
  assert.equal((await accept(item,report.data.id)).status,409);
  await Promise.all([sweep(),sweep()]);
  const review = await details(item);
  assert.equal(review.state,'disputed');
  assert.equal(review.cases.length,1);
  assert.equal(review.cases[0].opened_by,'system');
  assert.match(review.cases[0].reason,/review_report/);
  assert.equal(review.cases[0].fault,null);
  assert.equal(review.due_on,day(3));
  assert.equal((await campaign(item)).budget_remaining,'59.75');
});

test('missing publication can fail without a finding of fault and releases the reserve after appeal time', async () => {
  const item = await book();
  await setWindow(database,item,-10,-9);
  await sweep();
  const current = await details(item);
  assert.match(current.cases[0].reason,/missing_proof/);
  assert.equal((await rule(item,current.case_id,{outcome:'failed',amount:0,fault:'unknown'})).status,200);
  await expire(current.case_id);
  const done = await campaign(item);
  assert.equal(done.placements[0].state,'failed');
  assert.equal(done.budget_remaining,'100.00');
  assert.equal(done.can_close,true);
});

test('a dispute before placement blocks cancellation, ad edits and premature full acceptance', async () => {
  const item = await book();
  const opened = await dispute(item,'open',null,host);
  assert.equal(opened.status,201);
  assert.equal((await api(route(item) + '/changes', buyer.token, { kind:'cancel', previous_id:null })).status,409);
  assert.equal((await api(route(item) + '/creative', buyer.token,
    { action:'draft', revision:0, headline:'Private draft' },'PUT')).status,409);
  assert.equal((await rule(item,opened.data.id,{ outcome:'fulfilled',amount:40.25,fault:'none' })).status,400);
  assert.equal((await campaign(item)).budget_remaining,'59.75');
});

test('a concurrent final confirmation and dispute have a single winner', async () => {
  const item = await create();
  const sent = await submit(item);
  const [accepted,opened] = await Promise.all([accept(item,sent.data.id),dispute(item)]);
  assert.equal([accepted,opened].filter(r=>r.status===409).length,1);
  const result = await details(item);
  assert.equal(result.state,accepted.status===200 ? 'fulfilled' : 'disputed');
  assert.equal((await campaign(item)).can_close,accepted.status===200);
});

const journal = async (item, user = buyer) => (await api(route(item) + '/publication', user.token)).data;
async function timeEvidence(item) {
  await database.run(`UPDATE booking_creatives SET submitted_at=now()-interval '3 days',
    reviewed_at=$2 WHERE booking_id=$1`, [item.id,day(-1)+'T10:00:00Z']);
  return { publication_id:item.publicationId, published_at:day(-1)+'T12:15:23Z',
    verified:true, source:'Public timestamp on the original post' };
}

test('only an assigned reviewer can verify the current public post within the approved interval', async () => {
  const item = await create();
  const otherItem = await create();
  const time = await timeEvidence(item);
  assert.equal((await api(root+item.id,host.token,{
    action:'open',case_id:null,note:'Already published',publication_time:time
  })).status,400);
  const id = (await dispute(item)).data.id;
  const decide = fields => rule(item,id,{publication_time:{...time,...fields}});
  assert.equal((await rule(item,id,{publication_time:time},buyer.token)).status,403);
  for (const fields of [
    {publication_id:otherItem.publicationId}, {publication_id:String(item.publicationId)},
    {verified:false}, {verified:'true'}, {source:'  '}, {source:'a'.repeat(501)}, {unexpected:true},
    {published_at:day(-1)+'T09:59:59Z'}, {published_at:day(1)+'T00:00:00Z'},
    {published_at:'2025-02-29T12:00:00Z'}, {published_at:day(-1)+'T12:15:23+03:00'}
  ]) assert.equal((await decide(fields)).status,400,JSON.stringify(fields));
  assert.equal((await details(item)).cases[0].publication_time,null);
  assert.equal((await decide({published_at:day(-1)+'T10:00:00Z'})).status,200);
  assert.equal((await journal(item))[0].published_at,null);
  await expire(id);
  for (const person of [buyer,host]) {
    const [post] = await journal(item,person);
    assert.equal(new Date(post.published_at).toISOString(),day(-1)+'T10:00:00.000Z');
    assert.equal(post.publication_source,time.source);
    assert.ok(Date.parse(post.published_at)<Date.parse(post.submitted_at));
    assert.ok(Date.parse(post.submitted_at)<=Date.parse(post.reviewed_at));
  }
  assert.equal((await api(route(item)+'/publication',other.token)).status,404);
});

test('a corrected link has its own proof deadline and cannot transfer a verified time to the old link', async () => {
  const item = await approvedBooking(market,buyer,host);
  await setWindow(database,item);
  const path = route(item)+'/publication';
  const send = previous_id => api(path,host.token,{previous_id,creative_version:1,
    publication_url:'https://example.com/'+(previous_id?'corrected':'first')});
  const old = (await send(null)).data.id;
  assert.equal((await api(path+'/review',buyer.token,{
    submission_id:old,decision:'changes_requested',comment:'Use a direct link'
  })).status,200);
  const current = (await send(old)).data.id;
  assert.equal((await api(path+'/review',buyer.token,{submission_id:current,decision:'confirmed'})).status,200);
  await setWindow(database,item,-5,-1);
  await database.run(`UPDATE booking_creatives SET submitted_at=now()-interval '6 days',
    reviewed_at=now()-interval '6 days' WHERE booking_id=$1`,[item.id]);
  await database.run(`UPDATE booking_publications SET submitted_at=$2,reviewed_at=$2 WHERE id=$1`,
    [old,day(-5)+'T14:00:00Z']);
  await database.run(`UPDATE booking_publications SET submitted_at=$2,reviewed_at=$2 WHERE id=$1`,
    [current,day(-4)+'T00:00:00Z']);
  const id = (await dispute(item)).data.id;
  const decide = publication_id => rule(item,id,{fault:'none',outcome:'fulfilled',amount:40.25,
    publication_time:{publication_id,verified:true,published_at:day(-5)+'T12:15:23Z',source:'Original post header'}});
  assert.equal((await decide(old)).status,400);
  assert.equal((await decide(current)).status,200);
  await expire(id);
  const [latest,prior] = await journal(item);
  assert.equal(new Date(latest.published_at).toISOString(),day(-5)+'T12:15:23.000Z');
  assert.equal(prior.published_at,null);
  assert.equal(prior.status,'changes_requested');
  const facts = await database.get(`SELECT fulfilled,on_time_proof,decision_count::int,timely_decisions::int
    FROM placement_facts WHERE booking_id=$1`,[item.id]);
  assert.deepEqual(facts,{fulfilled:true,on_time_proof:false,decision_count:2,timely_decisions:2});
});

test('a private reference stays unverified even when it identifies a confirmed ad', async () => {
  const item = await approvedBooking(market,buyer,host,false,{allowReference:true});
  await setWindow(database,item);
  const path = route(item)+'/publication';
  const sent = await api(path,host.token,{previous_id:null,creative_version:1,evidence_reference:'Post 40'});
  item.publicationId = sent.data.id;
  assert.equal((await api(path+'/review',buyer.token,{submission_id:item.publicationId,decision:'confirmed'})).status,200);
  await setWindow(database,item,-1);
  const publication_time = await timeEvidence(item);
  const id = (await dispute(item)).data.id;
  assert.equal((await rule(item,id,{publication_time})).status,400);
  assert.equal((await rule(item,id)).status,200);
  await expire(id);
  assert.equal((await journal(item))[0].published_at,null);
});

test('appeal preserves the original verdict and requires a different independent reviewer', async t => {
  const item = await create();
  const publication_time = await timeEvidence(item);
  const first = await dispute(item);
  assert.equal((await rule(item,first.data.id,{publication_time})).status,200);
  assert.equal((await journal(item))[0].published_at,null);
  const split = async () => {
    const d = await campaign(item);
    return [d.accepted_total, d.reserved_total, d.budget_remaining, d.results];
  };
  assert.deepEqual(await split(), ['0.00', '40.25', '59.75', null]);
  const second = await dispute(item,'appeal',first.data.id,host);
  assert.deepEqual(await split(), ['0.00', '40.25', '59.75', null]);
  assert.equal(second.status,201);
  assert.equal((await rule(item,second.data.id)).status,404);
  assert.equal((await campaign(item)).budget_remaining,'59.75');
  const reviewer = await market.member('Reviewer');
  await database.run('UPDATE users SET is_moderator=1 WHERE id=$1',[reviewer.id]);
  // Restore the reviewer pool before another test exercises assignment by workload.
  t.after(() => database.run('UPDATE users SET is_moderator=0 WHERE id=$1',[reviewer.id]));
  const token = (await api('users/login',null,{usernameOrEmail:reviewer.username,password})).accessToken;
  await sweep();
  const revised = await rule(item,second.data.id,{amount:21.10},token);
  assert.equal(revised.status,200,revised.message);
  const final = await details(item);
  assert.deepEqual(final.cases.map(c=>c.amount),[12.35,21.10]);
  assert.equal(final.cases[0].publication_time.source,publication_time.source);
  assert.equal(final.cases[1].publication_time,null);
  const publisher = (await api(root+item.id,host.token)).data;
  assert.deepEqual(publisher.cases,final.cases);
  assert.equal(Number(publisher.accepted_amount),21.10);
  for (const user of [buyer,host]) {
    const [entry] = await journal(item,user);
    assert.equal(entry.published_at,null);
    assert.equal(entry.publication_source,null);
  }
  assert.equal(final.state,'partial');
  assert.deepEqual(await split(), ['21.10', '0.00', '78.90', null]);
  assert.equal((await dispute(item,'appeal',second.data.id)).status,409);
  assert.equal((await close(item)).status,200);
});

test('mutual cancellation is terminal and does not leave a second path to a refund', async () => {
  const item = await book();
  const change = await api(route(item) + '/changes', buyer.token, { kind:'cancel', previous_id:null });
  const result = await api(route(item) + '/decision', host.token, { change_id:change.data.id, decision:'approved' });
  assert.equal(result.status,200);
  const closed = await details(item);
  assert.equal(closed.state,'cancelled');
  assert.equal(Number(closed.accepted_amount),0);
  assert.equal((await campaign(item)).budget_remaining,'100.00');
  assert.equal((await dispute(item)).status,404);
  assert.equal((await close(item)).status,200);
});

test('a live issue blocks final acceptance until the author confirms resolution', async () => {
  const item = await create();
  const report = await submit(item);
  const path = 'campaigns/execution/' + item.id;
  const post = async kind => {
    const { publication_id, previous_id, start_date } = await api(path,buyer.token);
    return api(path,buyer.token,{ publication_id, previous_id, start_date, kind, note:'Check ad position' });
  };
  assert.equal((await post('issue')).status,201);
  assert.equal((await accept(item,report.data.id)).status,409);
  assert.equal((await post('resolved')).status,201);
  // A tab opened before the incident cannot silently accept the new history.
  assert.equal((await accept(item,report.data.id)).status,409);
  const review = route(item)+'/report';
  const event_id = (await api(review,buyer.token)).incident.event_id;
  assert.equal((await api(review+'/review',buyer.token,{submission_id:report.data.id,
    decision:'confirmed',...priceApproval(40.25,event_id)})).status,200);
  assert.equal((await details(item)).state,'fulfilled');
  assert.equal((await post('issue')).status,409);
});

test('overdue decision generates a single warning and never assigns fault automatically', async () => {
  const item = await create();
  const result = await dispute(item);
  await database.run('UPDATE booking_disputes SET due_on=$2 WHERE id=$1',[result.data.id,day(-1)]);
  await Promise.all([sweep(),sweep()]);
  const review = await details(item);
  assert.equal(review.overdue,true);
  assert.equal(review.cases[0].outcome,null);
  assert.equal(review.cases[0].fault,null);
  const notices = await database.all("SELECT id FROM notifications WHERE title LIKE 'Review overdue%' AND user_id=$1",[buyer.id]);
  assert.equal(notices.length,1);
  assert.equal((await campaign(item)).budget_remaining,'59.75');
});

test('custom response, correction and appeal windows use the terms accepted by both parties', async () => {
  const item = await confirmedPlacement(database, market, buyer, host,
    { responseDays: 2, correctionDays: 4, disputeDays: 9 });
  assert.equal((await details(item)).due_on, day(2));
  const report = await submit(item);
  assert.equal((await details(item)).due_on, day(2));
  const revised = await api(route(item) + '/report/review', buyer.token,
    { submission_id: report.data.id, decision:'changes_requested', comment:'Include the last day' });
  assert.equal(revised.status,200);
  assert.equal((await details(item)).due_on,day(4));
  const opened = await dispute(item);
  assert.equal((await details(item)).due_on,day(2));
  assert.equal((await rule(item,opened.data.id)).status,200);
  assert.equal((await details(item)).due_on,day(9));
});

test('released balance can fund another booking but closing a campaign prevents new requests', async () => {
  const item = await confirmedPlacement(database,market,buyer,host,{ budget:55 });
  const result = await submit(item,{ proposed_amount:10, note:'First hours only' });
  assert.equal((await accept(item,result.data.id,10)).status,200);
  const next = await reserve(api,buyer,host,await market.publish(host),7,1,'native',{campaignId:item.campaignId});
  assert.equal((await campaign(item)).budget_remaining,'4.75');
  assert.equal((await close(item)).status,409);
  const cancel = await api(route(next) + '/changes',buyer.token,{kind:'cancel',previous_id:null});
  const done = await api(route(next) + '/decision',host.token,{change_id:cancel.data.id,decision:'approved'});
  assert.equal(done.status,200);
  assert.equal((await close(item)).status,200);
  const site = await market.publish(host);
  const pricing = (await api('platforms/search?ids=' + site.id)).data[0].pricing;
  const fresh = await api('campaigns/requests',buyer.token,{campaignId:item.campaignId,object_version:1,
    platforms:[{id:site.id,format:'native',...pricing}]});
  assert.equal(fresh.status,404);
  assert.equal((await campaign(item)).budget_remaining,'45.00');
});

test('revoking the assigned appeal reviewer keeps the reserve until a new independent reviewer acts', async t => {
  const item = await create();
  const first = await dispute(item);
  assert.equal((await rule(item, first.data.id)).status, 200);
  const former = await market.member('Former');
  const next = await market.member('Replacement');
  async function grant(user, value) {
    const path = 'users/' + user.id + (value ? '/promote' : '/revoke');
    const result = await api(path, admin, { role: 'moderator' });
    assert.equal(result.status, 200, result.error);
  }
  t.after(async () => { for (const user of [former, next, buyer, host]) await grant(user, 0); });
  await grant(former, 1);
  const appeal = await dispute(item, 'appeal', first.data.id, host);
  const id = appeal.data.id;
  const assigned = async () => (await database.get('SELECT assigned_to FROM booking_disputes WHERE id=$1', [id])).assigned_to;
  assert.equal(await assigned(), former.id);
  await grant(former, 0);
  await grant(buyer, 1);
  await grant(host, 1);
  assert.equal((await rule(item, id, {}, former.token)).status, 403);
  await sweep();
  assert.equal(await assigned(), null);
  assert.equal((await rule(item, id)).status, 404);
  assert.equal((await campaign(item)).budget_remaining, '59.75');
  await grant(next, 1);
  await Promise.all([sweep(), sweep()]);
  assert.equal(await assigned(), next.id);
  assert.equal((await rule(item, id, {amount: 19.25}, next.token)).status, 200);
  const result = await details(item);
  assert.deepEqual(result.cases.map(c => c.amount), [12.35, 19.25]);
  assert.equal((await campaign(item)).budget_remaining, '80.75');
});
