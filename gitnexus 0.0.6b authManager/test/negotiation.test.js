const { test, before, after } = require('node:test');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, password } = require('../testing/marketplace');
const { requestPlacement } = require('../testing/tasks');
const mailbox = require('../testing/mailbox');
const deadlines = require('../backend/services/campaign/deadlines');
const { expire } = require('../backend/services/campaign/negotiation');

let market, api, other;
before(async () => {
  market = marketplace(await start());
  api = market.api;
  other = await market.member('Other');
});
after(stop);

async function setup(accept = true, end = 30) {
  const buyer = await market.member('Buyer');
  const host = await market.member('Host');
  const site = await market.publish(host);
  const request = await requestPlacement(market, buyer, site, end);
  const path = 'campaigns/requests/' + request.id;
  const write = (user, route, data) => api(path + route, user.token, data);
  const read = async user => (await api('campaigns/requests?box=' + (user === buyer ? 'sent' : 'incoming') +
    '&id=' + request.id, user.token)).data[0];
  const agree = () => write(host, '', { status: 'accepted' });
  if (accept) assert.equal((await agree()).status, 200);
  const propose = (fields = {}, user = buyer) => write(user, '/proposals', {
    start_date: day(7), end_date: day(8), previous_id: null, volume: 2400, ...fields
  });
  const book = (proposal_id, user = host) => write(user, '/book', { proposal_id });
  const close = (proposal_id, user = host) => write(user, '/close', { proposal_id, reason: 'No match' });
  const budget = async () => Number((await database.get('SELECT budget_remaining FROM campaign_budget_summary WHERE campaign_id = $1',
    [request.campaignId])).budget_remaining);
  return { buyer, host, request, site, write, read, agree, propose, book, close, budget };
}

test('discussion is participant-only, retry-safe, and read-only after withdrawal', async () => {
  const { host, buyer, write, read, request } = await setup(false);
  const note = { client_id: randomUUID(), body: 'Which section?' };
  assert.equal((await write(other, '/messages', note)).status, 404);
  assert.equal((await write(host, '/messages', { ...note, body: '  ' })).status, 400);
  const results = await Promise.all([write(host, '/messages', note), write(host, '/messages', note)]);
  assert.equal(results[0].status, 201);
  assert.deepEqual(results[0].data, results[1].data);
  assert.equal((await write(host, '/messages', { ...note, body: 'Different' })).status, 409);
  assert.equal((await read(buyer)).message_count, 1);
  const notices = await database.all("SELECT action_url, message FROM notifications WHERE user_id=$1 AND type='placement_message'", [buyer.id]);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].action_url, '/pages/account.html#requests-sent/' + request.id);
  assert.ok(!notices[0].message.includes(note.body));
  assert.equal((await write(buyer, '/withdraw', {})).status, 200);
  assert.equal((await write(buyer, '/messages', { ...note, client_id: randomUUID() })).status, 409);
  const history = await api('campaigns/requests/' + request.id + '/history', buyer.token);
  assert.deepEqual(history.data.map(e => e.event), ['withdrawn', 'message', 'requested']);
  assert.equal(history.data[1].details.note, note.body);
  assert.equal(history.data[1].mine, false);
});

test('both sides must see the same offer to close, and closure is final without holding money', async () => {
  const { buyer, host, propose, book, close, read, budget, request } = await setup();
  const offer = (await propose()).data;
  assert.equal((await close(offer.id, other)).status, 404);
  assert.equal((await close(null)).status, 409);
  const both = await Promise.all([close(offer.id), close(offer.id, buyer)]);
  assert.deepEqual(both.map(r => r.status).sort(), [200, 409]);
  for (const user of [buyer, host]) {
    const row = await read(user);
    assert.equal(row.status, 'closed');
    assert.equal(row.close_reason, 'No match');
    const tasks = await api('campaigns/tasks', user.token);
    assert.equal(tasks.counts.all, 0);
    const alerts = await database.all("SELECT id FROM notifications WHERE user_id=$1 AND type='negotiation_closed'", [user.id]);
    assert.equal(alerts.length, 1);
  }
  assert.equal((await book(offer.id)).status, 409);
  assert.equal((await propose({ previous_id: offer.id })).status, 409);
  assert.equal(await budget(), 250);
  const history = await api('campaigns/requests/' + request.id + '/history', host.token);
  assert.deepEqual(history.data.map(e => e.event), ['closed', 'proposed', 'accepted', 'requested']);
});

test('a concurrent booking and closure cannot both succeed', async () => {
  const { buyer, propose, book, close, read, budget } = await setup();
  const offer = (await propose()).data;
  const [booked, closed] = await Promise.all([book(offer.id), close(offer.id, buyer)]);
  const won = booked.status === 201;
  assert.deepEqual([booked.status, closed.status], won ? [201, 409] : [409, 200]);
  assert.equal((await read(buyer)).status, won ? 'booked' : 'closed');
  assert.equal(await budget(), won ? 226 : 250);
});

test('new terms supersede earlier offers, survive a price edit and follow approved date changes', async () => {
  const { host, buyer, site, propose, book, read, write } = await setup();
  const terms = { position_name: 'Homepage', material_days: 3, proof_method: 'Link and report',
    acceptance: 'Visible for 2 days' };
  for (const fields of [
    { acceptance_basis:'clicks' }, { acceptance_basis:'volume' },
    { acceptance_basis:'volume', measurement_source:'Publisher declaration' },
    { measurement_source:' ' }, { measurement_source:'x'.repeat(201) }
  ]) assert.equal((await propose(fields)).status,400);
  const initial = (await propose(terms)).data;
  assert.equal(initial.valid_until, day(4));
  assert.equal((await read(host)).proposal.acceptance_basis, 'placement');
  const latest = (await propose({ ...terms, position_name: 'Cover', previous_id: initial.id,
    acceptance_basis: 'volume', measurement_source: 'Placement log', agreed_price: 21, valid_until: day(1) }, host)).data;
  assert.equal((await book(initial.id)).status, 409);
  assert.equal((await book(latest.id)).status, 409);
  assert.equal((await api('platforms/' + site.id + '/pricing', host.token, { price_cpm: 75 }, 'PUT')).status, 200);
  const order = await book(latest.id, buyer);
  assert.equal(order.status, 201, order.message);
  assert.equal((await write(host, '/messages', { client_id: randomUUID(), body: 'Late' })).status, 409);
  const path = 'campaigns/bookings/' + order.data.id;
  const change = offset => api(path + '/changes', host.token, { kind: 'reschedule', start_date: day(offset), previous_id: null });
  assert.equal((await change(2)).status, 409);
  const move = await change(10);
  assert.equal((await read(buyer)).proposal.material_due, day(4));
  assert.equal((await api(path + '/decision', buyer.token, { change_id: move.data.id, decision: 'approved' })).status, 200);
  for (const user of [buyer, host]) {
    const item = (await api('campaigns/bookings?id=' + order.data.id, user.token)).data[0];
    assert.equal(item.position_name, 'Cover');
    assert.equal(item.acceptance_basis, 'volume');
    assert.equal(item.measurement_source, 'Placement log');
    assert.equal(item.volume, 2400);
    assert.deepEqual([item.start_date,item.end_date], [day(10),day(11)]);
    assert.equal((await read(user)).proposal.measurement_source, 'Placement log');
    assert.equal(item.proof_method, terms.proof_method);
    assert.equal(item.acceptance, terms.acceptance);
    assert.equal(item.material_due, day(7));
    assert.equal(item.duration, 2);
    assert.equal(Number(item.agreed_price), 21);
    assert.equal((await read(user)).proposal.material_due, day(7));
  }
  assert.equal((await api('campaigns/tasks', buyer.token)).data[0].due_on, day(7));
});

test('expiry blocks confirmation and permits revision while other dates still fit', async () => {
  const { propose, host, book, read, budget } = await setup();
  for (const fields of [{ valid_until: day(-1) }, { material_days: 8 }, { material_days: 3, valid_until: day(5) },
    { acceptance: ' ' }, { proof_method: ' ' }, { position_name: ' ' }]) {
    assert.equal((await propose(fields)).status, 400);
  }
  const offer = (await propose({ valid_until: day(0) })).data;
  assert.equal((await read(host)).proposal.expired, false);
  await database.run('UPDATE placement_proposals SET valid_until=$1 WHERE id=$2', [day(-1), offer.id]);
  assert.equal((await read(host)).proposal.expired, true);
  assert.equal((await book(offer.id)).status, 409);
  assert.equal(await budget(), 250);
  assert.equal((await api('campaigns/tasks', host.token)).data[0].action, 'terms_revise');
  const revised = await propose({ previous_id: offer.id });
  assert.equal((await book(revised.data.id)).status, 201);
});

test('automatic expiry is permanent and creates a single closure event even if two workers run', async () => {
  const { host, buyer, request, read, propose, site } = await setup(true, 4);
  await database.run('UPDATE platform_availability SET advance_booking_days=5 WHERE platform_id=$1', [site.id]);
  await Promise.all([expire(), expire()]);
  await database.run('UPDATE platform_availability SET advance_booking_days=1 WHERE platform_id=$1', [site.id]);
  assert.equal((await propose({ start_date: day(2), end_date: day(3) })).status, 409);
  assert.equal((await read(host)).status, 'closed');
  assert.match((await read(buyer)).close_reason, /No time/);
  const history = await api('campaigns/requests/' + request.id + '/history', buyer.token);
  assert.equal(history.data[0].role, 'system');
  const notices = await database.all("SELECT id FROM notifications WHERE user_id = ANY($1) AND type='negotiation_closed'", [[buyer.id, host.id]]);
  assert.equal(notices.length, 2);
});

test('confirmation rechecks the advertiser and the exact reviewed object before spending', async () => {
  const { buyer, request, book, propose, budget } = await setup();
  const offer = (await propose()).data;
  await database.run('UPDATE users SET email_verified=false WHERE id=$1', [buyer.id]);
  assert.equal((await book(offer.id)).status, 409);
  await database.run('UPDATE users SET email_verified=true WHERE id=$1', [buyer.id]);
  await database.run("UPDATE campaign_ad_objects SET status='changes_requested' WHERE campaign_id=$1", [request.campaignId]);
  assert.equal((await book(offer.id)).status, 409);
  assert.equal(await budget(), 250);
});

test('deadline mail is private, deduplicated and retried only for a current task', async () => {
  const { host, buyer, request, agree, propose, book } = await setup(false, 2);
  const messages = user => mailbox.letters.filter(m => m.to === user.username + '@example.com' && m.text.includes('Due by'));
  await Promise.all([deadlines.run(), deadlines.run()]);
  assert.equal(messages(host).length, 1);
  assert.ok(messages(host)[0].text.includes('#requests/' + request.id));
  assert.ok(!messages(host)[0].text.includes(request.title));
  assert.equal((await agree()).status, 200);
  mailbox.reject = true;
  try { await deadlines.run(); } finally { mailbox.reject = false; }
  assert.equal(messages(buyer).length, 0);
  await database.run("UPDATE placement_reminders SET retry_at=now() WHERE request_id=$1", [request.id]);
  await deadlines.run();
  assert.equal(messages(buyer).length, 1);
  assert.ok(messages(buyer)[0].text.includes('#requests-sent/' + request.id));
  const proposal = await propose({ start_date: day(2), end_date: day(2) });
  await deadlines.run();
  const order = await book(proposal.data.id);
  await deadlines.run();
  await deadlines.run();
  assert.equal(messages(host).length, 2);
  assert.equal(messages(buyer).length, 2);
  assert.ok(messages(buyer)[1].text.includes('#bookings/' + order.data.id));
});

test('changing the platform address requires a new offer and explicit evidence terms', async () => {
  const { site, propose, book, read, host } = await setup();
  const offer = await propose({ allow_reference: true });
  assert.equal(offer.status, 201);
  const old = (await read(host)).proposal;
  assert.equal(old.allow_reference, true);
  await database.run("UPDATE platforms SET url='https://example.com/new-placement' WHERE id=$1", [site.id]);
  assert.equal((await book(offer.data.id)).status, 409);
  assert.equal((await propose({ previous_id: offer.data.id })).status, 409);
  const admin = await api('users/login', null, { usernameOrEmail: 'DemoAdmin', password });
  await market.verify(host, site.id, admin.accessToken);
  assert.equal((await book(offer.data.id)).status, 409);
  assert.equal((await propose({ previous_id: offer.data.id })).status, 409);
  const { platform_version, can_report_page } = await read(host);
  assert.equal(can_report_page, false);
  const next = await propose({ previous_id: offer.data.id, platform_version });
  assert.equal(next.status, 201);
  const updated = (await read(host)).proposal;
  assert.notEqual(updated.platform_url, old.platform_url);
  assert.equal((await read(host)).can_report_page, true);
  assert.equal(updated.allow_reference, false);
  assert.equal((await book(next.data.id)).status, 201);
});

async function replaceAddress(site, owner, address) {
  await database.run('UPDATE platforms SET url=$2 WHERE id=$1', [site.id, address]);
  const admin = await api('users/login', null, { usernameOrEmail: 'DemoAdmin', password });
  await market.verify(owner, site.id, admin.accessToken);
}

test('reverified listing cannot inherit a pending request, even after returning to the same address', async () => {
  const { site, host, buyer, read, agree, write, budget } = await setup(false);
  const original = await read(buyer);
  assert.equal(original.requested_url, site.url);
  await replaceAddress(site, host, site.url + '/changed');
  assert.equal((await agree()).status, 409);
  await replaceAddress(site, host, site.url);
  for (const user of [buyer,host]) {
    const row = await read(user);
    assert.equal(row.status, 'unavailable');
    assert.match(row.unavailable_reason, /withdraw/);
    assert.equal(row.requested_version, 1);
    assert.equal(row.platform_version, 3);
    assert.equal(row.discuss, false);
    assert.equal((await write(user, '/messages', {client_id: randomUUID(), body: 'Old tab'})).status, 409);
  }
  assert.equal((await agree()).status, 409);
  assert.equal((await write(buyer, '/withdraw', {})).status, 200);
  assert.equal((await read(buyer)).status, 'withdrawn');
  assert.equal(await budget(), 250);
  const next = await requestPlacement(market, buyer, site);
  assert.equal((await api('campaigns/requests/'+next.id, host.token, {status: 'accepted'})).status, 200);
});

test('returning to the original address requires a fresh offer and a separate confirmation', async () => {
  const { site, host, propose, book, read, budget } = await setup();
  const previous_id = (await propose()).data.id;
  await replaceAddress(site, host, site.url + '?section=2');
  await replaceAddress(site, host, site.url);
  const row = await read(host);
  assert.deepEqual(row.availability.conflicts, ['listing']);
  assert.equal((await book(previous_id)).status, 409);
  assert.equal((await propose({previous_id, platform_version: 2})).status, 409);
  assert.equal(await budget(), 250);
  const revised = await propose({previous_id, platform_version: row.platform_version});
  assert.equal(revised.status, 201);
  assert.deepEqual((await read(host)).availability.conflicts, []);
  assert.equal((await book(revised.data.id)).status, 201);
});

test('a new owner gets no private request or history, and the advertiser can end the negotiation', async () => {
  for (const accepted of [true,false]) {
    const { site, host, buyer, read, write, close, request } = await setup(accepted);
    await database.run('UPDATE platforms SET user_id=$2 WHERE id=$1', [site.id, other.id]);
    assert.equal(await read(other), undefined);
    assert.equal(await read(host), undefined);
    assert.equal((await api('campaigns/requests/'+request.id+'/history', other.token)).status, 404);
    assert.equal((await write(other, '', {status:'accepted'})).status, 404);
    const row = await read(buyer);
    assert.equal(row.discuss,false);
    assert.match(row.unavailable_reason, /owner changed/);
    const done = accepted ? await close(null, buyer) : await write(buyer, '/withdraw', {});
    assert.equal(done.status, 200, done.message);
    const drafts = (await api('campaigns/drafts', buyer.token)).data;
    assert.equal(drafts[0].can_close, true);
    assert.equal(await read(other), undefined);
  }
});

test('even an editable listing cannot change the resource while a booking is outstanding', async () => {
  const { site, host, propose, book, read } = await setup();
  assert.equal((await book((await propose()).data.id)).status, 201);
  await database.run("UPDATE platforms SET status='rejected' WHERE id=$1", [site.id]);
  for (const change of [{url: site.url + '/other'}, {type: 'podcast'}]) {
    const result = await api('platforms/'+site.id, host.token, change, 'PUT');
    assert.equal(result.status, 400);
    assert.match(result.message, /outstanding bookings/);
  }
  const row = await read(host);
  assert.equal(row.status,'booked');
  assert.equal(row.proposal.platform_url,site.url);
  assert.equal(row.platform_version,1);
});
