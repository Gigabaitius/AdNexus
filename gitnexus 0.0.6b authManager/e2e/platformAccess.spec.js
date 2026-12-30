const { test, expect, login, fits } = require('./fixtures');
const { marketplace, unique } = require('../testing/marketplace');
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
  await card.getByRole('button', { name: 'Pause orders', exact: true }).click();
  await expect(card).toContainText('New orders paused');
  expect(await search()).toHaveLength(0);
  await card.getByRole('button', { name: 'Resume orders', exact: true }).click();
  await expect(card).toContainText('Accepting orders');
  expect(await search()).toHaveLength(1);
  page.once('dialog', dialog => dialog.accept());
  await card.getByRole('button', { name: 'Report lost access', exact: true }).click();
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

test('the owner can cancel draft removal or release one place and create a replacement', async ({page,baseURL}) => {
  const {member,api} = marketplace(baseURL);
  const publisher = await member('Local');
  for (let i=0;i<3;i++) {
    const name = unique('News');
    const result = await api('platforms',publisher.token,{name,type:'website',url:'https://example.com/'+name,
      pricing_model:'cpm',pricing:{cpm:10},currency:'EUR',audience_size:2000,
      ad_formats:{supports_native:true,supports_banner:true}});
    expect(result.status).toBe(201);
  }
  await login(page,publisher.username);
  await page.getByRole('link',{name:'Platforms',exact:true}).click();
  const add = page.locator('#add-platform');
  const count = page.locator('#platform-capacity');
  const remove = page.getByRole('button',{name:'Remove draft'}).first();
  await expect(count).toContainText('3 of 3 platforms');
  await expect(add).toBeDisabled();
  page.once('dialog',dialog=>dialog.dismiss());
  await remove.click();
  await expect(page.locator('#owner-list article')).toHaveCount(3);
  page.once('dialog',dialog=>dialog.accept());
  await remove.click();
  await expect(count).toContainText('2 of 3 platforms');
  await expect(page.locator('#owner-list article')).toHaveCount(2);
  await expect(add).toBeEnabled();
  await fits(page);
  await add.click();
  const form = page.locator('#platform-form');
  const name = unique('Replacement');
  await form.getByLabel('Name',{exact:true}).fill(name);
  await form.getByLabel('Address').fill('https://example.com/'+name);
  await form.getByLabel('Audience size').fill('1000');
  await form.getByLabel('Price',{exact:true}).fill('12');
  await form.getByLabel('Native').check();
  await form.getByText('Save draft').click();
  await expect(page.locator('#owner-list')).toContainText(name);
  await expect(count).toContainText('3 of 3 platforms');
  await expect(add).toBeDisabled();
});
