const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day } = require('../testing/marketplace');
const { reserve } = require('../testing/reservations');

let market, api, owner, buyer, other, site;
before(async () => {
  market = marketplace(await start());
  api = market.api;
  owner = await market.member('Publisher');
  buyer = await market.member('Advertiser');
  other = await market.member('Other');
  site = await market.publish(owner);
});
after(stop);

const base = 'campaigns/bookings';
const create = (offset, duration) => reserve(api, buyer, owner, site, offset, duration);
const list = (user, query = '') => api(base + '?' + query, user.token);
const change = (user, item, options = {}) => api(base + '/' + item.id + '/changes', user.token,
  { kind: 'cancel', previous_id: null, ...options });
const move = (user, item, offset, previous_id = null) => change(user, item,
  { kind: 'reschedule', start_date: day(offset), previous_id, note: 'New edition' });
const decide = (user, item, change_id, decision = 'approved') => api(base + '/' + item.id + '/decision',
  user.token, { change_id, decision });
const history = (user, item) => api('campaigns/requests/' + item.requestId + '/history', user.token);
const budget = async item => (await api('campaigns/drafts', buyer.token)).data.find(d => d.id === item.campaignId);
async function slot(offset, booking) {
  const path = booking ? base + '/' + booking.id : 'platforms/' + site.id;
  const res = await api(path + '/availability?month=' + day(offset).slice(0, 7), booking ? buyer.token : null);
  assert.equal(res.status, 200, res.message);
  return res.data.days.find(s => s.day === day(offset)).status;
}

test('bookings are private, filtered by intersecting dates and role, with the budget visible only to the buyer', async () => {
  const item = await create(3);
  assert.equal((await api(base)).status, 401);
  assert.deepEqual((await list(other)).data, []);
  assert.equal((await history(other, item)).status, 404);
  assert.equal((await change(other, item)).status, 404);
  assert.equal((await api(base + '/' + item.id + '/availability', other.token)).status, 404);
  for (const query of ['from=2028-02-31', 'status=unknown', 'page=0', 'from=' + day(3) + '&to=' + day(2)]) {
    assert.equal((await list(owner, query)).status, 400);
  }
  assert.deepEqual((await list(owner, 'role=advertiser')).data, []);
  assert.deepEqual((await list(owner, 'from=' + day(6) + '&to=' + day(7))).data, []);
  const bookings = await list(buyer, 'role=advertiser&status=confirmed&from=' + day(5) + '&to=' + day(5));
  assert.equal(bookings.status, 200, bookings.message);
  assert.deepEqual(bookings.data.map(r => r.id), [item.id]);
  assert.equal(bookings.data[0].budget_remaining, '59.75');
  const incoming = (await list(owner, 'role=publisher')).data[0];
  assert.equal(incoming.budget_remaining, null);
  assert.equal(incoming.budget_total, undefined);
  const timeline = await history(owner, item);
  assert.equal(timeline.status, 200, timeline.message);
  assert.deepEqual(timeline.data.map(e => e.event), ['booked', 'proposed', 'proposed', 'accepted', 'requested']);
  assert.deepEqual(timeline.data.map(e => e.mine), [false, true, false, true, false]);
  assert.equal(timeline.data[1].details.agreed_price, 40.25);
  assert.equal(timeline.data[2].details.agreed_price, 45);
  assert.equal(JSON.stringify(timeline.data).includes('budget'), false);
});

test('both parties must agree to a move, which can partially overlap the original dates', async () => {
  const item = await create(10);
  assert.equal((await move(buyer, item, 10)).status, 400);
  assert.equal((await move(buyer, item, 119)).status, 400);
  assert.equal((await change(owner, item, { kind: 'reschedule' })).status, 400);
  assert.equal((await change(owner, item, { start_date: day(11) })).status, 400);
  assert.equal(await slot(11), 'booked');
  assert.equal(await slot(11, item), 'available');
  const proposed = await move(buyer, item, 11);
  assert.equal(proposed.status, 201, proposed.message);
  const id = proposed.data.id;
  assert.equal((await decide(buyer, item, id)).status, 409);
  assert.equal((await decide(owner, item, id, 'withdrawn')).status, 409);
  assert.equal((await decide(other, item, id)).status, 404);
  assert.equal((await change(owner, item)).status, 409);
  const pending = (await list(owner, 'status=pending')).data[0];
  assert.equal(pending.pending.mine, false);
  assert.equal(pending.pending.end_date, day(13));
  assert.equal(pending.pending.note, 'New edition');
  assert.equal(await slot(10), 'booked');
  assert.equal(await slot(13), 'available');
  const result = await decide(owner, item, id);
  assert.equal(result.status, 200, result.message);
  assert.equal((await decide(owner, item, id)).status, 409);
  assert.equal((await change(owner, item)).status, 409);
  assert.equal(await slot(10), 'available');
  assert.equal(await slot(13), 'booked');
  const updated = (await list(buyer, 'from=' + day(13) + '&to=' + day(13))).data[0];
  assert.equal(updated.start_date, day(11));
  assert.equal(updated.agreed_price, '40.25');
  assert.equal(updated.budget_remaining, '59.75');
  const sent = (await api('campaigns/requests?box=sent', buyer.token)).data.find(r => r.id === item.requestId);
  assert.equal(sent.booking_start, day(11));
  assert.equal(sent.proposal.start_date, day(10));
  const events = (await history(owner, item)).data;
  assert.deepEqual(events.slice(0, 2).map(e => e.event), ['reschedule_approved', 'reschedule_requested']);
  assert.equal(events[0].details.original_start, day(10));
});

test('cancellation restores dates and the exact campaign budget only after approval', async () => {
  const item = await create(20);
  const first = await change(owner, item);
  assert.equal((await decide(buyer, item, first.data.id, 'declined')).status, 200);
  assert.equal(await slot(21), 'booked');
  const second = await change(buyer, item, { previous_id: first.data.id });
  assert.equal((await decide(buyer, item, second.data.id, 'withdrawn')).status, 200);
  const third = await change(owner, item, { previous_id: second.data.id });
  assert.equal((await budget(item)).booked_total, '40.25');
  assert.equal((await decide(buyer, item, first.data.id)).status, 409);
  assert.equal((await decide(buyer, item, third.data.id)).status, 200);
  assert.equal((await budget(item)).budget_remaining, '100.00');
  assert.equal(await slot(21), 'available');
  assert.equal((await change(buyer, item, { previous_id: third.data.id })).status, 409);
  assert.equal((await list(owner, 'status=cancelled')).data[0].id, item.id);
  const sent = (await api('campaigns/requests?box=sent', buyer.token)).data.find(r => r.id === item.requestId);
  assert.equal(sent.status, 'cancelled');
  const events = (await history(owner, item)).data.map(e => e.event);
  assert.deepEqual(events.slice(0, 6), ['cancel_approved', 'cancel_requested', 'cancel_withdrawn',
    'cancel_requested', 'cancel_declined', 'cancel_requested']);
  const notes = await database.all(`SELECT type, action_url FROM notifications
    WHERE user_id = $1 AND message LIKE $2 ORDER BY id DESC`, [owner.id, '%' + item.title + '%']);
  assert.equal(notes[0].type, 'booking_cancel_approved');
  assert.equal(notes[0].action_url, '/pages/account.html#bookings/' + item.id);
});

test('one writer wins concurrent requests and a simultaneous answer and withdrawal', async () => {
  const item = await create(30);
  const responses = await Promise.all([change(owner, item), change(buyer, item)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
  const index = responses.findIndex(r => r.status === 201);
  const id = responses[index].data.id;
  const answers = await Promise.all([
    decide(index ? owner : buyer, item, id),
    decide(index ? buyer : owner, item, id, 'withdrawn')
  ]);
  assert.deepEqual(answers.map(r => r.status).sort(), [200, 409]);
  const cancelled = answers[0].status === 200;
  assert.equal(await slot(30), cancelled ? 'available' : 'booked');
  assert.equal((await budget(item)).budget_remaining, cancelled ? '100.00' : '59.75');
  const log = await history(owner, item);
  assert.equal(log.data.length, 7);
  assert.equal(log.data[0].event, cancelled ? 'cancel_approved' : 'cancel_withdrawn');
});

test('competing moves recheck availability and a failed decision preserves the original booking', async () => {
  const first = await create(40);
  const second = await create(46);
  const a = await move(buyer, first, 52);
  const b = await move(buyer, second, 54);
  const results = await Promise.all([decide(owner, first, a.data.id), decide(owner, second, b.data.id)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const winner = results[0].status === 200 ? first : second;
  const loser = winner === first ? second : first;
  const pending = winner === first ? b : a;
  assert.equal(await slot(54), 'booked');
  assert.equal(await slot(winner === first ? 46 : 40), 'booked');
  assert.equal((await decide(owner, loser, pending.data.id, 'declined')).status, 200);
  assert.equal((await budget(loser)).budget_remaining, '59.75');
  assert.equal((await budget(winner)).budget_remaining, '59.75');
});

test('a later blackout, payment or start of the placement prevents approval', async () => {
  const item = await create(63, 1);
  const proposed = await move(owner, item, 68);
  const block = await api('platforms/' + site.id + '/availability', owner.token,
    { day: day(68), blocked: true }, 'PUT');
  assert.equal(block.status, 200);
  assert.equal((await decide(buyer, item, proposed.data.id)).status, 409);
  assert.equal(await slot(63), 'booked');
  await database.run("UPDATE campaign_platforms SET payment_status='paid',paid_amount=agreed_price WHERE id=$1", [item.id]);
  assert.equal((await decide(buyer, item, proposed.data.id, 'declined')).status, 409);
  const started = await create(73, 1);
  await database.run('UPDATE campaign_platforms SET start_date=$2, end_date=$2, actual_start_date=$2 WHERE id=$1', [started.id, day(0)]);
  assert.equal((await change(owner, started)).status, 409);
  assert.equal((await list(owner, 'status=ongoing')).data[0].editable, false);
});

test('history paginates without dropping earlier offers or exposing another account', async () => {
  const item = await create(85, 1);
  let previous_id = null;
  for (let i = 0; i < 9; i++) {
    const response = await change(owner, item, { previous_id, note: 'Change ' + i });
    assert.equal(response.status, 201);
    previous_id = response.data.id;
    assert.equal((await decide(owner, item, previous_id, 'withdrawn')).status, 200);
  }
  const first = await history(owner, item);
  assert.equal(first.data.length, 20);
  assert.equal(first.pagination.totalPages, 2);
  const path = 'campaigns/requests/' + item.requestId + '/history?page=2';
  const second = await api(path, buyer.token);
  assert.deepEqual(second.data.map(e => e.event), ['proposed', 'accepted', 'requested']);
  assert.equal((await api(path, other.token)).status, 404);
});

test('released budget can be used to confirm another placement in the same campaign', async () => {
  const item = await create(93, 1);
  const second = await market.publish(owner);
  const sent = await api('campaigns/requests', buyer.token, { campaignId: item.campaignId, object_version: 1,
    platforms: [{ id: second.id, model: 'cpm', rate: 10, currency: 'EUR', format: 'native' }] });
  const path = 'campaigns/requests/' + sent.data[0].id;
  assert.equal((await api(path, owner.token, { status: 'accepted' })).status, 200);
  const offer = await api(path + '/proposals', owner.token,
    { previous_id: null, start_date: day(93), end_date: day(93), volume: 6000 });
  const book = () => api(path + '/book', buyer.token, { proposal_id: offer.data.id });
  const cancel = await change(owner, item);
  assert.equal((await book()).status, 409);
  assert.equal((await decide(buyer, item, cancel.data.id)).status, 200);
  assert.equal((await book()).status, 201);
  assert.equal((await budget(item)).budget_remaining, '40.00');
  const filtered = await list(owner, 'id=' + item.id);
  assert.deepEqual(filtered.data.map(row => row.id), [item.id]);
  assert.deepEqual((await list(other, 'id=' + item.id)).data, []);
});

test('a failed notification rolls back the cancellation, budget and change log before retry', async () => {
  const item = await create(103, 1);
  const cancel = await change(buyer, item);
  await database.run(`ALTER TABLE notifications ADD CONSTRAINT fail_test_notice
    CHECK (type <> 'booking_cancel_approved') NOT VALID`);
  try {
    assert.equal((await decide(owner, item, cancel.data.id)).status, 500);
    assert.equal((await budget(item)).budget_remaining, '59.75');
    assert.equal(await slot(103), 'booked');
    assert.equal((await history(buyer, item)).data[0].event, 'cancel_requested');
  } finally {
    await database.run('ALTER TABLE notifications DROP CONSTRAINT fail_test_notice');
  }
  assert.equal((await decide(owner, item, cancel.data.id)).status, 200);
  assert.equal((await budget(item)).budget_remaining, '100.00');
  assert.equal(await slot(103), 'available');
  assert.equal((await history(buyer, item)).data[0].event, 'cancel_approved');
});
