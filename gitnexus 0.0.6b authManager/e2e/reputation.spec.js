const { test, expect, login, menu, fits } = require('./fixtures');
const { marketplace } = require('../testing/marketplace');
const { addResult } = require('../testing/results');

test('blind placement reviews, public scores and independent removal',async ({page,baseURL}) => {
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
