const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day } = require('../testing/marketplace');
const { reserve } = require('../testing/reservations');
const { approvedBooking, setWindow } = require('../testing/publications');

let market, origin, api, buyer, owner, other;
before(async () => {
  origin = await start();
  market = marketplace(origin);
  api = market.api;
  other = await market.member('Other');
});
beforeEach(async () => {
  buyer = await market.member('Brand');
  owner = await market.member('Publisher');
});
after(stop);

const base = 'campaigns/bookings';
const create = revise => approvedBooking(market, buyer, owner, revise);
const path = item => base + '/' + item.id + '/publication';
const read = (item, user = buyer, page = 1) => api(path(item) + '?page=' + page, user.token);
const link = 'https://example.com/post/1';
const submit = (item, overrides = {}, user = owner) => api(path(item), user.token,
  { creative_version: 1, previous_id: null, publication_url: link, ...overrides });
const decide = (item, id, overrides = {}, user = buyer) => api(path(item) + '/review', user.token,
  { submission_id: id, decision: 'confirmed', ...overrides });
const corrections = { decision: 'changes_requested', comment: 'Please fix the link.' };
async function expectState(item, status) {
  for (const user of [buyer, owner]) {
    const result = await read(item, user);
    assert.equal(result.status, 200, result.message);
    assert.equal(result.publication_status, status);
    const list = await api(base + '?id=' + item.id + '&publication=' + status, user.token);
    assert.deepEqual(list.data.map(row => row.publication_status), [status]);
  }
}

test('publication needs a visible, approved ad and a live booking without exposing draft data', async () => {
  const item = await reserve(api, buyer, owner, await market.publish(owner));
  const adPath = base + '/' + item.id + '/creative';
  await expectState(item, 'awaiting_ad');
  assert.equal((await api(adPath, buyer.token,
    { action: 'draft', revision: 0, headline: 'Private' }, 'PUT')).status, 200);
  const draft = await read(item, owner);
  assert.equal(draft.creative_version, null);
  assert.equal(draft.publication_status, 'awaiting_ad');
  assert.equal((await submit(item)).status, 409);
  await setWindow(database, item);
  await expectState(item, 'closed');
  const booking = (await api(base + '?id=' + item.id, owner.token)).data[0];
  assert.equal(booking.report_status, 'unavailable');
  assert.equal((await api(base + '/' + item.id + '/report', buyer.token)).report_status, 'unavailable');
  assert.equal((await submit(item)).status, 409);
  assert.equal((await api(base + '?publication=unknown', buyer.token)).status, 400);
});

test('participants cannot supply server or independently verified timestamps', async () => {
  const item = await create();
  await setWindow(database,item);
  const forged = ['published_at','reviewed_at','submitted_at','publication_time'].map(key=>({[key]:day(-2)+'T09:00:00Z'}));
  for (const value of forged) assert.equal((await submit(item,value)).status,400);
  const sent = await submit(item);
  for (const value of forged) assert.equal((await decide(item,sent.data.id,value)).status,400);
  assert.equal((await decide(item,sent.data.id)).status,200);
  const [entry] = (await read(item)).data;
  assert.equal(entry.published_at,null);
  assert.ok(Date.parse(entry.reviewed_at)>=Date.parse(entry.submitted_at));
});

test('readiness follows UTC dates, changes, cancellations, moderation and missed first submissions', async () => {
  const item = await create();
  await expectState(item, 'scheduled');
  assert.equal((await submit(item)).status, 409);
  const change = await api(base + '/' + item.id + '/changes', owner.token,
    { kind: 'cancel', previous_id: null });
  await expectState(item, 'paused');
  await api(base + '/' + item.id + '/decision', buyer.token, { decision: 'approved', change_id: change.data.id });
  await expectState(item, 'unavailable');
  assert.equal((await submit(item)).status, 409);
  const live = await create();
  await setWindow(database, live, -2, 0);
  await expectState(live, 'ready');
  await database.run("UPDATE platforms SET status='paused' WHERE id=$1", [live.siteId]);
  await expectState(live, 'unavailable');
  assert.equal((await submit(live)).status, 409);
  await database.run("UPDATE platforms SET status='active' WHERE id=$1", [live.siteId]);
  await setWindow(database, live, -2, -1);
  await expectState(live, 'closed');
  assert.equal((await submit(live)).status, 409);
});

test('only the two participants can read links, and only the publisher can submit valid HTTP(S) links', async () => {
  const item = await create();
  await setWindow(database, item);
  assert.equal((await api(path(item))).status, 401);
  assert.equal((await read(item, other)).status, 404);
  assert.equal((await submit(item, {}, buyer)).status, 403);
  assert.equal((await submit(item, {}, other)).status, 404);
  for (const publication_url of ['file:///tmp/x', 'javascript:alert(1)', '//example.com', 'https:///bad',
    'https://u:pw@example.com', 'http://example.com/a b', 'http://example.com/\\x', link + 'a'.repeat(2048)]) {
    assert.equal((await submit(item, { publication_url })).status, 400, publication_url);
  }
  assert.equal((await submit(item, { note: 'x'.repeat(501) })).status, 400);
  assert.equal((await submit(item, { creative_version: 2 })).status, 409);
  assert.equal((await submit(item, { previous_id: 1 })).status, 409);
  const sent = await submit(item, { publication_url: 'HTTPS://EXAMPLE.COM/post/1' });
  assert.equal(sent.status, 201, sent.message);
  assert.equal((await read(item, other)).status, 404);
  const response = await fetch(origin + '/api/' + path(item), { headers: { Authorization: 'Bearer ' + buyer.token } });
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.equal((await response.json()).data[0].publication_url, link);
  assert.equal((await decide(item, sent.data.id, {}, owner)).status, 403);
  assert.equal((await decide(item, sent.data.id, {}, other)).status, 404);
  assert.equal((await decide(item, sent.data.id, { decision: 'approved' })).status, 400);
  assert.equal((await decide(item, sent.data.id, { ...corrections, comment: ' ' })).status, 400);
  assert.equal((await decide(item, sent.data.id, { comment: 'x'.repeat(1001) })).status, 400);
  await expectState(item, 'submitted');
});

test('late corrections preserve both links, the approved version, actors and budget', async () => {
  const item = await create(true);
  await setWindow(database, item);
  await expectState(item, 'ready');
  assert.equal((await read(item)).creative_version, 2);
  assert.equal((await submit(item)).status, 409);
  const first = await submit(item, { creative_version: 2, note: 'First post' });
  assert.equal(first.status, 201);
  await expectState(item, 'submitted');
  await setWindow(database, item, -1);
  assert.equal((await decide(item, first.data.id, corrections)).status, 200);
  await expectState(item, 'changes_requested');
  assert.equal((await submit(item, { creative_version: 2 })).status, 409);
  const next = await submit(item, { previous_id: first.data.id, creative_version: 2, publication_url: link + '/updated' });
  assert.equal(next.status, 201);
  assert.equal((await decide(item, first.data.id)).status, 409);
  assert.equal((await decide(item, next.data.id, { comment: 'Looks good' })).status, 200);
  await expectState(item, 'confirmed');
  assert.equal((await submit(item, { previous_id: next.data.id, creative_version: 2 })).status, 409);
  assert.equal((await decide(item, next.data.id, corrections)).status, 409);
  const journal = (await read(item)).data;
  assert.deepEqual(journal, (await read(item, owner)).data);
  assert.deepEqual(journal.map(r => [r.creative_version, r.publication_url, r.status, r.comment, r.note]), [
    [2, link + '/updated', 'confirmed', 'Looks good', ''],
    [2, link, 'changes_requested', corrections.comment, 'First post']
  ]);
  assert.ok(journal.every(row => Date.parse(row.reviewed_at) >= Date.parse(row.submitted_at)));
  const actors = await database.all('SELECT submitted_by, reviewed_by FROM booking_publications WHERE booking_id=$1', [item.id]);
  assert.ok(actors.every(r => r.submitted_by === owner.id && r.reviewed_by === buyer.id));
  const notices = await database.all(`SELECT type, user_id, message FROM notifications
    WHERE action_url = $1 AND type LIKE 'publication_%' ORDER BY id`, ['/pages/account.html#bookings/' + item.id]);
  assert.deepEqual(notices.map(e => [e.type, e.user_id]), [
    ['publication_submitted', buyer.id], ['publication_changes_requested', owner.id],
    ['publication_submitted', buyer.id], ['publication_confirmed', owner.id]
  ]);
  assert.ok(notices.every(r => !r.message.includes(link)));
  const money = await database.get(`SELECT b.status, b.payment_status, b.paid_amount, b.spent_amount,
      c.status AS campaign, s.budget_remaining
    FROM campaign_platforms b JOIN campaigns c ON c.id=b.campaign_id
    JOIN campaign_budget_summary s ON s.campaign_id=c.id WHERE b.id=$1`, [item.id]);
  assert.deepEqual(money, { status: 'approved', payment_status: 'pending', paid_amount: '0.00',
    spent_amount: '0.00', campaign: 'active', budget_remaining: '59.75' });
});

test('concurrent submissions, corrections and decisions have one winner and one notification each', async () => {
  const item = await create();
  await setWindow(database, item);
  async function race(previous_id) {
    const results = await Promise.all(['A', 'B'].map(note => submit(item, { previous_id, note })));
    assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
    const row = (await read(item)).data[0];
    assert.equal(row.note, results[0].status === 201 ? 'A' : 'B');
    return row.id;
  }
  const first = await race(null);
  assert.equal((await decide(item, first, corrections)).status, 200);
  const latest = await race(first);
  const answers = await Promise.all([decide(item, latest), decide(item, latest, corrections)]);
  assert.deepEqual(answers.map(r => r.status).sort(), [200, 409]);
  const result = await read(item);
  assert.equal(result.data.length, 2);
  assert.equal(result.publication_status, answers.find(r => r.status === 200).data.status);
  const { count } = await database.get(`SELECT count(*)::int AS count FROM notifications
    WHERE action_url = $1 AND type LIKE 'publication_%'`, ['/pages/account.html#bookings/' + item.id]);
  assert.equal(count, 4);
});

test('notification failure rolls back both the submitted link and the decision before retry', async () => {
  const item = await create();
  await setWindow(database, item);
  async function fail(type, action) {
    await database.run(`ALTER TABLE notifications ADD CONSTRAINT fail_test_publication
      CHECK (type <> 'publication_${type}') NOT VALID`);
    try {
      assert.equal((await action()).status, 500);
    } finally {
      await database.run('ALTER TABLE notifications DROP CONSTRAINT fail_test_publication');
    }
  }
  await fail('submitted', () => submit(item));
  assert.deepEqual((await read(item)).data, []);
  const sent = await submit(item);
  assert.equal(sent.status, 201);
  await fail('confirmed', () => decide(item, sent.data.id));
  await expectState(item, 'submitted');
  assert.equal((await read(item)).data[0].reviewed_at, null);
  assert.equal((await decide(item, sent.data.id)).status, 200);
});

test('journal pages keep all prior corrections and do not accept a submission from another booking', async () => {
  const item = await create();
  const second = await create();
  await setWindow(database, item);
  await setWindow(database, second);
  const otherLink = await submit(second);
  let previous_id = null;
  for (let i = 1; i <= 11; i++) {
    const sent = await submit(item, { previous_id, note: 'Update ' + i });
    assert.equal(sent.status, 201);
    previous_id = sent.data.id;
    if (i < 11) assert.equal((await decide(item, previous_id, corrections)).status, 200);
  }
  assert.equal((await decide(item, otherLink.data.id)).status, 409);
  const first = await read(item);
  assert.deepEqual(first.pagination, { page: 1, total: 11, limit: 10, totalPages: 2 });
  assert.equal(first.data[0].note, 'Update 11');
  assert.equal(first.data[9].note, 'Update 2');
  const older = await read(item, owner, 2);
  assert.deepEqual(older.data.map(row => row.note), ['Update 1']);
  assert.equal((await read(item, owner, 3)).pagination.total, 11);
  assert.equal((await read(item, owner, 0)).status, 400);
});

test('rescheduling keeps the exact approved ad and only the revised dates allow a first submission', async () => {
  const item = await create(true);
  const route = base + '/' + item.id;
  const change = await api(route + '/changes', owner.token,
    { kind: 'reschedule', start_date: day(10), previous_id: null });
  assert.equal(change.status, 201);
  await expectState(item, 'paused');
  const answer = await api(route + '/decision', buyer.token, { decision: 'approved', change_id: change.data.id });
  assert.equal(answer.status, 200);
  const updated = await read(item);
  assert.equal(updated.start_date, day(10));
  assert.equal(updated.creative_version, 2);
  assert.equal(updated.publication_status, 'scheduled');
  assert.equal((await submit(item, { creative_version: 2 })).status, 409);
  await setWindow(database, item);
  const sent = await submit(item, { creative_version: 2 });
  assert.equal(sent.status, 201);
  const calendar = await api(route + '/changes', buyer.token, { kind: 'cancel', previous_id: change.data.id });
  assert.equal(calendar.status, 409);
  await expectState(item, 'submitted');
});
