const { test, expect, login, fits } = require('./fixtures');
const { marketplace, day } = require('../testing/marketplace');
const { sampleCampaign, addResult } = require('../testing/results');

async function open(page, url, secondCampaign = false) {
  const market = marketplace(url);
  const publisher = await market.member('Host');
  const buyer = await market.member('Buyer');
  const { database } = require('../testing/app');
  const { first } = await sampleCampaign(database, market, buyer, publisher);
  if (secondCampaign) {
    await addResult(database, market, buyer, publisher, { impressions: 100, clicks: 20, conversions: 5 },
      { platform: { name: 'Other campaign only' } });
  }
  await login(page, buyer.username);
  await page.getByRole('link', { name: 'Campaigns', exact: true }).click();
  await page.locator('#campaign-picker').selectOption(String(first.campaignId));
  const panel = page.locator('#campaign-comparison');
  await panel.getByText('Compare platforms').click();
  await expect(panel.locator('tbody tr')).toHaveCount(2);
  return { panel, first };
}

test('compare, rank, filter and download the same confirmed results', async ({ page, baseURL }) => {
  const { panel, first } = await open(page, baseURL);
  const rows = panel.locator('tbody tr');
  const download = panel.getByRole('button', { name: 'Download CSV' });
  const apply = panel.getByRole('button', { name: 'Apply filters' });
  await expect(rows.first()).toContainText('City Journal');
  await expect(rows.first()).toContainText('120% of 4,500 impressions');
  await expect(panel.locator('tfoot')).toContainText('6,000');
  await expect(panel.locator('tfoot')).toContainText('5.7%');
  await fits(page);
  await panel.getByLabel('Rank by').selectOption('ctr');
  await expect(download).toBeDisabled();
  await apply.click();
  await expect(rows.first()).toContainText('Metro Daily');
  await expect(rows.first()).toContainText('Fixed fee');
  await panel.getByLabel('From').fill(day(-6));
  await panel.getByLabel('Through').fill(day(-8));
  await apply.click();
  await expect(panel.getByLabel('Through')).toBeFocused();
  await panel.getByLabel('Through').fill(day(-5));
  await apply.click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('City Journal');
  const file = page.waitForEvent('download');
  await download.click();
  const saved = await file;
  expect(saved.suggestedFilename()).toBe('campaign-' + first.campaignId + '-results.csv');
  const csv = await require('node:fs/promises').readFile(await saved.path(), 'utf8');
  expect(csv).toContain('City Journal');
  expect(csv).not.toContain('Metro Daily');
  expect(csv).not.toContain('Private');
  await panel.getByLabel('Format', { exact: true }).selectOption('video');
  await apply.click();
  await expect(panel).toContainText('No confirmed reports');
  await expect(download).toBeDisabled();
  await panel.getByRole('button', { name: 'Clear' }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('City Journal');
  await expect(panel.getByLabel('From')).toHaveValue('');
  await expect(panel.getByLabel('Through')).toHaveValue('');
  await expect(panel.getByLabel('Format', { exact: true })).toHaveValue('');
  await expect(panel.getByLabel('Rank by')).toHaveValue('impressions');
  await expect(download).toBeEnabled();
  await fits(page);
  await panel.getByRole('link', { name: 'City Journal' }).click();
  await expect(page.locator('#booking-list .report .ad-state')).toHaveText('Confirmed');
});

test('changing campaigns clears the previous comparison and export', async ({ page, baseURL }) => {
  const { panel } = await open(page, baseURL, true);
  await expect(panel).not.toContainText('Other campaign only');
  await page.locator('#campaign-picker').selectOption({ index: 0 });
  await expect(panel.locator('tbody')).toHaveCount(0);
  await panel.getByText('Compare platforms').click();
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await expect(panel.locator('tbody')).toContainText('Other campaign only');
  await expect(panel).not.toContainText('City Journal');
  await expect(panel.locator('tfoot')).toContainText('20%');
  await fits(page);
});
