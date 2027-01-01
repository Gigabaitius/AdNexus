const { test, expect, login, menu, fits } = require('./fixtures');
const { marketplace, day, password } = require('../testing/marketplace');
const { confirmedPlacement } = require('../testing/reports');

async function prepare(baseURL) {
  const market = marketplace(baseURL);
  const publisher = await market.member('Host');
  const buyer = await market.member('Brand');
  const item = await confirmedPlacement(require('../testing/app').database, market, buyer, publisher);
  return { market, publisher, buyer, item };
}

async function booking(page, user, id) {
  await login(page, user.username);
  await expect(page.locator('#username')).toHaveText(user.username);
  await page.goto('/pages/account.html#bookings/' + id);
  return page.locator('#booking-list');
}
async function logout(page) {
  await menu(page,'Log out');
  await expect(page).toHaveURL(/index\.html$/);
}

test('publisher proposes a partial amount, advertiser accepts and closes the campaign', async ({ page,baseURL }) => {
  const { publisher,buyer,item } = await prepare(baseURL);
  const card = await booking(page,publisher,item.id);
  const report = card.locator('.report');
  await report.locator('summary').first().click();
  await report.getByLabel('Impressions', { exact:true }).fill('1000');
  await report.getByLabel('Clicks', { exact:true }).fill('40');
  await report.getByLabel('Actions', { exact:true }).fill('6');
  await report.getByLabel('Source of figures').fill('Publisher analytics');
  await report.getByLabel('Amount for acceptance').fill('25.50');
  await report.getByLabel('Publisher note').fill('Partial delivery agreed.');
  await report.getByText('Send report').click();
  await expect(report.locator('.report-entry')).toContainText('25.50 EUR');
  await logout(page);
  await booking(page,buyer,item.id);
  await expect(report.locator('.report-entry')).toContainText('Publisher analytics');
  await report.getByText('Confirm report').click();
  await expect(report.getByLabel('I reviewed the evidence')).not.toBeChecked();
  await expect(report).toContainText('Approval releases 14.75 EUR');
  await report.getByLabel('Advertiser comment').fill('Agreed amount reflects reduced delivery');
  await report.getByLabel('I reviewed the evidence').check();
  await report.getByText('Confirm report').click();
  await expect(card).toContainText('Remaining budget 74.50 EUR');
  await page.getByRole('link',{ name:'Campaigns',exact:true }).click();
  const brief = page.locator('#campaign-brief');
  await brief.locator('.settlement summary').click();
  await expect(brief).toContainText('Partially accepted · 25.50 EUR');
  await expect(brief).toContainText('Accepted 25.50 EUR · Reserved 0.00 EUR · Remaining 74.50 EUR');
  await brief.getByText('Close campaign').click();
  await expect(brief).toContainText('Campaign closed');
  await expect(brief.getByText('Close campaign')).toHaveCount(0);
  await fits(page);
});

test('both sides see the dispute, evidence, ruling and appeal option', async ({ page,baseURL }) => {
  // Four sign-ins across three roles, including a return via an old decision link.
  test.setTimeout(60000);
  const { buyer,publisher,item,market } = await prepare(baseURL);
  await require('../testing/app').database.run(`UPDATE booking_creatives SET submitted_at=now()-interval '3 days',
    reviewed_at=now()-interval '2 days' WHERE booking_id=$1`,[item.id]);
  const card = await booking(page,buyer,item.id);
  const panel = card.locator('.settlement');
  await panel.locator('summary').first().click();
  await panel.getByLabel('Explanation and evidence').fill('Removed after first hour');
  await panel.getByText('Open dispute',{exact:true}).click();
  await expect(panel).toContainText('Under review');
  await logout(page);
  await login(page, 'DemoAdmin');
  await expect(page.locator('.admin-main')).toBeVisible();
  await menu(page, 'My account');
  await page.getByRole('link',{ name:'Review',exact:true }).click();
  const dispute = page.locator('#dispute-queue article').filter({ hasText:item.title });
  await dispute.locator('summary').first().click();
  await expect(dispute).toContainText('Removed after first hour');
  await dispute.getByText('Evidence at opening').click();
  await expect(dispute.locator('.settlement-evidence')).toContainText('Ad 1 · approved');
  await dispute.getByLabel('Outcome').selectOption('partial');
  await dispute.getByLabel('Accepted amount').fill('10.25');
  await dispute.getByLabel('Responsibility').selectOption('publisher');
  const time = dispute.getByLabel('Published at (UTC)');
  await expect(time).toBeHidden();
  await dispute.getByLabel('I verified the time').check();
  await time.fill(day(-1)+'T12:15:23');
  await dispute.getByLabel('Where did you verify').fill('Timestamp in the post header');
  await fits(page);
  await dispute.getByLabel('Basis for amount').selectOption('records');
  await dispute.getByLabel('Supporting records or agreement').fill('Post history and channel delivery log');
  await dispute.getByLabel('From (UTC)').fill(day(-1)+'T12:15:23');
  await dispute.getByLabel('Until (UTC)').fill(day(-1)+'T12:15:24');
  await dispute.getByText('Add interval').click();
  await dispute.getByLabel('From (UTC)').last().fill(day(-1)+'T13:00');
  await dispute.getByLabel('Until (UTC)').last().fill(day(-1)+'T14:00');
  await dispute.getByLabel('Decision and reasons').fill('Partial delivery verified');
  await fits(page);
  const path = 'campaigns/settlement/'+item.id;
  const { case_id } = (await market.api(path,publisher.token)).data;
  expect((await market.api(path,publisher.token,{case_id,action:'statement',note:'Updated publication log'})).status).toBe(201);
  await dispute.getByText('Record decision').click();
  await expect(dispute.locator('mark')).toHaveText('New statement · publisher');
  await expect(dispute.getByRole('alert')).toContainText('Updated publication log');
  await expect(dispute.getByLabel('Decision and reasons')).toHaveValue('Partial delivery verified');
  await expect(dispute.getByLabel('Accepted amount')).toHaveValue('10.25');
  await expect(dispute.getByLabel('From (UTC)')).toHaveCount(2);
  const checked = dispute.getByLabel('I reviewed the new evidence');
  await expect(checked).not.toBeChecked();
  await checked.check();
  await dispute.getByText('Record decision').click();
  await expect(dispute).toHaveCount(0);
  await logout(page);
  await login(page,publisher.username);
  await page.getByRole('link', {name:'Tasks', exact:true}).click();
  await page.locator('#task-stage').selectOption('settlement');
  const task = page.locator('#task-list').getByRole('link',{name:/Appeal optional/});
  await expect(task).toContainText('Last day to appeal');
  const link = '#bookings/' + item.id + '/settlement';
  await expect(task).toHaveAttribute('href', link);
  await task.click();
  await expect(card.locator('.booking-deadline')).toContainText('Appeal optional through');
  await expect(panel).toContainText('Partial delivery verified');
  await expect(panel).toContainText('Documented time · 1 h 0 min 1 s');
  await expect(panel).toContainText('Last day to appeal');
  await expect(panel).toContainText('Timestamp in the post header');
  await expect(panel).toContainText('Open to appeal');
  await panel.getByLabel('Explanation and evidence').fill('Additional publication record');
  await panel.getByText('Appeal decision',{exact:true}).click();
  await expect(panel).toContainText('Appeal under review');
  await expect(panel).toContainText('Original decision under appeal');
  await expect(card.locator('.booking-deadline')).toContainText('The full amount stays reserved');
  await logout(page);
  await login(page,buyer.username);
  await page.getByRole('link', {name:'Tasks', exact:true}).click();
  await expect(page.locator('#task-list')).toContainText('all caught up');
  await page.goto('/pages/account.html' + link);
  await expect(card.locator('.booking-deadline')).toContainText('Awaiting an independent appeal decision');
  await expect(panel.getByText('Appeal decision',{exact:true})).toHaveCount(0);
  await expect(panel).toContainText('Partial delivery verified');
  await fits(page);
});

test('the final journal labels publication, evidence and confirmation separately', async ({page,baseURL}) => {
  const {market,buyer,item} = await prepare(baseURL);
  const db = require('../testing/app').database;
  await db.run(`UPDATE booking_creatives SET submitted_at=now()-interval '3 days',
    reviewed_at=now()-interval '2 days' WHERE booking_id=$1`,[item.id]);
  const root = 'campaigns/settlement/';
  const opened = await market.api(root+item.id,buyer.token,{action:'open',case_id:null,note:'Check actual time'});
  const admin = await market.api('users/login',null,{usernameOrEmail:'DemoAdmin',password});
  const result = await market.api(root+'reviews/'+item.id,admin.accessToken,{
    case_id:opened.data.id,outcome:'fulfilled',fault:'none',amount:40.25,note:'Placement confirmed',
    publication_time:{publication_id:item.publicationId,verified:true,published_at:day(-1)+'T10:15:23Z',
      source:'Timestamp in the post header'}
  });
  expect(result.status).toBe(200);
  await db.run('UPDATE booking_disputes SET appeal_until=$2 WHERE id=$1',[opened.data.id,day(-1)]);
  const card = await booking(page,buyer,item.id);
  const panel = card.locator('.publication');
  await panel.locator('summary').first().click();
  const entry = panel.locator('.publication-entry');
  await expect(entry).toContainText('Published · Verified by reviewer');
  await expect(entry).toContainText('Timestamp in the post header');
  await expect(entry).toContainText('Evidence submitted');
  await expect(entry).toContainText('Advertiser · Confirmed');
  await expect(entry.locator('time')).toHaveCount(3);
  await expect(entry.locator('time').first()).toContainText('10:15:23');
  await fits(page);
});

test('without a confirmed publication the reviewer must verify a source for both full and partial price', async ({page,baseURL}) => {
  test.setTimeout(60000);
  const market = marketplace(baseURL);
  const publisher = await market.member('Host');
  const buyer = await market.member('Brand');
  const { reserve } = require('../testing/reservations');
  const { setWindow } = require('../testing/publications');
  const item = await reserve(market.api,buyer,publisher,await market.publish(publisher),7,1,
    'native',{volume:1000,basis:'volume',source:'Partner statistics'});
  await setWindow(require('../testing/app').database,item,-1);
  const path = 'campaigns/settlement/'+item.id;
  expect((await market.api(path,buyer.token,{action:'open',case_id:null,note:'No proof delivered'})).status).toBe(201);
  await login(page,'DemoAdmin');
  await expect(page.locator('.admin-main')).toBeVisible();
  await menu(page,'My account');
  await page.getByRole('link',{name:'Review',exact:true}).click();
  const card = page.locator('#dispute-queue article').filter({hasText:item.title});
  await card.locator('summary').first().click();
  await card.getByText('Evidence at opening').click();
  await expect(card).toContainText('Advertising object · Version 1');
  await expect(card).toContainText('https://example.com/guide');
  const outcome = card.getByLabel('Outcome');
  const save = card.getByText('Record decision',{exact:true});
  const requests = [];
  page.on('request',request=>{
    if (request.method()==='POST' && request.url().endsWith('/settlement/reviews/'+item.id)) requests.push(request);
  });
  await card.getByLabel('Decision and reasons').fill('Compensation confirmed by both parties');
  for (const choice of ['partial','fulfilled']) {
    await outcome.selectOption(choice);
    if (choice==='partial') await card.getByLabel('Accepted amount').fill('0.01');
    await expect(card.getByLabel('Basis for amount')).toBeVisible();
    await save.click();
    await expect(card.getByLabel('Basis for amount')).toBeFocused();
  }
  await card.getByLabel('Basis for amount').selectOption('other');
  await card.getByLabel('Supporting records or agreement').fill('Settlement agreement dated 12 March, clause 3');
  await card.getByLabel('Reason for the amount').selectOption('compensation');
  const verified = card.getByLabel('I verified the supporting source');
  await save.click();
  await expect(verified).toBeFocused();
  expect(requests).toHaveLength(0);
  await fits(page);
  await verified.check();
  await save.click();
  await expect(card).toHaveCount(0);
  expect(requests).toHaveLength(1);
  const decision = (await market.api(path,publisher.token)).data.cases[0];
  expect(decision.delivery_basis.purpose).toBe('compensation');
  expect(decision.amount).toBe(40.25);
});
