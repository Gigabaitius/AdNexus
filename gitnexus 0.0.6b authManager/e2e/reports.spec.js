const { test, expect, login, menu, fits } = require('./fixtures');
const { marketplace } = require('../testing/marketplace');
const { confirmedPlacement } = require('../testing/reports');

const section = (page, name) => page.getByRole('link', { name, exact: true }).click();
const panel = page => page.locator('#booking-list .report');

async function fromNotice(page, user, title) {
  await menu(page, 'Log out');
  await expect(page).toHaveURL(/index\.html$/);
  await login(page, user.username);
  await section(page, 'Notifications');
  const notice = page.locator('#notice-list article').filter({ hasText: title }).first();
  await notice.getByText('View booking').click();
  await expect(panel(page).locator('.report-entry').first()).toBeVisible();
}

async function setup(page, origin, options) {
  const market = marketplace(origin);
  const publisher = await market.member('Host');
  const buyer = await market.member('Buyer');
  const { database } = require('../testing/app');
  await confirmedPlacement(database, market, buyer, publisher, options);
  await login(page, publisher.username);
  await section(page, 'Bookings');
  const report = panel(page);
  await expect(report.locator('.ad-state')).toHaveText('Ready for report');
  return { publisher, buyer, report };
}

test('advertiser checks a corrected report, confirms it and sees the campaign totals', async ({ page, baseURL }) => {
  const { buyer, publisher, report } = await setup(page, baseURL);
  await report.locator('summary').first().click();
  const state = report.locator('.ad-state');
  const latest = report.locator('.report-entry').first();
  await expect(report).toContainText('Target · 4,500 impressions');
  await report.getByLabel('Impressions', { exact: true }).fill('3600');
  await report.getByLabel('Clicks', { exact: true }).fill('90');
  await report.getByLabel('Actions', { exact: true }).fill('91');
  await report.getByText('Send report').click();
  await expect(report.getByLabel('Actions', { exact: true })).toBeFocused();
  await report.getByLabel('Actions', { exact: true }).fill('12');
  await report.getByLabel('Publisher note').fill('Through Saturday');
  await report.getByText('Send report').click();
  await expect(state).toHaveText('Awaiting review');
  await expect(latest).toContainText('900 below target');
  await expect(latest).toContainText('80%');
  await expect(latest).toContainText('CTR 2.5%');
  await expect(latest).toContainText('Click-to-action rate 13.33%');
  await fits(page);

  await fromNotice(page, buyer, 'Report ready for review');
  await report.getByRole('button', { name: 'Request corrections', exact: true }).click();
  await expect(report.getByLabel('Advertiser comment')).toBeFocused();
  await report.getByLabel('Advertiser comment').fill('Please include Sunday.');
  await report.getByRole('button', { name: 'Request corrections', exact: true }).click();
  await expect(state).toHaveText('Corrections requested');
  await section(page, 'Campaigns');
  await expect(page.locator('#campaign-brief')).toContainText('Remaining 59.75');
  await expect(page.locator('.campaign-results')).toHaveCount(0);

  await fromNotice(page, publisher, 'Report corrections requested');
  await expect(latest).toContainText('Please include Sunday.');
  await expect(report.getByLabel('Clicks', { exact: true })).toHaveValue('90');
  await report.getByLabel('Impressions', { exact: true }).fill('5400');
  await report.getByLabel('Clicks', { exact: true }).fill('162');
  await report.getByLabel('Actions', { exact: true }).fill('27');
  await report.getByLabel('Publisher note').fill('Whole week');
  await report.getByText('Resubmit report').click();
  await expect(state).toHaveText('Awaiting review');

  await fromNotice(page, buyer, 'Report ready for review');
  await expect(latest).toContainText('Publisher · Report 2');
  await expect(latest).toContainText('120%');
  await expect(latest).toContainText('900 above target');
  await report.getByText('Previous submissions').click();
  const history = report.locator('.publication-history');
  await expect(history).toContainText('Through Saturday');
  await expect(history).toContainText('3,600');
  await expect(history).toContainText('Please include Sunday.');
  await report.getByText('Confirm report').click();
  await expect(state).toHaveText('Confirmed');
  await expect(report.locator('form')).toHaveCount(0);
  await section(page, 'Campaigns');
  const totals = page.locator('#campaign-brief .campaign-results');
  await expect(totals).toContainText('1 confirmed report');
  await expect(totals).toContainText('5,400');
  await expect(totals).toContainText('CTR 3%');
  await expect(totals).toContainText('Click-to-action rate 16.67%');
  await fits(page);
  await fromNotice(page, publisher, 'Report confirmed');
  await expect(state).toHaveText('Confirmed');
  await expect(report.locator('form')).toHaveCount(0);
});

test('fixed fee reports accept zeros, show no artificial target and leave the ready filter after sending', async ({ page, baseURL }) => {
  const { report } = await setup(page, baseURL,
    { platform: { pricing_model: 'flat_rate', pricing: { flat_daily: 40 } } });
  const filters = page.locator('#booking-filters');
  async function filter(status) {
    if (!await filters.isVisible()) await page.locator('#booking-search summary').click();
    await filters.getByLabel('Performance report').selectOption(status);
    await filters.getByText('Apply filters').click();
  }
  await filter('confirmed');
  await expect(page.locator('#booking-list')).toContainText('No bookings found');
  await filter('ready');
  await report.locator('summary').first().click();
  await expect(report).toContainText('Fixed fee · No volume target');
  for (const name of ['Impressions', 'Clicks', 'Actions']) await report.getByLabel(name).fill('0');
  await report.getByText('Send report').click();
  await expect(page.locator('#booking-list')).toContainText('No bookings found');
  await filter('submitted');
  await report.locator('summary').first().click();
  await expect(report).toContainText('CTR — · Click-to-action rate —');
  await expect(report.locator('progress')).toHaveCount(0);
  await fits(page);
});

test('zero delivery needs both consent and a reason before the price enters the accepted total', async ({page, baseURL}) => {
  const market = marketplace(baseURL);
  const publisher = await market.member('Host');
  const buyer = await market.member('Brand');
  const item = await confirmedPlacement(require('../testing/app').database, market, buyer, publisher,
    { volume: 1000, basis: 'volume', source: 'Campaign log UTC' });
  const result = await market.api('campaigns/bookings/' + item.id + '/report', publisher.token,
    { previous_id: null, publication_id: item.publicationId, impressions: 0, clicks: 0, conversions: 0,
      source: 'Campaign log UTC' });
  expect(result.status).toBe(201);
  await login(page, buyer.username);
  await expect(page.locator('#username')).toHaveText(buyer.username);
  await page.goto('/pages/account.html#bookings/' + item.id + '/report');
  const report = panel(page);
  await expect(report).toContainText('Committed volume · 1,000 impressions');
  await expect(report).toContainText('Target 1,000 · Reported 0 · Confirmed —');
  const confirm = report.getByRole('button', { name: 'Confirm report' });
  await confirm.click();
  await expect(report.getByLabel('Advertiser comment')).toBeFocused();
  await report.getByLabel('Advertiser comment').fill('Verified the placement, agreed to waive the missing volume');
  await confirm.click();
  await expect(report.getByLabel('I reviewed the evidence')).toBeFocused();
  await report.getByLabel('I reviewed the evidence').check();
  await confirm.click();
  await expect(report).toContainText('Target 1,000 · Reported 0 · Confirmed 0');
  await expect(report.locator('.report-goal')).toContainText('0%');
  await fits(page);
  await section(page, 'Campaigns');
  await expect(page.locator('#campaign-brief')).toContainText('Accepted 40.25 EUR · Reserved 0.00 EUR · Remaining 59.75 EUR');
});
