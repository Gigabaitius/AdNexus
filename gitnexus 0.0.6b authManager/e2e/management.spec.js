const { test, expect, login, menu, fits } = require('./fixtures');
const { marketplace, day } = require('../testing/marketplace');
const { reserve } = require('../testing/reservations');

async function prepare(baseURL) {
  const { api, member, publish } = marketplace(baseURL);
  const publisher = await member('Host');
  const buyer = await member('Travel');
  const platform = await publish(publisher);
  const booking = await reserve(api, buyer, publisher, platform);
  return { booking, buyer, publisher };
}
const section = (page, name) => page.getByRole('link', { name, exact: true }).click();
async function switchTo(page, user) {
  await menu(page, 'Log out');
  await expect(page).toHaveURL(/index\.html$/);
  await login(page, user.username);
  await expect(page.locator('#username')).toHaveText(user.username);
}

test('buyer filters bookings, requests a date change and publisher approves from a notification', async ({ page, baseURL }) => {
  const { booking, buyer, publisher } = await prepare(baseURL);
  await login(page, buyer.username);
  await section(page, 'Bookings');
  const filters = page.locator('#booking-filters');
  async function openFilters() {
    if (!await filters.isVisible()) await page.locator('#booking-search summary').click();
  }
  const card = page.locator('#booking-list article');
  await expect(card).toContainText('Remaining budget 59.75 EUR');
  await openFilters();
  await filters.getByLabel('My role').selectOption('advertiser');
  await filters.getByLabel('Status').selectOption('confirmed');
  await filters.getByLabel('From').fill(day(8));
  await filters.getByLabel('Through').fill(day(10));
  await filters.getByText('Apply filters').click();
  await expect(page.locator('#booking-list')).toContainText('No bookings found');
  await openFilters();
  await filters.getByLabel('From').fill(day(7));
  await filters.getByText('Apply filters').click();
  await expect(card).toContainText(booking.title);
  await card.getByText('Negotiation history').click();
  await expect(card.locator('li')).toHaveCount(5);
  await expect(card.locator('li').nth(1)).toContainText('40.25 EUR');
  await expect(card.locator('li').nth(2)).toContainText('45.00 EUR');
  await card.getByText('Request a change').click();
  await card.getByText('Availability calendar').click();
  if (day(1).slice(0, 7) !== day(6).slice(0, 7)) await card.getByLabel('Next month').click();
  await card.getByLabel('Available ' + day(6)).click();
  await expect(card.getByLabel('New end date')).toHaveValue(day(8));
  await card.getByLabel('Note (optional)').fill('Move by one day');
  await fits(page);
  await card.getByText('Request reschedule').click();
  await expect(page.locator('#booking-status')).toHaveText('Change requested');
  await openFilters();
  await filters.getByText('Clear').click();
  await expect(card.locator('.badge')).toHaveText('Change pending');
  await expect(card).toContainText('Withdraw change');
  await expect(card).not.toContainText('Approve reschedule');
  await switchTo(page, publisher);
  await section(page, 'Notifications');
  const note = page.locator('#notice-list article').filter({ hasText: 'Reschedule requested' });
  await note.getByText('View booking').click();
  await expect(page).toHaveURL(new RegExp('#bookings/' + booking.id + '$'));
  await expect(card).toContainText('Move by one day');
  await expect(card).not.toContainText('Remaining budget');
  await expect(card.locator('.reserved-terms')).toContainText(day(5) + ' — ' + day(7));
  await fits(page);
  await card.getByText('Approve reschedule').click();
  await expect(card.locator('.reserved-terms')).toContainText(day(6) + ' — ' + day(8));
  await page.reload();
  await expect(card.locator('.badge')).toHaveText('Confirmed');
  await section(page, 'Requests');
  const request = page.locator('#request-list article');
  await expect(request).toContainText(day(6) + ' — ' + day(8));
  await request.getByText('Negotiation history').click();
  await expect(request.locator('li').first()).toContainText('Booking rescheduled');
  await request.getByText('View booking').click();
  await expect(card).toContainText('40.25 EUR');
  await fits(page);
});

test('publisher withdraws then repeats cancellation and buyer sees the released budget', async ({ page, baseURL }) => {
  const { buyer, publisher } = await prepare(baseURL);
  await login(page, publisher.username);
  await section(page, 'Bookings');
  const card = page.locator('#booking-list article');
  async function cancel() {
    await card.getByText('Request a change').click();
    await card.getByLabel('Change type').selectOption('cancel');
    await expect(card.getByLabel('New start date')).toBeHidden();
    await card.getByText('Request cancellation').click();
    await expect(card.locator('.badge')).toHaveText('Change pending');
  }
  await cancel();
  await card.getByText('Withdraw change').click();
  await expect(card.locator('.badge')).toHaveText('Confirmed');
  await cancel();
  await switchTo(page, buyer);
  await section(page, 'Bookings');
  await expect(card).toContainText('Remaining budget 59.75 EUR');
  await card.getByText('Approve cancellation').click();
  await expect(card.locator('.badge')).toHaveText('Cancelled');
  await expect(card).toContainText('Remaining budget 100.00 EUR');
  await expect(card.getByText('Request a change')).toHaveCount(0);
  await card.getByText('Negotiation history').click();
  await expect(card.locator('li').first()).toContainText('Booking cancelled');
  await expect(card).toContainText('Cancellation withdrawn');
  await fits(page);
  await section(page, 'Campaigns');
  await expect(page.locator('#campaign-brief')).toContainText('Accepted 0.00 EUR · Reserved 0.00 EUR · Remaining 100.00 EUR');
  await section(page, 'Requests');
  await page.getByRole('button', { name: 'Sent', exact: true }).click();
  await expect(page.locator('#request-list article')).toContainText('Booking cancelled. Dates released.');
  await fits(page);
});
