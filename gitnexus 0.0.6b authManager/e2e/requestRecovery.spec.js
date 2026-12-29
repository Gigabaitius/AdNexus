const { test, expect, login, fits } = require('./fixtures');
const { marketplace } = require('../testing/marketplace');
const { requestPlacement } = require('../testing/tasks');

async function prepare(baseURL) {
  const market = marketplace(baseURL);
  const publisher = await market.member('Paper');
  const buyer = await market.member('Brand');
  const site = await market.publish(publisher);
  const request = await requestPlacement(market,buyer,site);
  return {market,publisher,buyer,site,request};
}
const cardFor = (page, request) => page.locator('#request-list article').filter({ hasText: request.title });
const action = (card, name) => card.getByRole('button',{name,exact:true});
const open = async (page,user,sent=false) => {
  await login(page,user.username);
  await page.getByRole('link',{name:'Requests',exact:true}).click();
  if (sent) await action(page,'Sent').click();
};

test('a stale decline shows the acceptance from the other tab and keeps neighboring work', async ({page,context,baseURL}) => {
  const {market,publisher,buyer,site,request} = await prepare(baseURL);
  const neighbor = await requestPlacement(market,buyer,site);
  await open(page,publisher);
  const card = cardFor(page,request);
  const other = cardFor(page,neighbor);
  await other.locator('.placement-history summary').click();
  await other.getByLabel('Private message').fill('Still writing about another placement');
  await card.locator('.placement-history summary').click();
  await card.getByLabel('Private message').fill('Keep this question too');
  const second = await context.newPage();
  await second.goto('/pages/account.html#requests/'+request.id);
  await action(cardFor(second,request),'Accept').click();
  await expect(cardFor(second,request).locator('.badge').first()).toHaveText('accepted');
  await action(card,'Decline').click();
  await expect(card.locator('.badge').first()).toHaveText('accepted');
  await expect(action(card,'Decline')).toHaveCount(0);
  await expect(card).toContainText('Propose dates and price');
  await expect(card.getByLabel('Private message')).toHaveValue('Keep this question too');
  await expect(other.getByLabel('Private message')).toHaveValue('Still writing about another placement');
  await expect(other.locator('.badge').first()).toHaveText('pending');
  await expect(page.locator('#request-status')).toContainText('accepted');
  await fits(page);
});

test('withdrawal after a decline shows the final status and preserves an unsent note without a send button', async ({page,baseURL}) => {
  const {market,publisher,buyer,request} = await prepare(baseURL);
  await open(page,buyer,true);
  const card = cardFor(page,request);
  await card.locator('.placement-history summary').click();
  await card.getByLabel('Private message').fill('Unsent question');
  await action(card,'Withdraw request').click();
  const result = await market.api('campaigns/requests/'+request.id,publisher.token,{status:'declined'});
  expect(result.status).toBe(200);
  await action(card,'Confirm withdrawal').click();
  await expect(card.locator('.badge').first()).toHaveText('declined');
  await expect(card.getByLabel('Unsent message')).toHaveValue('Unsent question');
  await expect(card.getByLabel('Unsent message')).not.toBeEditable();
  await expect(action(card,'Send message')).toHaveCount(0);
  await expect(action(card,'Withdraw request')).toHaveCount(0);
  await fits(page);
});

test('login after revocation reopens only the affected request without replaying the old decision', async ({page,baseURL}) => {
  const {market,publisher,buyer,site,request} = await prepare(baseURL);
  await requestPlacement(market,buyer,site);
  await open(page,publisher);
  await expect(cardFor(page,request)).toBeVisible();
  const {sessions} = await market.api('users/sessions',publisher.token);
  const browser = sessions.find(s => !s.current);
  expect((await market.api('users/sessions/'+browser.id,publisher.token,undefined,'DELETE')).status).toBe(200);
  await action(cardFor(page,request),'Accept').click();
  await expect(page).toHaveURL(/login\.html$/);
  expect((await market.api('campaigns/requests/'+request.id+'/withdraw',buyer.token,{})).status).toBe(200);
  await login(page,publisher.username);
  await expect(page).toHaveURL(new RegExp('#requests/'+request.id+'$'));
  await expect(page.locator('#request-list article')).toHaveCount(1);
  await expect(cardFor(page,request).locator('.badge').first()).toHaveText('withdrawn');
  await expect(action(page,'Accept')).toHaveCount(0);
  await fits(page);
});

test('retry after a lost status read never sends a second decision', async ({page,baseURL}) => {
  const {publisher,request} = await prepare(baseURL);
  await open(page,publisher);
  const card = cardFor(page,request);
  await expect(card).toBeVisible();
  let writes = 0;
  let interrupted = false;
  await page.route('**/api/campaigns/requests**',async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'POST' && url.pathname.endsWith('/requests/'+request.id)) writes++;
    if (writes && !interrupted && req.method() === 'GET' && url.searchParams.get('id') === String(request.id)) {
      interrupted = true;
      return route.abort('failed');
    }
    return route.fallback();
  });
  await action(card,'Accept').click();
  await expect(action(card,'Retry update')).toBeVisible();
  await expect(action(card,'Accept')).toHaveCount(0);
  await action(card,'Retry update').click();
  await expect(card.locator('.badge').first()).toHaveText('accepted');
  expect(writes).toBe(1);
});

test('a lost decision response distinguishes an unsent click from an already saved acceptance', async ({page,baseURL}) => {
  const {publisher,request} = await prepare(baseURL);
  await open(page,publisher);
  const card = cardFor(page,request);
  let attempts = 0;
  let committed = false;
  await page.route('**/api/campaigns/requests/'+request.id,async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    attempts++;
    if (attempts === 2) committed = (await route.fetch()).ok();
    return route.abort('failed');
  });
  await action(card,'Accept').click();
  await expect(card).toContainText('No decision recorded');
  await expect(card.locator('.badge').first()).toHaveText('pending');
  expect(attempts).toBe(1);
  await action(card,'Accept').click();
  await expect(card.locator('.badge').first()).toHaveText('accepted');
  await expect(action(card,'Accept')).toHaveCount(0);
  expect(committed).toBe(true);
  expect(attempts).toBe(2);
  await fits(page);
});
