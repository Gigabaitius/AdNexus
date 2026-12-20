const { test, expect, login, fits } = require('./fixtures');
const { marketplace, day } = require('../testing/marketplace');
const { reserve } = require('../testing/reservations');
const { boundary, sampleCalendar } = require('../testing/placementCalendar');

const month = offset => day(offset).slice(0, 7);
const cell = (page, offset) => page.locator('#calendar-days [data-day="' + day(offset) + '"]');
const list = page => page.locator('#calendar-agenda');

async function open(page, user) {
  await login(page, user.username);
  await page.getByRole('link', { name: 'Calendar', exact: true }).click();
  await expect(page.locator('#calendar-month')).toHaveValue(month(0));
  await expect(cell(page, 0)).toHaveAttribute('aria-current', 'date');
}

async function goTo(page, period) {
  const picker = page.locator('#calendar-month');
  await picker.fill(period);
  await expect(page.locator('#calendar-days button').first()).toHaveAttribute('data-day', period + '-01');
}

test('the calendar combines roles, filters a day and keeps its selection across booking details', async ({ page, baseURL }) => {
  const { user, site, own, outgoing, start } = await sampleCalendar(marketplace(baseURL));
  await open(page, user);
  await page.getByRole('button', { name: 'Next month' }).click();
  await expect(cell(page, start - 1)).toHaveClass(/has-bookings/);
  await page.getByRole('button', { name: 'Next month' }).click();
  await expect(cell(page, start).locator('.calendar-count')).toHaveText('2');
  await expect(page.locator('#calendar-totals')).toHaveText('2 bookings · 2 booked days');
  await expect(list(page).locator('li')).toHaveCount(2);
  await fits(page);
  await cell(page, start + 1).click();
  await expect(list(page).locator('li')).toHaveCount(1);
  await expect(list(page)).toContainText(site.name);
  await page.locator('#calendar-all').click();
  await expect(list(page).locator('li')).toHaveCount(2);
  await page.locator('#calendar-platform').selectOption(String(own.id));
  await expect(list(page).locator('li')).toHaveCount(1);
  await expect(list(page)).toContainText(own.name);
  await page.locator('#calendar-role').selectOption('advertiser');
  await expect(list(page)).toContainText(site.name);
  const platform = page.locator('#calendar-platform');
  await expect(platform).toHaveValue('');
  await expect(platform.locator('option')).toHaveCount(2);
  await platform.selectOption(String(site.id));
  await cell(page, start).click();
  await expect(cell(page, start)).toHaveAttribute('aria-pressed', 'true');
  await list(page).getByRole('link').click();
  await expect(page).toHaveURL(new RegExp('#bookings/' + outgoing.id + '$'));
  await expect(page.locator('#booking-list h3')).toHaveText(outgoing.title);
  await page.getByRole('link', { name: 'Back to calendar' }).click();
  await expect(list(page)).toContainText(outgoing.title);
  await expect(platform).toHaveValue(String(site.id));
  await expect(page.locator('#calendar-role')).toHaveValue('advertiser');
  await expect(cell(page, start)).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Previous month' }).click();
  await expect(cell(page, start - 1)).toHaveClass(/has-bookings/);
  await expect(page.locator('#calendar-all')).toBeHidden();
  await fits(page);
});

test('the calendar tracks pending changes, moves across months and releases approved cancellations', async ({ page, baseURL }) => {
  const market = marketplace(baseURL);
  const owner = await market.member('Host');
  const buyer = await market.member('Buyer');
  const site = await market.publish(owner);
  const start = boundary();
  const item = await reserve(market.api, buyer, owner, site, start - 3, 2);
  const path = 'campaigns/bookings/' + item.id;
  const move = await market.api(path + '/changes', buyer.token,
    { previous_id: null, kind: 'reschedule', start_date: day(start) });
  expect(move.status).toBe(201);
  await open(page, owner);
  await goTo(page, month(start - 1));
  await expect(page.locator('#calendar-pending')).toBeVisible();
  await expect(page.locator('#calendar-days .has-change')).toHaveCount(2);
  await expect(list(page)).toContainText('Move requested');
  await list(page).getByRole('link').click();
  await page.getByRole('button', { name: 'Approve reschedule' }).click();
  await expect(page.locator('#booking-status')).toContainText('Change approved');
  await page.locator('#back-to-calendar').click();
  await expect(list(page)).toContainText('No bookings this month');
  await expect(page.locator('#calendar-days .has-bookings')).toHaveCount(0);
  await page.locator('#calendar-next').click();
  await expect(list(page)).toContainText('Confirmed');
  await expect(cell(page, start)).toHaveClass(/has-bookings/);
  const cancel = await market.api(path + '/changes', buyer.token, { previous_id: move.data.id, kind: 'cancel' });
  expect(cancel.status).toBe(201);
  await page.locator('#calendar-refresh').click();
  await expect(list(page)).toContainText('Cancellation requested');
  await list(page).getByRole('link').click();
  await page.getByRole('button', { name: 'Approve cancellation' }).click();
  await expect(page.locator('#booking-status')).toContainText('Change approved');
  await page.locator('#back-to-calendar').click();
  await expect(list(page)).toContainText('No bookings this month');
  await expect(page.locator('#calendar-totals')).toHaveText('0 bookings · 0 booked days');
  await fits(page);
});

test('empty months support leap days, year navigation, failed load recovery and today', async ({ page, baseURL }) => {
  await open(page, await marketplace(baseURL).member('Reader'));
  await goTo(page, '2024-02');
  const days = page.locator('#calendar-days button');
  await expect(days).toHaveCount(29);
  await expect(days.first()).toHaveCSS('grid-column-start', '4');
  await days.first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(days.nth(7)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(page.locator('#agenda-title')).toContainText('9 Feb 2024');
  await expect(days.nth(8)).toBeFocused();
  await days.last().click();
  await expect(page.locator('#agenda-title')).toContainText('29 Feb 2024');
  await expect(list(page)).toHaveText('No bookings on this day.');
  await goTo(page, '2024-12');
  await page.locator('#calendar-next').click();
  await expect(days.first()).toHaveAttribute('data-day', '2025-01-01');
  await page.route('**/api/campaigns/calendar?*', route => route.abort(), { times: 1 });
  await page.locator('#calendar-refresh').click();
  await expect(page.locator('#calendar-status')).toContainText('Unable to load');
  await expect(page.locator('#calendar-content')).toBeHidden();
  await page.locator('#calendar-refresh').click();
  await expect(page.locator('#calendar-content')).toBeVisible();
  await page.locator('#calendar-today').click();
  await expect(cell(page, 0)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#calendar-month')).toHaveValue(month(0));
  await fits(page);
});

test('the month grid remains complete on page two and refresh recovers after the last row is cancelled', async ({ page, baseURL }) => {
  const market = marketplace(baseURL);
  const publisher = await market.member('Host');
  const buyer = await market.member('Buyer');
  const site = await market.publish(publisher);
  const start = boundary();
  const items = [];
  for (let n = 0; n < 11; n++) items.push(await reserve(market.api, buyer, publisher, site, start + n, 1));
  await open(page, publisher);
  await goTo(page, month(start));
  await expect(list(page).locator('li')).toHaveCount(10);
  await list(page).getByRole('button', { name: 'Next' }).click();
  const last = items.at(-1);
  await expect(list(page)).toContainText(last.title);
  await expect(page.locator('#calendar-days .has-bookings')).toHaveCount(11);
  const path = 'campaigns/bookings/' + last.id;
  const cancel = await market.api(path + '/changes', buyer.token, { previous_id: null, kind: 'cancel' });
  expect(cancel.status).toBe(201);
  expect((await market.api(path + '/decision', publisher.token,
    { change_id: cancel.data.id, decision: 'approved' })).status).toBe(200);
  await page.locator('#calendar-refresh').click();
  await expect(list(page).locator('li')).toHaveCount(10);
  await expect(list(page)).not.toContainText(last.title);
  await expect(page.locator('#calendar-days .has-bookings')).toHaveCount(10);
  await expect(list(page).getByRole('button', { name: 'Previous' })).toHaveCount(0);
  await fits(page);
});
