const { test, expect, login, fits } = require('./fixtures');
const { marketplace, day } = require('../testing/marketplace');
const { reserve } = require('../testing/reservations');
const { approvedBooking, setWindow } = require('../testing/publications');
const { requestPlacement } = require('../testing/tasks');

const open = page => page.getByRole('link', { name: 'Tasks', exact: true }).click();
const link = (page, name) => page.locator('#task-list').getByRole('link', { name });

async function prepare(baseURL) {
  const market = marketplace(baseURL);
  const publisher = await market.member('Host');
  const buyer = await market.member('Buyer');
  return { market, publisher, buyer };
}

test('tasks filter both roles, open the exact incoming request and update after a decision', async ({ page, baseURL }) => {
  const { market, buyer, publisher } = await prepare(baseURL);
  const site = await market.publish(publisher);
  const selected = await requestPlacement(market, buyer, site, 15);
  await requestPlacement(market, buyer, site, 18);
  const booking = await reserve(market.api, publisher, buyer, await market.publish(buyer));
  await login(page, publisher.username);
  await open(page);
  const section = page.locator('#tasks');
  const roles = section.locator('#task-roles');
  const rows = section.locator('li');
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText(booking.title);
  await expect(rows.first().locator('time')).toHaveAttribute('datetime', day(4));
  await expect(roles.locator('[data-role=publisher] span')).toHaveText('2');
  await fits(page);
  await roles.getByRole('button', { name: /Advertiser/ }).click();
  await expect(rows).toHaveCount(1);
  await link(page, /Prepare ad creative/).click();
  await expect(page.locator('#booking-list .creative').getByLabel('Headline')).toBeVisible();
  await open(page);
  await section.getByLabel('Stage').selectOption('request');
  await expect(section).toContainText('No tasks match');
  await roles.getByRole('button', { name: /Publisher/ }).click();
  await expect(rows).toHaveCount(2);
  await link(page, new RegExp(selected.title)).click();
  await expect(page).toHaveURL(new RegExp('#requests/' + selected.id + '$'));
  const requests = page.locator('#request-list');
  await expect(requests.locator('article')).toHaveCount(1);
  await expect(requests).toContainText(selected.title);
  await requests.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(requests).toContainText('Propose dates and price');
  await page.locator('#all-requests').click();
  await expect(requests.locator('article')).toHaveCount(2);
  await open(page);
  await expect(rows).toHaveCount(1);
  await expect(section).not.toContainText(selected.title);
  await fits(page);
});

test('direct links lead from initial terms to a booking change and return to current work', async ({ page, baseURL }) => {
  const { market, buyer, publisher } = await prepare(baseURL);
  const request = await requestPlacement(market, buyer, await market.publish(publisher));
  const path = 'campaigns/requests/' + request.id;
  expect((await market.api(path, publisher.token, { status: 'accepted' })).status).toBe(200);
  await login(page, buyer.username);
  await open(page);
  await link(page, /Propose dates/).click();
  await expect(page).toHaveURL(new RegExp('#requests-sent/' + request.id + '$'));
  const form = page.locator('#request-list .booking');
  await form.getByLabel('Placement start').fill(day(6));
  await form.getByLabel('Placement end').fill(day(7));
  await expect(form).toContainText('On-time evidence · ' + day(6) + ' UTC');
  await expect(form).toContainText('Last day to submit · ' + day(7) + ' UTC');
  await form.getByLabel('Impressions').fill('1000');
  await form.getByRole('button', { name: 'Send offer' }).click();
  await expect(form).toContainText('Your offer');
  await expect(form.locator('.proof-window').first()).toContainText(day(7) + ' UTC');
  const latest = (await market.api('campaigns/requests?box=incoming', publisher.token)).data[0];
  const booking = await market.api(path + '/book', publisher.token, { proposal_id: latest.proposal.id });
  expect(booking.status).toBe(201);
  const change = await market.api('campaigns/bookings/' + booking.data.id + '/changes', publisher.token,
    { previous_id: null, kind: 'cancel' });
  expect(change.status).toBe(201);
  await open(page);
  await link(page, /Review cancellation/).click();
  await page.getByRole('button', { name: 'Approve cancellation' }).click();
  await expect(page.locator('#booking-status')).toContainText('Change approved');
  await open(page);
  await expect(page.locator('#task-list')).toContainText('all caught up');
  await fits(page);
});

test('due today opens the publication form, refresh finds the report and opens the right panel', async ({ page, baseURL }) => {
  const { market, buyer, publisher } = await prepare(baseURL);
  const { database } = require('../testing/app');
  const item = await approvedBooking(market, buyer, publisher);
  await setWindow(database, item);
  await login(page, publisher.username);
  await open(page);
  const tasks = page.locator('#task-list');
  await expect(tasks).toContainText('Due today');
  await expect(tasks).toContainText('Submit publication evidence on ' + day(0) + ' UTC');
  await expect(tasks).not.toContainText('Last day to submit');
  await link(page, /Send publication link/).click();
  const panel = page.locator('#booking-list .publication');
  await panel.getByLabel('Publication URL').fill('https://example.com/post');
  await panel.getByRole('button', { name: 'Send publication link' }).click();
  await expect(panel).toContainText('Link sent to the advertiser');
  await open(page);
  await expect(tasks).toContainText('all caught up');
  const path = 'campaigns/bookings/' + item.id + '/publication';
  const proof = (await market.api(path, buyer.token)).data[0];
  expect((await market.api(path + '/review', buyer.token,
    { submission_id: proof.id, decision: 'confirmed' })).status).toBe(200);
  await page.locator('#refresh-tasks').click();
  await expect(tasks).toContainText('all caught up');
  await setWindow(database, item, -1);
  await page.locator('#refresh-tasks').click();
  await expect(tasks.locator('time')).toHaveAttribute('datetime', day(3));
  await link(page, /Send performance report/).click();
  await expect(page.locator('#booking-list .report').getByRole('button', { name: 'Send report' })).toBeVisible();
  await expect(panel).not.toHaveAttribute('open', '');
  await fits(page);
});

test('a task beyond the first page opens by ID and completing it restores the last valid page', async ({ page, baseURL }) => {
  const { market, buyer, publisher } = await prepare(baseURL);
  const site = await market.publish(publisher);
  const oldest = await requestPlacement(market, buyer, site, 60);
  for (let n = 0; n < 10; n++) await requestPlacement(market, buyer, site, 20);
  await login(page, publisher.username);
  await open(page);
  const list = page.locator('#task-list');
  await expect(list.locator('li')).toHaveCount(10);
  await list.getByRole('button', { name: 'Next' }).click();
  await expect(list.locator('li')).toHaveCount(1);
  await link(page, new RegExp(oldest.title)).click();
  await expect(page.locator('#request-list h3')).toHaveText(oldest.title);
  await page.locator('#request-list').getByRole('button', { name: 'Decline' }).click();
  await expect(page.locator('#request-status')).toHaveText('Request declined');
  await open(page);
  await expect(list.locator('li')).toHaveCount(10);
  await expect(list).not.toContainText(oldest.title);
  await expect(list.getByRole('button', { name: 'Previous' })).toHaveCount(0);
  await fits(page);
});

test('proof task shows the first-day target and keeps late submission available', async ({page, baseURL}) => {
  const { market, buyer, publisher } = await prepare(baseURL);
  const { database } = require('../testing/app');
  const item = await approvedBooking(market, buyer, publisher, false, { length: 3 });
  await setWindow(database, item, 0, 2);
  await login(page, publisher.username);
  await open(page);
  const task = link(page, /Send publication link/);
  await expect(task.locator('time')).toHaveAttribute('datetime', day(0));
  await expect(task).toContainText('On-time evidence · ' + day(0) + ' UTC');
  await expect(task).toContainText('Last day to submit · ' + day(2) + ' UTC');
  await fits(page);
  await setWindow(database, item, -1, 1);
  await page.locator('#refresh-tasks').click();
  await expect(task.locator('time')).toHaveAttribute('datetime', day(1));
  await expect(task).toContainText('On-time evidence · ' + day(-1) + ' UTC');
  await task.click();
  const booking = page.locator('#booking-list');
  await expect(booking.locator('.obligations .proof-window')).toContainText(day(-1) + ' UTC');
  await expect(booking.locator('.publication .proof-window')).toContainText(day(1) + ' UTC');
  await expect(booking.getByLabel('Publication URL')).toBeEditable();
  await fits(page);
});
