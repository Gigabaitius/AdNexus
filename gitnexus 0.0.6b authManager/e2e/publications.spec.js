const { test, expect, login, menu, fits } = require('./fixtures');
const { marketplace } = require('../testing/marketplace');
const { approvedBooking, setWindow } = require('../testing/publications');
const { reserve } = require('../testing/reservations');

const section = (page, name) => page.getByRole('link', { name, exact: true }).click();
const panel = page => page.locator('#booking-list .publication');

async function signIn(page, user) {
  await login(page, user.username);
  await expect(page.locator('#username')).toHaveText(user.username);
}
async function fromNotice(page, user, title) {
  await menu(page, 'Log out');
  await expect(page).toHaveURL(/index\.html$/);
  await signIn(page, user);
  await section(page, 'Notifications');
  const notice = page.locator('#notice-list article').filter({ hasText: title }).first();
  await notice.getByText('View booking').click();
  await expect(panel(page).locator('.publication-entry').first()).toBeVisible();
}

test('publisher reports a live link, advertiser requests a correction and confirms the corrected post', async ({ page, baseURL }) => {
  const market = marketplace(baseURL);
  const publisher = await market.member('Host');
  const buyer = await market.member('Buyer');
  const item = await approvedBooking(market, buyer, publisher, true);
  const { database } = require('../testing/app');
  await setWindow(database, item);
  const first = 'https://posts.example.org/archive/' + 'a'.repeat(120);
  const fixed = 'https://example.com/city-guide';
  const external = [];
  page.on('request', request => {
    if (request.url() === first || request.url() === fixed) external.push(request.url());
  });
  await signIn(page, publisher);
  await section(page, 'Bookings');
  const publication = panel(page);
  const state = publication.locator('.ad-state');
  await expect(state).toHaveText('Ready for link');
  await publication.locator('summary').first().click();
  await expect(publication.getByText('Approved ad · Version 2')).toBeVisible();
  await publication.getByLabel('Publication URL').fill('javascript:alert(1)');
  await publication.getByText('Send publication link').click();
  await expect(publication.locator('[role=status]')).toContainText('HTTP');
  await publication.getByLabel('Publication URL').fill(first);
  await publication.getByLabel('Publisher note').fill('First attempt');
  await publication.getByText('Send publication link').click();
  await expect(state).toHaveText('Awaiting review');
  await expect(publication.getByLabel('Publication URL')).toHaveCount(0);
  await fits(page);

  await fromNotice(page, buyer, 'Publication ready for review');
  const link = publication.locator('a').first();
  await expect(link).toHaveAttribute('href', first);
  await expect(link).toHaveAttribute('rel', /noopener noreferrer/);
  await expect(publication.locator('.host-warning')).toContainText('posts.example.org');
  await expect(publication).toContainText('First attempt');
  await expect(publication).toContainText('Not independently verified');
  await expect(publication).toContainText('Evidence submitted');
  await expect(publication.locator('time')).toContainText('UTC');
  await publication.getByText('Request corrections').click();
  await expect(publication.getByLabel('Advertiser comment')).toBeFocused();
  await publication.getByLabel('Advertiser comment').fill('Use the public post, please.');
  await publication.getByText('Request corrections').click();
  await expect(state).toHaveText('Corrections requested');
  await fits(page);

  await fromNotice(page, publisher, 'Publication corrections requested');
  await expect(publication).toContainText('Use the public post, please.');
  await expect(publication.getByLabel('Publication URL')).toHaveValue(first);
  await publication.getByLabel('Publication URL').fill(fixed);
  await publication.getByText('Resubmit link').click();
  await expect(state).toHaveText('Awaiting review');
  await fromNotice(page, buyer, 'Publication ready for review');
  await expect(link).toHaveAttribute('href', fixed);
  await expect(publication.locator('.host-warning').first()).not.toBeVisible();
  await publication.getByText('Confirm publication').click();
  await expect(state).toHaveText('Confirmed');
  await expect(page.locator('#booking-list .report .ad-state')).toHaveText('Awaiting end');
  await expect(publication.locator('form')).toHaveCount(0);
  await fromNotice(page, publisher, 'Publication confirmed');
  await expect(state).toHaveText('Confirmed');
  await publication.getByText('Previous submissions').click();
  const previous = publication.locator('.publication-history');
  await expect(previous.locator('a')).toHaveAttribute('href', first);
  await expect(previous).toContainText('Use the public post, please.');
  await expect(publication.locator('form')).toHaveCount(0);
  expect(external).toEqual([]);
  await fits(page);
});

test('approval updates readiness immediately and publication filters match the scheduled booking', async ({ page, baseURL }) => {
  const { member, api, publish } = marketplace(baseURL);
  const publisher = await member('Host');
  const buyer = await member('Buyer');
  const item = await reserve(api, buyer, publisher, await publish(publisher));
  const result = await api('campaigns/bookings/' + item.id + '/creative', buyer.token,
    { action: 'submit', revision: 0, headline: 'City guide', body: 'Walk the old town',
      cta: 'Visit', landing_url: 'https://example.com/guide' }, 'PUT');
  expect(result.status).toBe(200);
  await signIn(page, publisher);
  await section(page, 'Bookings');
  const publication = panel(page);
  await publication.locator('summary').first().click();
  await expect(publication.locator('.ad-state')).toHaveText('Awaiting ad approval');
  const creative = page.locator('#booking-list .creative');
  await creative.locator('summary').first().click();
  await creative.getByText('Approve ad').click();
  await expect(publication.locator('.ad-state')).toHaveText('Awaiting start');
  await expect(publication).toContainText('Approved ad · Version 1');
  await expect(publication.locator('form')).toHaveCount(0);
  const filters = page.locator('#booking-filters');
  async function filter(status) {
    if (!await filters.isVisible()) await page.locator('#booking-search summary').click();
    await filters.getByLabel('Publication').selectOption(status);
    await filters.getByText('Apply filters').click();
  }
  await filter('submitted');
  await expect(page.locator('#booking-list')).toContainText('No bookings found');
  await filter('scheduled');
  await expect(publication.locator('.ad-state')).toHaveText('Awaiting start');
  await fits(page);
});
