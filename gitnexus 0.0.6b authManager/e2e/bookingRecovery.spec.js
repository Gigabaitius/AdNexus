const { test, expect, login, fits } = require('./fixtures');
const { marketplace, day } = require('../testing/marketplace');
const { reserve } = require('../testing/reservations');
const { approvedBooking, setWindow } = require('../testing/publications');
const { confirmedPlacement } = require('../testing/reports');

async function pair(baseURL) {
  const market = marketplace(baseURL);
  const buyer = await market.member('Buyer');
  const owner = await market.member('Owner');
  return {market,api:market.api,buyer,owner,db:require('../testing/app').database};
}
async function open(page,user,item,section) {
  await login(page,user.username);
  await expect(page.locator('#username')).toHaveText(user.username);
  await page.goto('/pages/account.html#bookings/'+item.id+'/'+section);
  return page.locator('#booking-list .reservation');
}
async function reported(baseURL) {
  const context = await pair(baseURL);
  const {db,market,buyer,owner,api} = context;
  const item = await confirmedPlacement(db,market,buyer,owner);
  const url = 'campaigns/bookings/'+item.id+'/report';
  const sent = await api(url,owner.token,{publication_id:item.publicationId,previous_id:null,
    impressions:300,clicks:6,conversions:2,source:'Daily stats',proposed_amount:25,note:'Partial delivery'});
  expect(sent.status).toBe(201);
  return {...context,item,url,submission_id:sent.data.id};
}

test('the first cancellation decision survives another tab and restores the reserve once', async ({page,context,baseURL}) => {
  const {market,buyer,owner,api} = await pair(baseURL);
  const item = await reserve(api,buyer,owner,await market.publish(owner));
  const result = await api('campaigns/bookings/'+item.id+'/changes',owner.token,{kind:'cancel',previous_id:null});
  expect(result.status).toBe(201);
  const card = await open(page,buyer,item,'change');
  await expect(card.getByText('Decline change')).toBeVisible();
  const second = await context.newPage();
  await second.goto(page.url());
  await second.getByText('Approve cancellation').click();
  await expect(second.locator('#booking-list')).toContainText('Remaining budget 100.00 EUR');
  await card.getByText('Decline change').click();
  await expect(card).toContainText('Latest change · approved');
  await expect(card).toContainText('Remaining budget 100.00 EUR');
  await expect(card.locator('.pending-change')).toHaveCount(0);
  await expect(card.locator('.badge').first()).toHaveText('Cancelled');
  await fits(page);
});

test('a report confirmed elsewhere replaces the stale correction form and keeps the unsent comment', async ({page,baseURL}) => {
  const {item,url,api,buyer,submission_id} = await reported(baseURL);
  const card = await open(page,buyer,item,'report');
  const panel = card.locator('.report');
  await panel.getByLabel('Advertiser comment').fill('My unfinished question');
  expect((await api(url+'/review',buyer.token,{submission_id,decision:'confirmed',
    comment:'Agreed reduction for shortfall',acceptance:{amount:25,event_id:null,reviewed:true}})).status).toBe(200);
  await panel.getByRole('button', { name: 'Request corrections', exact: true }).click();
  await expect(panel.locator('.ad-state')).toHaveText('Confirmed');
  await expect(card).toContainText('Remaining budget 75.00 EUR');
  await expect(panel.getByText('Confirm report')).toHaveCount(0);
  await card.getByText('Previous form values').click();
  await expect(card.locator('.previous-input')).toContainText('My unfinished question');
  await fits(page);
});

test('an overnight review cutoff blocks the old confirmation until the independent case opens', async ({page,baseURL}) => {
  const {item,buyer,db,submission_id} = await reported(baseURL);
  const card = await open(page,buyer,item,'report');
  await expect(card.getByText('Confirm report')).toBeVisible();
  await setWindow(db,item,-7,-6);
  await db.run("UPDATE booking_reports SET submitted_at=now()-interval '96 hours' WHERE id=$1",[submission_id]);
  await card.getByLabel('Advertiser comment').fill('Shortfall reflected in revised price');
  await card.getByLabel('I reviewed the evidence').check();
  await card.getByText('Confirm report').click();
  await expect(card).toContainText('Deadline passed on '+day(-1)+' UTC');
  await expect(card.getByText('Confirm report')).toHaveCount(0);
  await expect(card.locator('.report .ad-state')).toHaveText('Locked for settlement');
  await expect(card).toContainText('Remaining budget 59.75 EUR');
  await require('../backend/services/campaign/settlement').sweep();
  await page.reload();
  await expect(card.locator('.settlement')).toContainText('Under review');
  await expect(card.getByText('Add statement')).toBeVisible();
  await expect(card).toContainText('Remaining budget 59.75 EUR');
  await fits(page);
});

test('session revocation during publication review returns to the current evidence and never repeats a decision', async ({page,baseURL}) => {
  const {market,buyer,owner,api,db} = await pair(baseURL);
  const item = await approvedBooking(market,buyer,owner);
  await setWindow(db,item);
  const url = 'campaigns/bookings/'+item.id+'/publication';
  const submitted = await api(url,owner.token,{creative_version:1,previous_id:null,publication_url:'https://example.com/post'});
  expect(submitted.status).toBe(201);
  await login(page,buyer.username);
  await page.getByRole('link',{name:'Bookings',exact:true}).click();
  const panel = page.locator('#booking-list .publication');
  await panel.locator('summary').first().click();
  await expect(panel.getByText('Confirm publication')).toBeVisible();
  const {sessions} = await api('users/sessions',buyer.token);
  const browser = sessions.find(s=>!s.current);
  expect((await api('users/sessions/'+browser.id,buyer.token,undefined,'DELETE')).status).toBe(200);
  await panel.getByText('Confirm publication').click();
  await expect(page).toHaveURL(/login\.html$/);
  expect((await api(url+'/review',buyer.token,{submission_id:submitted.data.id,
    decision:'changes_requested',comment:'Add a readable link'})).status).toBe(200);
  await login(page,buyer.username);
  await expect(page).toHaveURL(new RegExp('#bookings/'+item.id+'/publication$'));
  await expect(panel.getByText('Add a readable link')).toBeVisible();
  await expect(panel.getByText('Confirm publication')).toHaveCount(0);
  await fits(page);
});

test('returning a report immediately switches the deadline to the publisher', async ({page,baseURL}) => {
  const {item,buyer,db,submission_id} = await reported(baseURL);
  await db.run("UPDATE booking_reports SET submitted_at=now()-interval '48 hours' WHERE id=$1",[submission_id]);
  const card = await open(page,buyer,item,'report');
  await expect(card).toContainText('Advertiser reviews report by '+day(1)+' UTC');
  const panel = card.locator('.report');
  await panel.getByLabel('Advertiser comment').fill('Please include Friday');
  await panel.getByRole('button', { name: 'Request corrections', exact: true }).click();
  await expect(panel.locator('.ad-state')).toHaveText('Corrections requested');
  await expect(card).toContainText('Publisher corrects report by '+day(3)+' UTC');
  await expect(card).not.toContainText('Advertiser reviews report by');
  await fits(page);
});

test('lost cancellation response and failed first read never result in a second approval', async ({page,baseURL}) => {
  const {market,buyer,owner,api} = await pair(baseURL);
  const item = await reserve(api,buyer,owner,await market.publish(owner));
  const result = await api('campaigns/bookings/'+item.id+'/changes',owner.token,{kind:'cancel',previous_id:null});
  expect(result.status).toBe(201);
  const card = await open(page,buyer,item,'change');
  await expect(card.getByText('Approve cancellation')).toBeVisible();
  let writes = 0;
  let lostRead = false;
  await page.route('**/api/campaigns/bookings**',async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'POST' && url.pathname.endsWith('/'+item.id+'/decision')) {
      writes++;
      await route.fetch();
      return route.abort('failed');
    }
    if (writes && !lostRead && req.method() === 'GET' && url.searchParams.get('id') === String(item.id)) {
      lostRead = true;
      return route.abort('failed');
    }
    return route.fallback();
  });
  await card.getByText('Approve cancellation').click();
  await page.locator('#booking-list').getByRole('button',{name:'Retry update'}).click();
  await expect(card).toContainText('Latest change · approved');
  await expect(card).toContainText('Remaining budget 100.00 EUR');
  await expect(card.getByText('Approve cancellation')).toHaveCount(0);
  expect(writes).toBe(1);
});

test('opening a dispute after the other party shows the existing case and retains the unsent explanation', async ({page,baseURL}) => {
  const {item,buyer,owner,api} = await reported(baseURL);
  const card = await open(page,buyer,item,'settlement');
  const panel = card.locator('.settlement');
  await panel.getByLabel('Explanation and evidence').fill('Buyer draft details');
  const result = await api('campaigns/settlement/'+item.id,owner.token,
    {action:'open',case_id:null,note:'Publisher supplied evidence'});
  expect(result.status).toBe(201);
  await panel.getByText('Open dispute',{exact:true}).click();
  await expect(panel).toContainText('Publisher supplied evidence');
  await expect(panel.getByText('Add statement')).toBeVisible();
  await expect(panel.getByText('Open dispute',{exact:true})).toHaveCount(0);
  await card.getByText('Previous form values').click();
  await expect(card.locator('.previous-input')).toContainText('Buyer draft details');
  const outcome = await api('campaigns/settlement/'+item.id,buyer.token);
  expect(outcome.data.cases).toHaveLength(1);
  expect(outcome.data.cases[0].statements).toHaveLength(0);
  await fits(page);
});

test('late material can still be sent before placement and immediately transfers review to the owner', async ({page,baseURL}) => {
  const {db,market,buyer,owner,api} = await pair(baseURL);
  const item = await reserve(api,buyer,owner,await market.publish(owner),5,3,'native',{materialDays:3});
  await setWindow(db,item,1,3);
  const card = await open(page,buyer,item,'creative');
  const late = card.getByText(/Material deadline missed/);
  await expect(late).toBeVisible();
  await card.getByLabel('Headline').fill('Walking guide');
  await card.getByLabel('Ad text').fill('Explore the historic centre.');
  await card.getByText('Save ad draft').click();
  await expect(card.locator('.creative .ad-state')).toHaveText('Private draft');
  await expect(late).toBeVisible();
  await card.getByText('Send for review').click();
  await expect(card.locator('.creative .ad-state')).toHaveText('In review');
  await expect(late).toHaveCount(0);
  const tasks = async user => (await api('campaigns/tasks',user.token)).data.map(t => t.action);
  expect(await tasks(buyer)).toEqual([]);
  expect(await tasks(owner)).toEqual(['creative_review']);
  await fits(page);
});

test('a correction after an on-time first handoff does not show a missed deadline', async ({page,baseURL}) => {
  const {db,market,buyer,owner,api} = await pair(baseURL);
  const item = await reserve(api,buyer,owner,await market.publish(owner),5,1,'native',{materialDays:2});
  const path = 'campaigns/bookings/'+item.id+'/creative';
  const submitted = await api(path,buyer.token,{action:'submit',revision:0,headline:'Guide',
    body:'Walk through the old town',cta:'Join',landing_url:'https://example.com/guide'},'PUT');
  expect(submitted.status).toBe(200);
  await setWindow(db,item,1);
  await db.run('UPDATE booking_creatives SET submitted_at=$2 WHERE booking_id=$1',[item.id,day(-1)+'T23:59:59Z']);
  expect((await api(path+'/review',owner.token,{
    revision:1,decision:'changes_requested',comment:'Adjust title'
  })).status).toBe(200);
  const card = await open(page,buyer,item,'creative');
  await expect(card.locator('.creative .ad-state')).toHaveText('Changes requested');
  await expect(card).not.toContainText('Material deadline missed');
  await card.getByLabel('Headline').fill('Revised guide');
  await card.getByText('Save ad draft').click();
  await expect(card.locator('.creative .ad-state')).toHaveText('Private draft');
  await page.reload();
  await expect(card.locator('.creative .ad-state')).toHaveText('Private draft');
  await expect(card).not.toContainText('Material deadline missed');
});
