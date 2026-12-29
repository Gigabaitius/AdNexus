const { test, expect, login, menu, fits } = require('./fixtures');
const { marketplace } = require('../testing/marketplace');
const { addResult } = require('../testing/results');

test('blind placement reviews, public scores and independent removal',async ({page,baseURL}) => {
  test.setTimeout(60000);
  const market = marketplace(baseURL);
  const buyer = await market.member('Brand');
  const owner = await market.member('Host');
  const name = 'Publication' + buyer.username;
  const item = await addResult(require('../testing/app').database,market,buyer,owner,
    {impressions:200,clicks:10,conversions:2},{platform:{name}});
  const panel = page.locator('#booking-list .feedback');
  async function open(user) {
    await login(page,user.username);
    await expect(page.locator('#username')).toHaveText(user.username);
    await page.goto('/pages/account.html#bookings/'+item.id);
    await panel.locator('summary').click();
    await expect(panel.getByLabel('Public comment')).toBeVisible();
  }
  async function logout() {
    await menu(page,'Log out');
    await expect(page).toHaveURL(/index\.html$/);
  }
  await open(buyer);
  await panel.getByLabel('Platform score').selectOption('4');
  await panel.getByLabel('Owner score').selectOption('5');
  await panel.getByLabel('Public comment').fill('Careful publisher');
  await panel.getByText('Submit review').click();
  await expect(panel).toContainText('Waiting for release');
  await logout();
  await open(owner);
  await expect(panel).not.toContainText('Careful publisher');
  await panel.getByLabel('Advertiser score').selectOption('3');
  await panel.getByLabel('Public comment').fill('Helpful advertiser');
  await panel.getByText('Submit review').click();
  await expect(panel).toContainText('Careful publisher');
  await panel.getByLabel('Reason for review').fill('Contains a private detail');
  await panel.getByText('Report review').click();
  await expect(panel).toContainText('Reported for review');
  await fits(page);
  await logout();
  async function findListing() {
    await page.getByRole('searchbox').fill(name);
    await page.getByRole('button',{name:'Search',exact:true}).click();
    await expect(page.locator('#results h3')).toHaveText([name]);
  }
  await findListing();
  const summary = page.locator('#results article').filter({hasText:name}).locator('.reputation');
  await summary.locator('summary').click();
  await expect(summary).toContainText('Platform 4/5 · Owner 5/5');
  await expect(summary).toContainText('Careful publisher');
  await expect(summary).not.toContainText('private detail');
  await fits(page);
  await login(page,'DemoAdmin');
  await expect(page.locator('.admin-main')).toBeVisible();
  await menu(page,'My account');
  await page.getByRole('link',{name:'Review',exact:true}).click();
  const complaint = page.locator('#feedback-queue article').filter({hasText:'Careful publisher'});
  await expect(complaint).toContainText('Contains a private detail');
  await complaint.getByLabel('Reason for review').fill('Privacy');
  await complaint.getByText('Hide review').click();
  await expect(complaint).toHaveCount(0);
  await logout();
  await findListing();
  await expect(summary).toContainText('Not enough data');
  await expect(summary).not.toContainText('Careful publisher');
});

test('reviewer sees repeated placements across roles and approves just one review',async ({page,baseURL}) => {
  test.setTimeout(60000);
  const market = marketplace(baseURL);
  const db = require('../testing/app').database;
  const buyer = await market.member('Brand');
  const owner = await market.member('Host');
  const results = {impressions:200,clicks:10,conversions:2};
  await addResult(db,market,buyer,owner,results);
  await addResult(db,market,owner,buyer,results);
  const item = await addResult(db,market,buyer,owner,results);
  const path = 'campaigns/reputation/'+item.id;
  const comment = 'Delivered all three posts';
  const review = await market.api(path,buyer.token,{score:4,owner_score:5,body:comment});
  expect(review.data.own.moderation).toBe('held');
  const answer = await market.api(path,owner.token,{score:3,body:'Provided the brief'});
  expect(answer.data.received).toBeUndefined();
  await login(page,'DemoAdmin');
  await expect(page.locator('.admin-main')).toBeVisible();
  await menu(page,'My account');
  await page.getByRole('link',{name:'Review',exact:true}).click();
  const queue = page.locator('#feedback-queue article');
  const card = queue.filter({hasText:comment});
  await expect(card).toContainText('3 placements including this one · 1 with roles reversed');
  await expect(card).toContainText('Repeat business alone');
  await expect(card).not.toContainText(buyer.username);
  await expect(card).not.toContainText(owner.username);
  await fits(page);
  await card.getByLabel('Reason for review').fill('Comment describes the placement.');
  await card.getByText('Approve review').click();
  await expect(card).toHaveCount(0);
  await expect(queue.filter({hasText:'Provided the brief'})).toHaveCount(1);
  const received = (await market.api(path,owner.token)).data.received;
  expect(received.body).toBe(comment);
  expect(received.repeat).toBeUndefined();
  expect((await market.api(path,buyer.token)).data.received).toBeUndefined();
});
