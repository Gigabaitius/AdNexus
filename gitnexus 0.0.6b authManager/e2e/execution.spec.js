const { test, expect, login, menu, fits } = require('./fixtures');
const { marketplace } = require('../testing/marketplace');
const { approvedBooking, setWindow } = require('../testing/publications');
const { reserve } = require('../testing/reservations');

test('missed creative handoff leads to a cancellation request and preserves the delay', async ({ page, baseURL }) => {
  const market = marketplace(baseURL);
  const publisher = await market.member('Host');
  const buyer = await market.member('Brand');
  const item = await reserve(market.api, buyer, publisher, await market.publish(publisher));
  await setWindow(require('../testing/app').database, item);
  await login(page, buyer.username);
  await page.getByRole('link', { name: 'Tasks', exact: true }).click();
  await page.getByRole('link', { name: /Agree on new dates/ }).click();
  const booking = page.locator('#booking-list');
  await booking.getByLabel('Change type').selectOption('cancel');
  await booking.getByRole('button', { name: 'Request cancellation' }).click();
  await expect(booking.getByText('Withdraw change')).toBeVisible();
  await booking.locator('.execution summary').click();
  await expect(booking.locator('.execution-entry')).toContainText('Advertiser material missing');
  await fits(page);
});

test('publisher records agreed evidence and reports a removed placement', async ({ page, baseURL }) => {
  const market = marketplace(baseURL);
  const publisher = await market.member('Host');
  const buyer = await market.member('Brand');
  const item = await approvedBooking(market, buyer, publisher, false, { allowReference: true });
  await setWindow(require('../testing/app').database, item);
  await login(page, publisher.username);
  await expect(page.locator('#username')).toHaveText(publisher.username);
  await page.goto('/pages/account.html#bookings/' + item.id + '/publication');
  const booking = page.locator('#booking-list');
  await booking.getByLabel('Evidence type').selectOption('reference');
  await booking.getByLabel('Post ID and agreed evidence').fill('Closed event, post 24');
  await booking.getByRole('button', { name: 'Send evidence' }).click();
  await expect(booking.locator('.publication-entry')).toContainText('Closed event, post 24');
  await booking.locator('.execution summary').click();
  await booking.getByLabel('Details or evidence').fill('Post 24 removed at 12 UTC');
  await booking.getByRole('button', { name: 'Save update' }).click();
  await expect(page.locator('#booking-status')).toContainText('Placement update saved');
  await booking.locator('.execution summary').click();
  await expect(booking.locator('.execution-entry')).toContainText('Post 24 removed');
  await fits(page);
});

test('independent assessment is visible to both participants and leaves the queue', async ({ page, baseURL }) => {
  const market = marketplace(baseURL);
  const publisher = await market.member('Host');
  const buyer = await market.member('Brand');
  const item = await reserve(market.api, buyer, publisher, await market.publish(publisher));
  await setWindow(require('../testing/app').database, item);
  const path = 'campaigns/execution/' + item.id;
  const { previous_id, publication_id, start_date } = await market.api(path, buyer.token);
  const escalation = await market.api(path, buyer.token, { previous_id, publication_id, start_date,
    kind: 'escalated', note: 'Need an independent check of the delay' });
  expect(escalation.status).toBe(201);
  await login(page, 'DemoAdmin');
  await expect(page.locator('.admin-main')).toBeVisible();
  await menu(page, 'My account');
  await page.getByRole('link', { name: 'Review', exact: true }).click();
  const review = page.locator('#execution-queue article').filter({ hasText: item.title });
  await review.locator('summary').click();
  await expect(review).toContainText('Need an independent check');
  await review.getByLabel('Details or evidence').fill('Review complete. Agree on revised dates.');
  await review.getByRole('button', { name: 'Save update' }).click();
  await expect(review).toHaveCount(0);
  for (const party of [buyer, publisher]) {
    const journal = await market.api(path, party.token);
    expect(journal.data[0].note).toBe('Review complete. Agree on revised dates.');
  }
  await fits(page);
});

test('a publisher provides a new link and the advertiser rechecks before accepting the report',async ({page,baseURL}) => {
  test.setTimeout(75000);
  const market = marketplace(baseURL);
  const db = require('../testing/app').database;
  const buyer = await market.member('Brand');
  const owner = await market.member('Host');
  const item = await require('../testing/reports').confirmedPlacement(db,market,buyer,owner);
  await setWindow(db,item,-2,0);
  const url = '/pages/account.html#bookings/'+item.id;
  const panel = page.locator('#booking-list .execution');
  const replacement = 'https://example.com/new-post/'+item.id;
  async function open(user) {
    await login(page,user.username);
    await expect(page.locator('#username')).toHaveText(user.username);
    await page.goto(url+'/execution');
  }
  async function logout() {
    await menu(page,'Log out');
    await expect(page).toHaveURL(/index\.html$/);
  }
  async function record(kind,note) {
    await panel.getByRole('combobox',{name:'Action',exact:true}).selectOption(kind);
    if (kind==='republished') await panel.getByLabel('Replacement publication URL').fill(replacement);
    await panel.getByLabel('Details or evidence').fill(note);
    await panel.getByRole('button',{name:'Save update'}).click();
    await expect(panel.locator('.execution-entry').first()).toContainText(note);
  }
  await open(buyer);
  await record('removed','Original post was removed');
  await logout();
  await open(owner);
  await record('republished','Reposted on the same channel');
  await logout();
  await open(buyer);
  await expect(panel).toContainText(replacement);
  await record('live_again','Post visible at this check');
  await expect(panel.locator('.execution-entry')).toHaveCount(3);
  await fits(page);
  await setWindow(db,item,-3,-1);
  const reportPath = 'campaigns/bookings/'+item.id+'/report';
  const submitted = await market.api(reportPath,owner.token,{publication_id:item.publicationId,previous_id:null,
    impressions:300,clicks:6,conversions:2,source:'Daily stats',proposed_amount:25,note:'Time offline excluded'});
  expect(submitted.status).toBe(201);
  await page.goto(url+'/report');
  const report = page.locator('#booking-list .report');
  await expect(report).toContainText('Removal reported');
  await expect(report).toContainText(replacement);
  await expect(report).toContainText('Visible again at check');
  await report.getByLabel('Advertiser comment').fill('Agreed amount reflects reduced delivery');
  await report.getByLabel('I reviewed the evidence').check();
  await report.getByRole('button',{name:'Confirm report'}).click();
  await expect(page.locator('#booking-list')).toContainText('Remaining budget 75.00 EUR');
  await expect(report).toContainText('Amount explicitly accepted');
  await fits(page);
});
