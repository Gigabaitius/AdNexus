const { priceApproval } = require('../testing/reports');
const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day } = require('../testing/marketplace');
const { requestPlacement } = require('../testing/tasks');
const { reserve } = require('../testing/reservations');
const { approvedBooking, setWindow } = require('../testing/publications');

let market;
before(async () => { market = marketplace(await start()); });
after(stop);

async function pair() {
  const buyer = await market.member('Buyer');
  const host = await market.member('Host');
  return { buyer, host };
}

async function tasks(user, filters = '') {
  const result = await market.api('campaigns/tasks?' + filters, user.token);
  assert.equal(result.status, 200, result.message);
  assert.equal(result.today, day(0));
  return result;
}

async function only(user, action, due = null) {
  const { data } = await tasks(user);
  assert.deepEqual(data.map(row => [row.action, row.due_on]), action ? [[action, due]] : []);
  return data[0];
}

async function write(user, url, fields, method) {
  const result = await market.api('campaigns/' + url, user.token, fields, method);
  assert.ok([200, 201].includes(result.status), result.error || result.message);
  return result.data;
}

test('tasks and request deep links respect the participant, folder and visibility', async () => {
  const { buyer, host } = await pair();
  const other = await market.member('Reader');
  const site = await market.publish(host);
  const request = await requestPlacement(market, buyer, site);
  assert.equal((await market.api('campaigns/tasks')).status, 401);
  for (const q of ['stage=other', 'role=admin', 'page=0']) {
    assert.equal((await market.api('campaigns/tasks?' + q, host.token)).status, 400);
  }
  await only(buyer);
  const entry = await only(host, 'request_review', day(29));
  assert.deepEqual(entry, { request_id: request.id, booking_id: null, stage: 'request',
    title: request.title, platform_name: site.name, due_on: day(29), role: 'publisher', action: 'request_review' });
  assert.deepEqual((await tasks(other, 'user_id=' + host.id)).counts, { all: 0, advertiser: 0, publisher: 0 });
  for (const [user, box, count] of [[host, 'incoming', 1], [host, 'sent', 0], [buyer, 'sent', 1],
    [buyer, 'incoming', 0], [other, 'sent', 0], [other, 'incoming', 0]]) {
    const result = await market.api('campaigns/requests?box=' + box + '&id=' + request.id, user.token);
    assert.equal(result.pagination.total, count);
    assert.equal(result.data.length, count);
  }
  assert.equal((await market.api('campaigns/requests?box=incoming&id=bad', host.token)).status, 400);
  await database.run("UPDATE platforms SET visibility='private' WHERE id=$1", [site.id]);
  await only(host);
});

test('acceptance, offers, counteroffers and booking hand the task to the next participant', async () => {
  const { buyer, host } = await pair();
  const site = await market.publish(host);
  const request = await requestPlacement(market, buyer, site);
  const url = 'requests/' + request.id;
  await write(host, url, { status: 'accepted' });
  await only(host);
  await only(buyer, 'terms_propose', day(29));
  const terms = { start_date: day(5), end_date: day(6), volume: 1000 };
  const proposal = await write(buyer, url + '/proposals', { ...terms, previous_id: null });
  await only(buyer);
  await only(host, 'terms_review', day(4));
  const counter = await write(host, url + '/proposals', { ...terms, previous_id: proposal.id, agreed_price: 40 });
  await only(host);
  await only(buyer, 'terms_review', day(4));
  const booking = await write(buyer, url + '/book', { proposal_id: counter.id });
  assert.equal((await only(buyer, 'creative_prepare', day(4))).booking_id, booking.id);
  await only(host);
});

test('offer reminders use the platform lead time and whole tariff periods, and expire', async () => {
  const { buyer, host } = await pair();
  const site = await market.publish(host, { pricing_model: 'flat_rate', pricing: { flat_weekly: 20 } });
  const request = await requestPlacement(market, buyer, site, 15);
  const url = 'requests/' + request.id;
  await write(host, url, { status: 'accepted' });
  await only(buyer, 'terms_propose', day(8));
  await write(host, url + '/proposals', { previous_id: null, start_date: day(1), end_date: day(7) });
  await only(buyer, 'terms_review', day(0));
  await database.run('UPDATE platform_availability SET advance_booking_days=2 WHERE platform_id=$1', [site.id]);
  await only(buyer, 'terms_revise', day(7));
  await database.run('UPDATE platform_pricing SET minimum_duration_days=8 WHERE platform_id=$1', [site.id]);
  await only(buyer, 'terms_revise', day(0));
  await database.run('UPDATE platform_availability SET advance_booking_days=3 WHERE platform_id=$1', [site.id]);
  await only(buyer);
  await only(host);
});

test('private drafts, revisions and pending booking changes produce only the current action', async () => {
  const { buyer, host } = await pair();
  const booking = await reserve(market.api, buyer, host, await market.publish(host));
  const path = 'bookings/' + booking.id;
  const ad = { headline: 'Private draft', body: 'News', cta: 'Visit', landing_url: 'https://example.com/guide' };
  const submit = (revision, action = 'submit') =>
    write(buyer, path + '/creative', { ...ad, revision, action }, 'PUT');
  await submit(0, 'draft');
  await only(host);
  await only(buyer, 'creative_finish', day(4));
  await submit(1);
  await only(buyer);
  await only(host, 'creative_review', day(4));
  const move = await write(buyer, path + '/changes', { previous_id: null, kind: 'reschedule', start_date: day(9) });
  await only(buyer);
  await only(host, 'change_reschedule', day(4));
  await write(host, path + '/decision', { change_id: move.id, decision: 'approved' });
  await only(host, 'creative_review', day(8));
  await write(host, path + '/creative/review', { revision: 2, decision: 'changes_requested', comment: 'Edit title' });
  await only(host);
  await only(buyer, 'creative_revise', day(8));
  const cancel = await write(host, path + '/changes', { previous_id: move.id, kind: 'cancel' });
  await only(buyer, 'change_cancel', day(8));
  await only(host);
  await write(buyer, path + '/decision', { change_id: cancel.id, decision: 'approved' });
  await only(buyer);
  await only(host);
});

test('revisions after first submission have until the last day before placement', async () => {
  const { buyer, host } = await pair();
  const booking = await reserve(market.api,buyer,host,await market.publish(host),5,1,'native',{materialDays:3});
  const path = 'bookings/' + booking.id + '/creative';
  const ad = { headline:'City',body:'City walks',cta:'Join',landing_url:'https://example.com/guide' };
  await only(buyer,'creative_prepare',day(2));
  await write(buyer,path,{ ...ad,revision:0,action:'draft' },'PUT');
  await only(buyer,'creative_finish',day(2));
  await write(buyer,path,{ ...ad,revision:1,action:'submit' },'PUT');
  await write(host,path+'/review',{ revision:2,decision:'changes_requested',comment:'Adjust title' });
  await only(buyer,'creative_revise',day(4));
  await write(buyer,path,{ ...ad,revision:3,action:'draft' },'PUT');
  await only(buyer,'creative_finish',day(4));
});

test('an incident keeps report handoffs, counters, filters and reminders until a dispute freezes both', async () => {
  const { buyer, host } = await pair();
  const item = await require('../testing/reports').confirmedPlacement(database,market,buyer,host,{responseDays:1});
  await database.run('UPDATE booking_publications SET submitted_at=$2,reviewed_at=$3 WHERE booking_id=$1',
    [item.id,day(-1)+'T10:00:00Z',day(-1)+'T12:00:00Z']);
  const path = 'execution/'+item.id;
  const send = async (user,kind) => {
    const { publication_id,previous_id,start_date } = await market.api('campaigns/'+path,user.token);
    return write(user,path,{ publication_id,previous_id,start_date,kind,note:'Check delivery' });
  };
  const { reminders } = require('../backend/services/campaign/accountTasks');
  const due = user => database.all('SELECT action FROM ('+reminders+') a WHERE user_id=$1 AND booking_id=$2',[user.id,item.id]);
  await only(host,'report_submit',day(0));
  await send(buyer,'issue');
  const pending = await tasks(host);
  assert.deepEqual(pending.counts,{ advertiser:0,publisher:2,all:2 });
  assert.deepEqual(pending.data.map(t=>[t.action,t.due_on]),[['report_submit',day(0)],['publication_respond',null]]);
  for (const stage of ['report','publication']) {
    const filtered = await tasks(host,'role=publisher&stage='+stage);
    assert.equal(filtered.counts.publisher,1);
    assert.equal(filtered.data[0].stage,stage);
  }
  assert.deepEqual(await due(host),[{action:'report_submit'}]);
  await send(host,'reply');
  await only(host,'report_submit',day(0));
  assert.deepEqual(await due(host),[{action:'report_submit'}]);
  await write(host,'bookings/'+item.id+'/report',{ publication_id:item.publicationId,previous_id:null,
    impressions:300,clicks:20,conversions:2,source:'Publisher analytics' });
  assert.deepEqual((await tasks(buyer)).data.map(t=>t.action),['report_review','publication_respond']);
  assert.deepEqual(await due(buyer),[{action:'report_review'}]);
  await write(buyer,'settlement/'+item.id,{action:'open',case_id:null,note:'Check delivery'});
  await only(buyer);
  await only(host);
  assert.deepEqual(await due(buyer),[]);
});

test('first links have a cutoff, timely links and reports can be reviewed and corrected after it', async () => {
  const { buyer, host } = await pair();
  const item = await approvedBooking(market, buyer, host);
  const path = 'bookings/' + item.id;
  const corrections = { decision: 'changes_requested', comment: 'Please correct' };
  await only(host);
  await only(buyer);
  await setWindow(database, item, -2, -1);
  await only(host, 'publication_missing');
  await setWindow(database, item);
  await only(host, 'publication_submit', day(0));
  const link = previous_id => write(host, path + '/publication',
    { previous_id, creative_version: 1, publication_url: 'https://example.com/news' });
  const first = await link(null);
  await setWindow(database, item, -2, -1);
  await only(host);
  await only(buyer, 'publication_review', day(3));
  await write(buyer, path + '/publication/review', { submission_id: first.id, ...corrections });
  await only(host, 'publication_revise', day(3));
  await only(buyer);
  const second = await link(first.id);
  await write(buyer, path + '/publication/review', { submission_id: second.id, decision: 'confirmed' });
  await only(buyer);
  await only(host, 'report_submit', day(3));
  const report = previous_id => write(host, path + '/report', { previous_id, publication_id: second.id,
    impressions: 100, clicks: 4, conversions: 0 });
  const original = await report(null);
  await only(host);
  await only(buyer, 'report_review', day(3));
  await write(buyer, path + '/report/review', { submission_id: original.id, ...corrections });
  await only(host, 'report_revise', day(3));
  await only(buyer);
  const final = await report(original.id);
  await only(buyer, 'report_review', day(3));
  await write(buyer, path + '/report/review', { submission_id: final.id, decision: 'confirmed', ...priceApproval() });
  await only(host);
  await only(buyer);
});

test('one account can have two roles, with stable paging, stage counts and no duplicates', async () => {
  const { buyer, host } = await pair();
  const ownSite = await market.publish(host);
  const booking = await reserve(market.api, host, buyer, await market.publish(buyer));
  const requests = [];
  for (let i = 0; i < 11; i++) requests.push(await requestPlacement(market, buyer, ownSite, 10));
  const page = await tasks(host);
  const next = await tasks(host, 'page=2');
  assert.deepEqual(page.pagination, { page: 1, limit: 10, total: 12, totalPages: 2 });
  assert.deepEqual(page.counts, { all: 12, advertiser: 1, publisher: 11 });
  assert.equal(page.data[0].booking_id, booking.id);
  assert.deepEqual([...page.data.slice(1), ...next.data].map(row => row.request_id), requests.map(r => r.id));
  const filtered = await tasks(host, 'role=publisher&stage=request&page=2');
  assert.deepEqual(filtered.counts, { all: 11, advertiser: 0, publisher: 11 });
  assert.equal(filtered.data[0].request_id, requests.at(-1).id);
  assert.equal((await tasks(host, 'role=advertiser&stage=request')).pagination.total, 0);
  assert.equal((await tasks(host, 'role=publisher&stage=creative')).data.length, 0);
  await write(host, 'requests/' + requests[0].id, { status: 'declined' });
  await write(buyer, 'requests/' + requests[1].id + '/withdraw', {});
  assert.equal((await tasks(host, 'page=2')).pagination.total, 10);
  assert.equal((await tasks(host, 'page=2')).data.length, 0);
});
