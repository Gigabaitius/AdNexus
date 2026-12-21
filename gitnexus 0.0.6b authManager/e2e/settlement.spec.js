const { test, expect, login, menu, fits } = require('./fixtures');
const { marketplace } = require('../testing/marketplace');
const { confirmedPlacement } = require('../testing/reports');

async function prepare(baseURL) {
  const market = marketplace(baseURL);
  const publisher = await market.member('Host');
  const buyer = await market.member('Brand');
  const item = await confirmedPlacement(require('../testing/app').database, market, buyer, publisher);
  return { market, publisher, buyer, item };
}

async function booking(page, user, id) {
  await login(page, user.username);
  await expect(page.locator('#username')).toHaveText(user.username);
  await page.goto('/pages/account.html#bookings/' + id);
  return page.locator('#booking-list');
}
async function logout(page) {
  await menu(page,'Log out');
  await expect(page).toHaveURL(/index\.html$/);
}

test('publisher proposes a partial amount, advertiser accepts and closes the campaign', async ({ page,baseURL }) => {
  const { publisher,buyer,item } = await prepare(baseURL);
  const card = await booking(page,publisher,item.id);
  const report = card.locator('.report');
  await report.locator('summary').first().click();
  await report.getByLabel('Impressions', { exact:true }).fill('1000');
  await report.getByLabel('Clicks', { exact:true }).fill('40');
  await report.getByLabel('Actions', { exact:true }).fill('6');
  await report.getByLabel('Source of figures').fill('Publisher analytics');
  await report.getByLabel('Amount for acceptance').fill('25.50');
  await report.getByLabel('Publisher note').fill('Partial delivery agreed.');
  await report.getByText('Send report').click();
  await expect(report.locator('.report-entry')).toContainText('25.50 EUR');
  await logout(page);
  await booking(page,buyer,item.id);
  await expect(report.locator('.report-entry')).toContainText('Publisher analytics');
  await report.getByText('Confirm report').click();
  await expect(card).toContainText('Remaining budget 74.50 EUR');
  await page.getByRole('link',{ name:'Campaigns',exact:true }).click();
  const brief = page.locator('#campaign-brief');
  await brief.locator('.settlement summary').click();
  await expect(brief).toContainText('Partially accepted · 25.50 EUR');
  await brief.getByText('Close campaign').click();
  await expect(brief).toContainText('Campaign closed');
  await expect(brief.getByText('Close campaign')).toHaveCount(0);
  await fits(page);
});

test('both sides see the dispute, evidence, ruling and appeal option', async ({ page,baseURL }) => {
  const { buyer,publisher,item } = await prepare(baseURL);
  const card = await booking(page,buyer,item.id);
  const panel = card.locator('.settlement');
  await panel.locator('summary').first().click();
  await panel.getByLabel('Explanation and evidence').fill('Removed after first hour');
  await panel.getByText('Open dispute',{exact:true}).click();
  await expect(panel).toContainText('Under review');
  await logout(page);
  await login(page, 'DemoAdmin');
  await expect(page.locator('.admin-main')).toBeVisible();
  await menu(page, 'My account');
  await page.getByRole('link',{ name:'Review',exact:true }).click();
  const dispute = page.locator('#dispute-queue article').filter({ hasText:item.title });
  await dispute.locator('summary').first().click();
  await expect(dispute).toContainText('Removed after first hour');
  await dispute.getByText('Evidence at opening').click();
  await expect(dispute.locator('.settlement-evidence')).toContainText('Ad 1 · approved');
  await dispute.getByLabel('Outcome').selectOption('partial');
  await dispute.getByLabel('Accepted amount').fill('10.25');
  await dispute.getByLabel('Responsibility').selectOption('publisher');
  await dispute.getByLabel('Decision and reasons').fill('Partial delivery verified');
  await dispute.getByText('Record decision').click();
  await expect(dispute).toHaveCount(0);
  await logout(page);
  await booking(page,publisher,item.id);
  await expect(panel).toContainText('Partial delivery verified');
  await expect(panel).toContainText('Last day to appeal');
  await panel.getByLabel('Explanation and evidence').fill('Additional publication record');
  await panel.getByText('Appeal decision',{exact:true}).click();
  await expect(panel).toContainText('Appeal under review');
  await expect(panel).toContainText('Partial delivery verified');
  await fits(page);
});
