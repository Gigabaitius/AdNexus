const { test, expect, login, fits } = require('./fixtures');
const { marketplace } = require('../testing/marketplace');
const { database } = require('../testing/app');

test('publisher changes rates, pauses and resumes intake, then reports lost access', async ({ page, baseURL }) => {
  const { member, publish, api } = marketplace(baseURL);
  const publisher = await member('Local');
  const site = await publish(publisher);
  const search = async () => (await api('platforms/search?ids=' + site.id)).data;
  await login(page, publisher.username);
  await page.getByRole('link', { name: 'Platforms', exact: true }).click();
  const card = page.locator('#owner-list article').filter({ hasText: site.name });
  await expect(card).toContainText('Accepting orders');
  await card.getByText('Edit rates').click();
  await card.getByLabel('CPM · EUR').fill('17.50');
  await card.getByText('Save rates').click();
  await expect(page.locator('#platform-status')).toContainText('Rates updated');
  expect(Number((await search())[0].pricing.cpm)).toBe(17.5);
  await card.getByText('Pause orders').click();
  await expect(card).toContainText('New orders paused');
  expect(await search()).toHaveLength(0);
  await card.getByText('Resume orders').click();
  await expect(card).toContainText('Accepting orders');
  expect(await search()).toHaveLength(1);
  page.once('dialog', dialog => dialog.accept());
  await card.getByText('Report lost access').click();
  await expect(card).toContainText('Access lost');
  await card.getByText('Verify ownership', { exact: true }).click();
  await expect(card).toContainText('independent moderator');
  await expect(card.getByText('Verify with DNS')).toHaveCount(0);
  expect(await search()).toHaveLength(0);
  await fits(page);
});

test('publisher can start early renewal without leaving the catalog', async ({ page, baseURL }) => {
  const { member, publish, api } = marketplace(baseURL);
  const publisher = await member('Press');
  const site = await publish(publisher);
  await database.run(`UPDATE platform_verification SET expires_at = (now() AT TIME ZONE 'UTC') + interval '10 days'
    WHERE platform_id = $1`, [site.id]);
  await login(page, publisher.username);
  await page.getByRole('link', { name: 'Platforms', exact: true }).click();
  const card = page.locator('#owner-list article').filter({ hasText: site.name });
  await card.getByText('Renew ownership').click();
  await card.getByText('Get public code').click();
  await expect(card.locator('.proof-code')).toBeVisible();
  await expect(card).toContainText('remains valid');
  expect((await api('platforms/search?ids=' + site.id)).data).toHaveLength(1);
  await fits(page);
});
