const { test, expect, login, menu, fits } = require('./fixtures');
const { marketplace, day } = require('../testing/marketplace');
const { requestPlacement } = require('../testing/tasks');

async function participants(baseURL) {
  const market = marketplace(baseURL);
  const publisher = await market.member('Paper');
  const buyer = await market.member('Agency');
  const request = await requestPlacement(market, buyer, await market.publish(publisher));
  const path = 'campaigns/requests/' + request.id;
  return { publisher, buyer, path, api: market.api };
}

async function switchTo(page, user, sent = false) {
  await login(page, user.username);
  await page.getByRole('link', { name: 'Requests', exact: true }).click();
  if (sent) await page.getByRole('button', { name: 'Sent', exact: true }).click();
  return page.locator('#request-list article');
}

test('discuss a request, follow the private notice and close without reserving dates', async ({ page, baseURL }) => {
  const { publisher, buyer } = await participants(baseURL);
  const card = await switchTo(page, publisher);
  await card.getByText('Discussion and negotiation history', { exact: false }).click();
  const question = 'Would a sidebar placement work?';
  await card.getByLabel('Private message').fill(question);
  await card.getByText('Send message').click();
  await expect(card.locator('li').first()).toContainText(question);
  await card.getByText('Accept', { exact: true }).click();
  await expect(card.locator('.badge')).toHaveText('accepted');
  await menu(page, 'Log out');
  await expect(page).toHaveURL(/index\.html$/);
  await login(page, buyer.username);
  await page.getByRole('link', { name: 'Notifications', exact: true }).click();
  await page.locator('#notice-list article').filter({ hasText: 'New negotiation message' }).getByText('View request').click();
  await expect(page).toHaveURL(/#requests-sent\/\d+$/);
  await card.getByText('Discussion and negotiation history', { exact: false }).click();
  await expect(card).toContainText(question);
  await card.getByText('End negotiations').click();
  await card.getByLabel('Reason for closing').fill('We need the cover position.');
  await card.getByText('Close without booking').click();
  await expect(card.locator('.badge')).toHaveText('closed');
  await expect(card).toContainText('We need the cover position.');
  await expect(card.getByText('Propose dates and price')).toHaveCount(0);
  await card.getByText('Negotiation history').click();
  await expect(card.locator('li').first()).toContainText('Negotiation closed');
  await fits(page);
});

test('both parties see the exact position, deadline and success criteria on confirmation', async ({ page, baseURL }) => {
  const { publisher, buyer, path, api } = await participants(baseURL);
  expect((await api(path, publisher.token, { status: 'accepted' })).status).toBe(200);
  const card = await switchTo(page, buyer, true);
  await card.getByText('Propose dates and price').click();
  await card.getByLabel('Placement start').fill(day(6));
  await card.getByLabel('Placement end').fill(day(7));
  await card.getByLabel('Impressions').fill('3000');
  await card.getByLabel('Placement position').fill('First article on home page');
  await card.getByLabel('Materials due').fill('3');
  await card.getByLabel('Publication proof').fill('Public link and dated report');
  await card.getByLabel('Allow a post ID').check();
  await card.getByLabel('Acceptance criteria').fill('Two full days above the fold');
  await card.getByLabel('Offer valid through').fill(day(2));
  await card.getByText('Send offer').click();
  await expect(card).toContainText('confirm or revise by ' + day(2));
  await menu(page, 'Log out');
  await expect(page).toHaveURL(/index\.html$/);
  await switchTo(page, publisher);
  await expect(card).toContainText('Two full days above the fold');
  await expect(card).toContainText('Advertiser sends materials by ' + day(3));
  await card.getByText('Confirm booking').click();
  await card.getByText('View booking').click();
  const booked = page.locator('#booking-list article').first();
  await expect(booked).toContainText('Post ID or private proof also accepted');
  await expect(booked).toContainText('First article on home page');
  await expect(booked).toContainText('Public link and dated report');
  await expect(booked).toContainText('Two full days above the fold');
  await fits(page);
});
