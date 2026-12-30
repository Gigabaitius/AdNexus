const { priceApproval } = require('../testing/reports');
const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day } = require('../testing/marketplace');
const { approvedBooking, setWindow } = require('../testing/publications');
const { check, login } = require('../testing/pilotChecks');
const mailbox = require('../testing/mailbox');
const deadlines = require('../backend/services/campaign/deadlines');
const mail = require('../backend/services/user/accountMail');

let market, api;
before(async () => {
  market = marketplace(await start());
  api = market.api;
});
after(stop);

const tasks = (user, stage) => check(api('campaigns/tasks?stage=' + stage, user.token));
const sweep = () => Promise.all([deadlines.run(), deadlines.run()]);
const letters = item => mailbox.letters.filter(e => e.text.includes('#bookings/' + item.id + '/'));

async function place(length = 1) {
  const owner = await market.member('Host');
  const buyer = await market.member('Ad');
  const item = await approvedBooking(market, buyer, owner, false, { length });
  return { ...item, owner, buyer };
}

async function windowFor(item, start, end) {
  await setWindow(database, item, start, end);
  await database.run('UPDATE booking_creatives SET submitted_at=$2, reviewed_at=$3 WHERE booking_id=$1',
    [item.id, day(start - 2) + 'T09:00:00Z', day(start - 1) + 'T10:00:00Z']);
}

async function decision(offset = 0) {
  const item = await place();
  const path = 'campaigns/settlement/' + item.id;
  const claim = await check(api(path, item.buyer.token, {
    action: 'open', case_id: null, note: 'Placement cancelled by publisher'
  }), 201);
  await check(api('campaigns/settlement/reviews/' + item.id, await login(api, 'DemoAdmin'), {
    case_id: claim.id, outcome: 'failed', amount: 0, fault: 'publisher', note: 'Publisher withdrew before start'
  }));
  const until = n => database.run('UPDATE booking_disputes SET appeal_until=$1 WHERE id=$2', [day(n), claim.id]);
  await until(offset);
  const appeal = user => api(path, user.token, { action: 'appeal', case_id: claim.id, note: 'Please recheck' });
  return { ...item, path, appeal, until };
}

test('first-day proof cutoff moves to the last legal date without losing either date', async () => {
  const item = await place(3);
  await windowFor(item, 0, 2);
  const current = async () => (await tasks(item.owner, 'publication')).map(t => [t.action, t.due_on, t.proof_window]);
  assert.deepEqual(await current(), [['publication_submit', day(0), { on_time_by: day(0), submit_until: day(2) }]]);
  assert.deepEqual(await tasks(item.buyer, 'publication'), []);
  await sweep();
  assert.equal(letters(item).length, 1);
  const first = letters(item)[0];
  assert.ok(first.text.includes(day(0) + ' UTC') && first.text.includes(day(2) + ' UTC'));
  assert.match(first.text, /on-time/i);
  await windowFor(item, -1, 1);
  assert.deepEqual(await current(), [['publication_submit', day(1), { on_time_by: day(-1), submit_until: day(1) }]]);
  await sweep();
  assert.equal(letters(item).length, 2);
  assert.notEqual(letters(item)[1].messageId, first.messageId);
  assert.doesNotMatch(letters(item)[1].text, /on-time/i);
  await windowFor(item, -2, 0);
  const path = 'campaigns/bookings/' + item.id + '/publication';
  const proof = await check(api(path, item.owner.token, {
    previous_id: null, creative_version: 1, publication_url: 'https://example.com/post/' + item.id
  }), 201);
  assert.deepEqual(await current(), []);
  await check(api(path + '/review', item.buyer.token, { submission_id: proof.id, decision: 'confirmed' }));
  await windowFor(item, -3, -1);
  await database.run('UPDATE booking_publications SET submitted_at=$2, reviewed_at=$3 WHERE booking_id=$1',
    [item.id, day(-1) + 'T09:00:00Z', day(-1) + 'T10:00:00Z']);
  const report = 'campaigns/bookings/' + item.id + '/report';
  const sent = await check(api(report, item.owner.token, {
    publication_id: proof.id, previous_id: null, impressions: 700, clicks: 6, conversions: 1, source: 'Daily stats'
  }), 201);
  await check(api(report + '/review', item.buyer.token, { submission_id: sent.id, decision: 'confirmed', ...priceApproval() }));
  const facts = () => database.get('SELECT fulfilled, on_time_proof FROM placement_facts WHERE booking_id=$1', [item.id]);
  assert.deepEqual(await facts(), { fulfilled: true, on_time_proof: false });
  // Move the advertiser's handoff past the agreed cutoff. This removes the
  // publisher from the timing sample without changing the placement outcome.
  await database.run('UPDATE booking_creatives SET submitted_at=$2, reviewed_at=$3 WHERE booking_id=$1',
    [item.id, day(-3) + 'T08:00:00Z', day(-3) + 'T09:00:00Z']);
  assert.deepEqual(await facts(), { fulfilled: true, on_time_proof: null });
});

test('one-day placement has one cutoff and a single reminder across concurrent retries', async () => {
  const item = await place();
  await windowFor(item, 0, 0);
  await sweep();
  await deadlines.run();
  assert.equal(letters(item).length, 1);
  assert.equal(letters(item)[0].text.split(day(0)).length, 2);
  assert.match(letters(item)[0].text, /on-time/i);
  await windowFor(item, -1, -1);
  assert.ok(!(await tasks(item.owner, 'publication')).some(t => t.action === 'publication_submit'));
});

test('last UTC appeal day belongs to both parties, with only one review and the reserve held', async () => {
  const item = await decision(1);
  const { buyer, owner, path, appeal, until } = item;
  const participants = [buyer, owner];
  for (const user of participants) {
    const [task] = await tasks(user, 'settlement');
    assert.equal(task.due_on, day(1));
  }
  await sweep();
  assert.equal(letters(item).length, 0);
  await until(0);
  for (const user of participants) {
    const list = await tasks(user, 'settlement');
    assert.deepEqual(list.map(t => [t.action, t.booking_id, t.due_on]), [['settlement_appeal', item.id, day(0)]]);
  }
  assert.deepEqual(await tasks(await market.member('Other'), 'settlement'), []);
  await sweep();
  assert.deepEqual(letters(item).map(e => e.to.toLowerCase()).sort(),
    participants.map(u => u.username.toLowerCase() + '@example.com').sort());
  for (const letter of letters(item)) {
    assert.ok(letter.text.includes(day(0) + ' UTC'));
    assert.match(letter.text, /optional/i);
    assert.ok(letter.text.includes('#bookings/' + item.id + '/settlement'));
  }
  assert.deepEqual((await Promise.all(participants.map(appeal))).map(r => r.status).sort(), [201, 409]);
  for (const user of participants) {
    assert.deepEqual(await tasks(user, 'settlement'), []);
    assert.equal((await check(api(path, user.token))).state, 'appeal');
  }
  await sweep();
  assert.equal(letters(item).length, 2);
  const cases = await database.all('SELECT id FROM booking_disputes WHERE booking_id=$1 AND round=2', [item.id]);
  assert.equal(cases.length, 1);
  const draft = (await check(api('campaigns/drafts', buyer.token))).find(d => d.id === item.campaignId);
  assert.equal(draft.budget_remaining, '59.75');
});

test('a late appeal is unavailable even before the next worker sweep', async () => {
  const item = await decision();
  assert.equal((await tasks(item.owner, 'settlement')).length, 1);
  await item.until(-1);
  for (const user of [item.owner, item.buyer]) {
    assert.deepEqual(await tasks(user, 'settlement'), []);
    assert.equal((await item.appeal(user)).status, 409);
  }
  await sweep();
  assert.equal(letters(item).length, 0);
});

test('an appeal during the first delivery invalidates the other pending reminder', async t => {
  const item = await decision();
  const deliver = mail.deadline;
  t.mock.method(mail, 'deadline', async (...args) => {
    if (args[3] === 'bookings/' + item.id + '/settlement') {
      await check(item.appeal(item.owner), 201);
    }
    return deliver(...args);
  });
  await deadlines.run();
  await deadlines.run();
  assert.equal(letters(item).length, 1);
});

test('rescheduling replaces the original proof dates and access loss blocks a first-day reminder', async () => {
  const item = await place(3);
  const { owner, buyer } = item;
  const path = 'campaigns/bookings/' + item.id;
  const move = await check(api(path + '/changes', buyer.token, {
    previous_id: null, kind: 'reschedule', start_date: day(9)
  }), 201);
  await check(api(path + '/decision', owner.token, { change_id: move.id, decision: 'approved' }));
  for (const actor of [buyer, owner]) {
    const [row] = await check(api('campaigns/bookings?id=' + item.id, actor.token));
    assert.deepEqual([row.start_date, row.end_date], [day(9), day(11)]);
    assert.deepEqual(await tasks(actor, 'publication'), []);
  }
  await windowFor(item, 0, 2);
  assert.equal((await tasks(owner, 'publication'))[0].action, 'publication_submit');
  await check(api('platforms/' + item.siteId + '/status', owner.token, { action: 'report_loss' }));
  const [blocked] = await tasks(owner, 'publication');
  assert.equal(blocked.action, 'publication_access');
  assert.equal(blocked.proof_window, undefined);
  await sweep();
  assert.equal(letters(item).length, 0);
});
