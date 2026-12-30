const { test, expect, login, menu, fits, unique } = require('./fixtures');
const { marketplace, day } = require('../testing/marketplace');
const { details } = require('../testing/adObjects');

test('client representative corrects private proof and an independent reviewer checks the final page', async ({ page, baseURL }) => {
  const { member, api } = marketplace(baseURL);
  const buyer = await member('Agency');
  const title = unique('City');
  const draft = await api('campaigns/drafts', buyer.token, { title, currency: 'EUR', budget_total: 250,
    objective: 'traffic', start_date: day(0), end_date: day(12) });
  const path = 'campaigns/objects/' + draft.data.id;
  const submit = await api(path, buyer.token, { ...details, represented_by: 'client', evidence: 'Old reference' });
  expect(submit.status).toBe(201);
  const card = page.locator('#object-queue article').filter({ hasText: title });
  async function review() {
    await login(page, 'DemoAdmin');
    await expect(page.locator('.admin-main')).toBeVisible();
    await menu(page, 'My account');
    await page.getByRole('link', { name: 'Review', exact: true }).click();
    await expect(card).toBeVisible();
  }
  async function logout() {
    await menu(page, 'Log out');
    await expect(page).toHaveURL(/index\.html$/);
  }
  await review();
  await card.getByText('Approve object').click();
  await expect(card.getByRole('status')).toContainText('all three checks');
  await card.getByLabel('Reason for a return').fill('Provide the current mandate');
  await card.getByText('Return for changes').click();
  await expect(card).toHaveCount(0);
  await logout();
  await login(page, buyer.username);
  await page.getByRole('link', { name: 'Campaigns', exact: true }).click();
  await expect(page.locator('#object-current')).toContainText('Provide the current mandate');
  await page.getByText('Correct and resubmit').click();
  const form = page.locator('#object-form');
  await expect(form.getByLabel('Proof of authority')).toHaveValue('');
  await form.getByLabel('Proof of authority').fill('Mandate 42');
  await form.getByText('Submit object for review').click();
  await expect(page.locator('#object-current')).toContainText('Awaiting review');
  await fits(page);
  await logout();
  await review();
  await expect(card).not.toContainText('Mandate 42');
  await card.getByText('View private evidence').click();
  await expect(card).toContainText('Mandate 42');
  await card.getByText('Hide evidence').click();
  await expect(card).not.toContainText('Mandate 42');
  await expect(card).toContainText('v2');
  await expect(card).toContainText('No matching DNS proof');
  await card.getByLabel('The public page opens').check();
  await card.getByLabel('The page matches').check();
  await card.getByLabel('I verified').check();
  await fits(page);
  await card.getByText('Approve object').click();
  await expect(page.locator('#object-review-status')).toHaveText('Approved');
  await expect(card).toHaveCount(0);
  expect((await api('campaigns/drafts', buyer.token)).data[0].ad_object.status).toBe('approved');
  await logout();
  await login(page, buyer.username);
  await page.getByRole('link', { name: 'Campaigns', exact: true }).click();
  const result = page.locator('#object-current');
  await expect(result).toContainText('Page and offer checked');
  await expect(result).toContainText('Authority to represent this client checked');
  await result.getByText('Checks at review · v2').click();
  await expect(result).toContainText('Page · manual review · confirmed');
  await expect(result).toContainText('Authority · private evidence · confirmed');
  await expect(result).not.toContainText('Mandate 42');
  await fits(page);
});

test('a stale review cannot approve an unavailable page after the retry window opens', async ({page,baseURL}) => {
  const { member, api } = marketplace(baseURL);
  const buyer = await member('Agency');
  const title = unique('City');
  const draft = await api('campaigns/drafts',buyer.token,{title,currency:'EUR',budget_total:250,
    objective:'traffic',start_date:day(0),end_date:day(12)});
  const id = draft.data.id;
  const path = 'campaigns/objects/'+id;
  expect((await api(path,buyer.token,details)).status).toBe(201);
  await login(page,'DemoAdmin');
  await expect(page.locator('.admin-main')).toBeVisible();
  await menu(page,'My account');
  await page.getByRole('link',{name:'Review',exact:true}).click();
  const card = page.locator('#object-queue article').filter({hasText:title});
  const approve = async () => {
    await card.getByLabel('The public page opens').check();
    await card.getByLabel('The page matches').check();
    await card.getByLabel('I verified').check();
    await card.getByText('Approve object').click();
  };
  await expect(card).toBeVisible();
  const {password} = require('../testing/marketplace');
  const admin = await api('users/login',null,{usernameOrEmail:'DemoAdmin',password});
  const retry = await api(path+'/review',admin.accessToken,{version:1,decision:'unavailable',comment:'Page offline'});
  expect(retry.status).toBe(200);
  await require('../testing/app').database.run("UPDATE campaign_ad_objects SET retry_at=now()-interval '1 minute' WHERE campaign_id=$1",[id]);
  await approve();
  await expect(card.getByRole('status')).toContainText('Refresh the queue');
  await page.locator('#review-refresh').click();
  await expect(card).toContainText('Previous check · Page offline');
  await expect(card.getByLabel('The public page opens')).not.toBeChecked();
  await approve();
  await expect(page.locator('#object-review-status')).toHaveText('Approved');
  await expect(card).toHaveCount(0);
});

test('buyer verifies an exact advertising host without listing it for sale', async ({page,baseURL}) => {
  const { member, api } = marketplace(baseURL);
  const buyer = await member('Shop');
  const draft = await api('campaigns/drafts',buyer.token,{title:unique('Brand'),currency:'EUR',budget_total:250,
    objective:'traffic',start_date:day(0),end_date:day(12)});
  const id = draft.data.id;
  expect((await api('campaigns/objects/'+id,buyer.token,{...details,destination:'https://shop.example.org/offer'})).status).toBe(201);
  await login(page,buyer.username);
  await expect(page.locator('#username')).toHaveText(buyer.username);
  await page.getByRole('link',{name:'Campaigns',exact:true}).click();
  const panel = page.locator('#object-current');
  await panel.getByText('Verify advertising domain').click();
  await panel.getByText('Get TXT code').click();
  await expect(panel).toContainText('_adnexus-ad.shop.example.org');
  const code = await panel.locator('.proof-code').last().textContent();
  await fits(page);
  const { Resolver } = require('node:dns/promises');
  const resolve = Resolver.prototype.resolveTxt;
  try {
    Resolver.prototype.resolveTxt = async name => name === '_adnexus-ad.shop.example.org.' ? [[code]] : [];
    await panel.getByText('Check TXT').click();
    await expect(panel).toContainText('Advertiser DNS · shop.example.org');
  } finally {
    Resolver.prototype.resolveTxt = resolve;
  }
  await expect(panel).toContainText('Awaiting review');
  await expect(panel).not.toContainText(code);
  await fits(page);
});
