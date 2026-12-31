const { priceApproval } = require('../testing/reports');
const { before, after, beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, password } = require('../testing/marketplace');
const whileBlocked = require('../testing/whileBlocked');
const { reserve } = require('../testing/reservations');
const { approvedBooking, setWindow } = require('../testing/publications');
const { sweep } = require('../backend/services/campaign/execution');

let market, api, buyer, host, outsider, moderator;
before(async () => {
  market = marketplace(await start());
  api = market.api;
  outsider = await market.member('Other');
  moderator = (await api('users/login', null, { usernameOrEmail: 'DemoAdmin', password })).accessToken;
});
beforeEach(async () => {
  buyer = await market.member('Brand');
  host = await market.member('Host');
});
after(stop);

const base = 'campaigns/bookings/';
const events = 'campaigns/execution/';
const book = async () => reserve(api, buyer, host, await market.publish(host));
const state = (item, user = buyer) => api(events + item.id, user.token);
const change = (item, input) => api(base + item.id + '/changes', buyer.token, { previous_id: null, kind: 'cancel', ...input });
const approve = (item, change_id) => api(base + item.id + '/decision', host.token, { change_id, decision: 'approved' });
const proof = (item, input) => api(base + item.id + '/publication', host.token,
  { creative_version: 1, previous_id: null, ...input });
const task = async user => (await api('campaigns/tasks', user.token)).data.map(row => row.action);
const note = ({ publication_id, previous_id, start_date }, kind) => ({ publication_id, previous_id, start_date, kind, note: 'Event ' + kind });
const submit = item => api(base + item.id + '/creative', buyer.token, {
  action: 'submit', revision: 0, headline: 'City walk', body: 'Old town', cta: 'Visit',
  landing_url: 'https://example.com/guide'
}, 'PUT');

test('missed handoff persists once across workers and a mutually accepted cancellation releases the budget once', async () => {
  const item = await book();
  await setWindow(database, item);
  await Promise.all([sweep(), sweep()]);
  const before = await state(item, host);
  assert.equal(before.delay, 'material_late');
  assert.deepEqual(before.data.map(e => e.kind), ['material_late']);
  assert.deepEqual(await task(buyer), ['change_recover']);
  assert.equal((await submit(item)).status, 409);
  const move = await change(item);
  assert.equal(move.status, 201);
  assert.deepEqual(await task(host), ['change_cancel']);
  const results = await Promise.all([approve(item, move.data.id), approve(item, move.data.id)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const list = await api('campaigns/bookings?id=' + item.id, buyer.token);
  assert.equal(list.data[0].budget_remaining, '100.00');
  assert.equal((await state(item)).delay, null);
  assert.deepEqual(await task(buyer), []);
});

test('publisher review delay survives a move and the same ad can be reviewed again', async () => {
  const item = await book();
  assert.equal((await submit(item)).status, 200);
  await setWindow(database, item, -2, -1);
  assert.equal((await state(item)).delay, 'review_late');
  const move = await change(item, { kind: 'reschedule', start_date: day(12) });
  assert.equal(move.status, 201);
  assert.equal((await approve(item, move.data.id)).status, 200);
  const result = await state(item);
  assert.equal(result.delay, null);
  assert.equal(result.start_date, day(12));
  assert.ok(result.data.some(e => e.kind === 'review_late' && e.original_start === day(-2)));
  assert.deepEqual(await task(host), ['creative_review']);
  assert.equal((await api(base + item.id + '/creative/review', host.token,
    { revision: 1, decision: 'approved' })).status, 200);
  await setWindow(database, item);
  assert.equal((await change(item)).status, 409);
});

test('reference requires explicit agreement and preserves the booked channel, timestamp and approved version', async () => {
  const publicAd = await approvedBooking(market, buyer, host);
  await setWindow(database, publicAd);
  const evidence = { evidence_reference: 'Private post 52' };
  assert.equal((await proof(publicAd, evidence)).status, 409);
  const item = await approvedBooking(market, buyer, host, false, { allowReference: true });
  await setWindow(database, item);
  assert.equal((await proof(item, { ...evidence, publication_url: 'https://example.org/' })).status, 400);
  assert.equal((await proof(item, { evidence_reference: '  ' })).status, 400);
  assert.equal((await proof(item, evidence)).status, 201);
  const path = base + item.id + '/publication';
  const record = (await api(path, buyer.token)).data[0];
  assert.ok(record.platform_url && record.submitted_at);
  assert.equal(record.creative_version, 1);
  assert.equal(record.publication_url, null);
  assert.equal(record.evidence_reference, evidence.evidence_reference);
  assert.equal((await api(path, outsider.token)).status, 404);
});

test('Telegram post must belong to the agreed public channel', async () => {
  const item = await approvedBooking(market, buyer, host, false, { platform: { url: 'https://t.me/NewsDesk24' } });
  await setWindow(database, item);
  for (const publication_url of ['https://t.me/OtherChannel/4','https://t.me/NewsDesk24','https://example.org/NewsDesk24/4']) {
    assert.equal((await proof(item, { publication_url })).status, 400);
  }
  assert.equal((await proof(item, { publication_url: 'https://t.me/s/newsdesk24/350' })).status, 201);
});

async function live(first, last) {
  const item = await approvedBooking(market, buyer, host);
  await setWindow(database, item, first, last);
  const result = await proof(item, { publication_url: 'https://example.com/post' });
  assert.equal(result.status, 201);
  assert.equal((await api(base + item.id + '/publication/review', buyer.token,
    { submission_id: result.data.id, decision: 'confirmed' })).status, 200);
  return item;
}

test('one-day ads need no repeat check and a temporary outage leaves a multi-day check actionable', async () => {
  const single = await live(0, 0);
  assert.equal((await state(single)).check_due, null);
  const item = await live(-2, 2);
  const first = await state(item);
  assert.equal(first.check_due, day(0));
  assert.deepEqual(await task(buyer), ['publication_check']);
  assert.equal((await api(events + item.id, host.token, note(first, 'checked'))).status, 409);
  assert.equal((await api(events + item.id, buyer.token, note(first, 'unreachable'))).status, 201);
  const retry = await state(item);
  assert.ok(retry.actions.includes('checked'));
  assert.equal((await api(events + item.id, buyer.token, note(retry, 'checked'))).status, 201);
  assert.equal((await state(item)).check_due, day(2));
  await database.run("UPDATE booking_execution_events SET created_at=now()-interval '2 days' WHERE booking_id=$1", [item.id]);
  await setWindow(database, item, -4, 0);
  const final = await state(item);
  assert.equal(final.check_due, day(0));
  assert.equal((await api(events + item.id, buyer.token, note(final, 'checked'))).status, 201);
  assert.equal((await state(item)).check_due, null);
  // Finish the placement after a successful retry. The report and handoffs still count.
  await setWindow(database,item,-5,-1);
  const path = base + item.id;
  const [post] = (await api(path+'/publication',buyer.token)).data;
  const report = await api(path+'/report',host.token,{publication_id:post.id,previous_id:null,
    impressions:300,clicks:20,conversions:2,source:'Publisher analytics'});
  assert.equal(report.status,201);
  assert.equal((await api(path+'/report/review',buyer.token,{submission_id:report.data.id,decision:'confirmed',...priceApproval()})).status,200);
  await database.run("UPDATE booking_creatives SET submitted_at=now()-interval '6 days' WHERE booking_id=$1",[item.id]);
  await database.run(`UPDATE booking_publications SET submitted_at=now()-interval '5 days',
    reviewed_at=now()-interval '4 days' WHERE booking_id=$1`,[item.id]);
  const facts = await database.get(`SELECT fulfilled,on_time_material,on_time_proof,decision_count::int
    FROM placement_facts WHERE booking_id=$1`,[item.id]);
  assert.deepEqual(facts,{fulfilled:true,on_time_material:true,on_time_proof:true,decision_count:1});
});

test('early removal preserves evidence, prevents stale responses and reaches an independent reviewer', async () => {
  const item = await live(0, 4);
  const path = events + item.id;
  const reviews = events + 'reviews';
  const review = reviews + '/' + item.id;
  assert.equal((await state(item, outsider)).status, 404);
  assert.equal((await api(reviews, host.token)).status, 403);
  const first = await state(item);
  assert.equal((await api(path, buyer.token, note(first, 'issue'))).status, 201);
  assert.deepEqual(await task(host), ['publication_respond']);
  const issue = await state(item);
  assert.equal((await api(path, buyer.token, note(issue, 'reply'))).status, 409);
  const answers = await Promise.all([1,2].map(() => api(path, host.token, note(issue, 'reply'))));
  assert.deepEqual(answers.map(r => r.status).sort(), [201,409]);
  assert.equal((await api(path, buyer.token, note(issue, 'resolved'))).status, 409);
  assert.equal((await api(path, buyer.token, note(await state(item), 'escalated'))).status, 201);
  assert.equal((await api(review, host.token)).status, 403);
  const queue = await api(reviews, moderator);
  assert.ok(queue.data.some(row => row.id === item.id && row.publication_url === 'https://example.com/post'));
  const current = await api(review, moderator);
  assert.deepEqual(current.data.map(e => e.kind), ['escalated','reply','issue']);
  assert.equal((await api(path, buyer.token, note(current, 'assessment'))).status, 409);
  assert.equal((await api(review, moderator, note(current, 'assessment'))).status, 201);
  assert.equal((await api(review, moderator)).status, 404);
  assert.equal((await state(item)).data[0].role, 'reviewer');
  assert.equal((await state(item)).publication_id, first.publication_id);
});

test('a change still pending at the cutoff does not assign the pause to the advertiser', async () => {
  const item = await book();
  const result = await change(item);
  await setWindow(database, item, 0, 2);
  await database.run(`UPDATE booking_changes SET original_start=$2, original_end=$3,
    created_at=now()-interval '2 days' WHERE id=$1`, [result.data.id, day(0), day(2)]);
  await sweep();
  assert.equal((await state(item)).delay, 'change_pending');
  const answer = await api(base + item.id + '/decision', host.token,
    { change_id: result.data.id, decision: 'declined' });
  assert.equal(answer.status, 200);
  await sweep();
  assert.deepEqual((await state(item)).data.map(e => e.kind), ['change_pending']);
  assert.deepEqual(await task(buyer), ['change_recover']);
});

test('both parties can resolve a reported problem without losing the response or prior proof', async () => {
  const item = await live(0, 0);
  const path = events + item.id;
  const post = async (user, kind) => api(path, user.token, note(await state(item, user), kind));
  assert.equal((await post(host, 'issue')).status, 201);
  assert.equal((await post(buyer, 'reply')).status, 201);
  assert.equal((await post(buyer, 'resolved')).status, 409);
  assert.equal((await post(host, 'resolved')).status, 201);
  const eventsAfter = await state(item);
  assert.deepEqual(eventsAfter.data.map(e => e.kind), ['resolved', 'reply', 'issue']);
  assert.ok(eventsAfter.data.every(e => e.publication_id === eventsAfter.publication_id));
});

test('a reviewer losing the role while waiting cannot conclude an escalation', async () => {
  const item = await live(0, 3);
  const reviewer = await market.member('Reviewer');
  await database.run('UPDATE users SET is_moderator=1 WHERE id=$1', [reviewer.id]);
  const token = (await api('users/login', null, { usernameOrEmail:reviewer.username, password })).accessToken;
  const path = events + item.id;
  const review = events + 'reviews/' + item.id;
  for (const kind of ['issue','escalated']) {
    assert.equal((await api(path, buyer.token, note(await state(item),kind))).status,201);
  }
  const input = note(await api(review,token),'assessment');
  const response = await whileBlocked(database,
    client => client.query('SELECT id FROM campaign_platforms WHERE id=$1 FOR UPDATE',[item.id]),
    () => api(review,token,input),
    client => client.query('UPDATE users SET is_moderator=0 WHERE id=$1',[reviewer.id]));
  assert.equal(response.status,403);
  const current = await api(review,moderator);
  assert.deepEqual(current.data.map(e=>e.kind),['escalated','issue']);
  assert.equal((await api(review,moderator,input)).status,201);
  assert.equal((await api(review,moderator,input)).status,404);
});

test('corrections after an on-time first handoff do not create a late material event',async () => {
  const item=await reserve(api,buyer,host,await market.publish(host),5,1,'native',{materialDays:2});
  const path=base+item.id+'/creative';
  assert.equal((await submit(item)).status,200);
  await setWindow(database,item,1);
  await database.run('UPDATE booking_creatives SET submitted_at=$2 WHERE booking_id=$1',
    [item.id,day(-1)+'T23:59:59Z']);
  assert.equal((await api(path+'/review',host.token,
    {revision:1,decision:'changes_requested',comment:'Adjust the title'})).status,200);
  await sweep();
  assert.equal((await state(item)).delay,null);
  assert.deepEqual(await task(buyer),['creative_revise']);
  await setWindow(database,item,0);
  await database.run('UPDATE booking_creatives SET submitted_at=$2 WHERE booking_id=$1',
    [item.id,day(-2)+'T23:59:59Z']);
  await sweep();
  const after=await state(item);
  assert.equal(after.delay,'review_late');
  assert.deepEqual(after.data.map(e=>e.kind),['review_late']);
  assert.deepEqual(await task(buyer),['change_recover']);
});
