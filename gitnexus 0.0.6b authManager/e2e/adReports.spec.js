const { test, expect, login, menu, fits } = require('./fixtures');
const { marketplace } = require('../testing/marketplace');
const { requestPlacement } = require('../testing/tasks');
const { reserve } = require('../testing/reservations');

async function enter(page,user) {
  await login(page,user.username);
  await expect(page.locator('#username')).toHaveText(user.username);
}

async function logout(page) {
  await menu(page,'Log out');
  await expect(page).toHaveURL(/index\.html$/);
}

async function submit(card) {
  await card.getByText('Report a changed advertising page').click();
  await card.getByLabel('What changed?').selectOption('redirect');
  await card.getByRole('button',{name:'Report page',exact:true}).click();
  await expect(card).toContainText('New placements are paused');
  await expect(card.getByText('Report a changed advertising page')).toHaveCount(0);
}

test('publisher reports a redirect and independent review releases the same request',async ({page,baseURL}) => {
  const market = marketplace(baseURL);
  const owner = await market.member('Host');
  const buyer = await market.member('Buyer');
  const site = await market.publish(owner);
  const {id,title} = await requestPlacement(market,buyer,site);
  await enter(page,owner);
  await page.goto('/pages/account.html#requests/'+id);
  const card = page.locator('#request-list article').filter({hasText:title});
  await expect(card.getByText('Accept',{exact:true})).toBeVisible();
  await submit(card);
  await expect(card.getByText('Accept',{exact:true})).toHaveCount(0);
  await fits(page);
  await logout(page);
  await enter(page,buyer);
  await page.goto('/pages/account.html#campaigns');
  await expect(page.locator('#object-current')).toContainText('New placements paused');
  await logout(page);
  await login(page,'DemoAdmin');
  await expect(page.locator('.admin-main')).toBeVisible();
  await menu(page,'My account');
  await page.getByRole('link',{name:'Review',exact:true}).click();
  const report = page.locator('#page-review-queue article').filter({hasText:title});
  await expect(report).toContainText('Reported change · Address redirects elsewhere');
  await expect(report.getByText('View private evidence')).toHaveCount(0);
  await report.getByLabel('Review outcome').selectOption('cleared');
  await report.getByLabel('I checked the final address').check();
  await fits(page);
  await report.getByText('Save page review').click();
  await expect(page.locator('#page-review-status')).toHaveText('Page review saved');
  await expect(report).toHaveCount(0);
  await logout(page);
  await enter(page,owner);
  await page.goto('/pages/account.html#requests/'+id);
  await expect(card.getByText('Report a changed advertising page')).toHaveCount(0);
  await card.getByText('Accept',{exact:true}).click();
  await expect(card.locator('.badge').first()).toHaveText('accepted');
});

test('both booking participants see the warning and keep their original dates',async ({page,baseURL}) => {
  const market = marketplace(baseURL);
  const owner = await market.member('Host');
  const buyer = await market.member('Buyer');
  const site = await market.publish(owner);
  const booking = await reserve(market.api,buyer,owner,site);
  const url = '/pages/account.html#bookings/'+booking.id;
  const card = page.locator('#booking-list .reservation');
  await enter(page,owner);
  await page.goto(url);
  const dates = (await market.api('campaigns/bookings?id='+booking.id,buyer.token)).data[0];
  await submit(card);
  await expect(card).toContainText('Existing dates, terms and deadlines still apply');
  await logout(page);
  await enter(page,buyer);
  await page.goto(url);
  await expect(card).toContainText(dates.start_date);
  await expect(card).toContainText(dates.end_date);
  await expect(card).toContainText('Existing dates, terms and deadlines still apply');
  await expect(card.getByText('Report a changed advertising page')).toHaveCount(0);
  await fits(page);
});
