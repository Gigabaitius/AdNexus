const { test, expect, login, fits, password } = require('./fixtures');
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

test('two pricing tabs preserve the accepted rate and a retired listing releases its slot', async ({page,context,baseURL}) => {
  test.setTimeout(60000);
  const {member,publish,api} = marketplace(baseURL);
  const publisher = await member('Local');
  const site = await publish(publisher,{pricing_model:'hybrid',pricing:{flat_daily:100,cpm:2}});
  await publish(publisher);
  await publish(publisher);
  await login(page,publisher.username);
  await page.getByRole('link',{name:'Platforms',exact:true}).click();
  const second = await context.newPage();
  await second.goto('/pages/account.html#platforms');
  const cards = [page,second].map(tab => tab.locator('#owner-list article').filter({hasText:site.name}));
  for (const card of cards) {
    await card.getByText('Edit rates').click();
    await expect(card.getByLabel('FLAT DAILY · EUR')).toHaveValue(/^100(\.00)?$/);
  }
  await cards[0].getByLabel('FLAT DAILY · EUR').fill('120');
  await cards[0].getByText('Save rates').click();
  await expect(page.locator('#platform-status')).toContainText('Rates updated');
  await cards[1].getByLabel('CPM · EUR').fill('3');
  await cards[1].getByText('Save rates').click();
  const conflict = cards[1].getByRole('alert');
  await expect(conflict).toContainText('Your edit · 100 EUR / day + 3 EUR CPM');
  await expect(conflict).toContainText(/Current · 120(\.00)? EUR \/ day \+ 2(\.00)? EUR CPM/);
  const [offer] = (await api('platforms/search?ids='+site.id)).data;
  expect([offer.pricing.rate,offer.pricing.metricRate]).toEqual([120,2]);
  await conflict.getByText('Reload current rates').click();
  await expect(cards[1]).toContainText('120 EUR / day + 2 EUR CPM');
  await second.close();

  const add = page.locator('#add-platform');
  await cards[0].getByText('Pause orders').click();
  await expect(cards[0]).toContainText('New orders paused');
  await expect(add).toBeDisabled();
  const retire = cards[0].getByRole('button',{name:'Retire platform'});
  page.once('dialog',dialog=>dialog.dismiss());
  await retire.click();
  await expect(page.locator('#platform-capacity')).toContainText('3 of 3 platforms');
  page.once('dialog',dialog=>dialog.accept());
  await retire.click();
  await expect(page.locator('#platform-capacity')).toContainText('2 of 3 platforms');
  await expect(cards[0]).toHaveCount(0);
  await expect(add).toBeEnabled();
  expect((await api('platforms/'+site.id,publisher.token)).status).toBe(404);
  await fits(page);
});

test('returning a listing invalidates an old approval and validation follows the selected decision', async ({page,baseURL}) => {
  const {member,api} = marketplace(baseURL);
  const owner = await member('Local');
  const name = unique('News');
  const result = await api('platforms',owner.token,{name,type:'website',url:'https://example.com/'+name,
    pricing_model:'cpm',pricing:{cpm:10},currency:'EUR',audience_size:2000,ad_formats:{supports_native:true}});
  const path = 'platforms/'+result.data.id;
  const submit = () => api(path+'/submit-moderation',owner.token,{});
  expect((await submit()).data.review_round).toBe(1);
  await login(page,'DemoAdmin');
  await expect(page.locator('.admin-main')).toBeVisible();
  await page.goto('/pages/account.html#review');
  const card = page.locator('#review-list article').filter({hasText:name});
  await expect(card).toContainText('Submission 1');
  const admin = await api('users/login',null,{usernameOrEmail:'DemoAdmin',password});
  const changes = await api('platforms/moderation/'+result.data.id,admin.accessToken,
    {decision:'requires_changes',notes:'Clarify the name',review_round:1});
  expect(changes.status).toBe(200);
  expect((await api(path,owner.token,{name:name+' revised'},'PUT')).status).toBe(200);
  expect((await submit()).data.review_round).toBe(2);

  const notes = card.getByLabel('Feedback for the owner');
  const approve = card.getByRole('button',{name:'Approve',exact:true});
  await card.getByText('Request changes').click();
  expect(await notes.evaluate(el=>el.validity.customError)).toBe(true);
  await approve.click();
  await expect(card).toContainText(name+' → '+name+' revised');
  await expect(page.locator('#review-status')).toContainText('Submission changed');
  await card.getByRole('button',{name:'Reject',exact:true}).press('Enter');
  expect(await notes.evaluate(el=>el.validity.customError)).toBe(true);
  await approve.press('Enter');
  await expect(card).toHaveCount(0);
  expect((await api(path,owner.token)).data.status).toBe('active');
});
