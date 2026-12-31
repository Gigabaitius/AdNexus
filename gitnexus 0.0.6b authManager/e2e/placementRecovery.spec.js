const { test, expect, login, fits } = require('./fixtures');
const { marketplace, day } = require('../testing/marketplace');
const { reserve } = require('../testing/reservations');
const { approvedBooking, setWindow } = require('../testing/publications');

async function pair(baseURL, approved=false) {
  const market = marketplace(baseURL);
  const {api,member,publish} = market;
  const owner = await member('Owner');
  const buyer = await member('Buyer');
  let item;
  if (approved) item = await approvedBooking(market,buyer,owner);
  else {
    const site = await publish(owner);
    item = await reserve(api,buyer,owner,site,9,3,'native',{materialDays:3});
    item.siteId = site.id;
  }
  const url = 'campaigns/bookings/'+item.id;
  async function lost() {
    expect((await api('platforms/'+item.siteId+'/status',owner.token,{action:'report_loss'})).status).toBe(200);
  }
  async function move() {
    const result = await api(url+'/changes',buyer.token,{kind:'reschedule',previous_id:null,start_date:day(4)});
    expect(result.status).toBe(201);
    return result.data.id;
  }
  return {api,owner,buyer,url,item,lost,move,db:require('../testing/app').database};
}
async function openTask(page,user,action) {
  await login(page,user.username);
  await page.getByRole('link',{name:'Tasks',exact:true}).click();
  await page.locator('#task-list').getByRole('link',{name:action}).click();
  return page.locator('#booking-list .reservation');
}

test('a stale approval after loss of access shows the owner how to restore access without approving the ad',async ({page,baseURL}) => {
  const {api,buyer,owner,url,lost,item} = await pair(baseURL);
  const ad = {action:'submit',revision:0,headline:'Our city',body:'Walking tour',cta:'Visit',landing_url:'https://example.com/guide'};
  expect((await api(url+'/creative',buyer.token,ad,'PUT')).status).toBe(200);
  const card = await openTask(page,owner,/Review ad creative/);
  await expect(card.getByText('Approve ad')).toBeVisible();
  await lost();
  await card.getByText('Approve ad').click();
  await expect(card.locator('.access-loss')).toContainText('Publisher reported loss of access');
  await expect(card.getByText('Approve ad')).toHaveCount(0);
  await expect(card.locator('.creative .ad-state')).toHaveText('In review');
  await fits(page);
  await card.getByText('Verify restored access in Platforms').click();
  await expect(page.locator('#owner-list')).toContainText('Access lost');
  expect((await api('campaigns/bookings?id='+item.id,buyer.token)).data[0].budget_remaining).toBe('59.75');
});

test('a date change that becomes impossible keeps the original dates and offers a decline instead of a retry loop',async ({page,baseURL}) => {
  const {db,owner,move,item} = await pair(baseURL);
  await move();
  const card = await openTask(page,owner,/Review date change/);
  await expect(card).toContainText('Respond by '+day(1)+' UTC');
  await db.run('INSERT INTO platform_blocked_days(platform_id,day) VALUES ($1,$2)',[item.siteId,day(5)]);
  await card.getByText('Approve reschedule').click();
  await expect(card.locator('.pending-change')).toContainText('The proposed dates are no longer available.');
  await expect(card.getByText('Approve reschedule')).toHaveCount(0);
  await card.getByText('Decline change').click();
  await expect(card.locator('.pending-change')).toHaveCount(0);
  await expect(card.locator('.reserved-terms')).toContainText(day(9)+' — '+day(11));
  await fits(page);
});

test('a stale reschedule approval explains the new minimum and keeps decline available',async ({page,baseURL}) => {
  const {api,owner,move,item} = await pair(baseURL);
  await move();
  const card = await openTask(page,owner,/Review date change/);
  await expect(card.getByText('Approve reschedule')).toBeVisible();
  expect((await api('platforms/'+item.siteId+'/pricing',owner.token,{minimum_duration_days:4},'PUT')).status).toBe(200);
  await card.getByText('Approve reschedule').click();
  await expect(card.locator('.pending-change')).toContainText('at least 4 days');
  await expect(card.getByText('Approve reschedule')).toHaveCount(0);
  await card.getByText('Decline change').click();
  await expect(card.locator('.pending-change')).toHaveCount(0);
  await expect(card.locator('.reserved-terms')).toContainText(day(9)+' — '+day(11));
  await expect(card.getByLabel('Change type').locator('option')).toHaveCount(1);
  await fits(page);
});

test('a missed handoff with too little campaign time leads to mutual cancellation, not invalid dates',async ({page,baseURL}) => {
  const {api,buyer,owner,db,item,url} = await pair(baseURL);
  await setWindow(db,item,0,2);
  await db.run('UPDATE campaigns SET end_date=$2 WHERE id=$1',[item.campaignId,day(4)]);
  const card = await openTask(page,buyer,/Review cancellation options/);
  await expect(card).toContainText('Resolve by '+day(9)+' UTC');
  await expect(card.getByLabel('Change type').locator('option')).toHaveCount(1);
  await expect(card.getByLabel('New start date')).toBeHidden();
  await card.getByText('Request cancellation').click();
  await expect(card.getByText('Withdraw change')).toBeVisible();
  await expect(card).toContainText('Remaining budget 59.75 EUR');
  const pending = (await api('campaigns/bookings?id='+item.id,owner.token)).data[0].pending;
  expect((await api(url+'/decision',owner.token,{change_id:pending.id,decision:'approved'})).status).toBe(200);
  await page.reload();
  await expect(card).toContainText('Remaining budget 100.00 EUR');
  await expect(card.getByText('Request a change')).toHaveCount(0);
  await fits(page);
});

test('loss during an approved placement links to settlement while an expired move leaves the original dates in force',async ({page,baseURL}) => {
  const {buyer,item,move,lost,db} = await pair(baseURL,true);
  const id = await move();
  await setWindow(db,item);
  await db.run(`UPDATE booking_changes SET original_start=$2,original_end=$2,
    created_at=now()-interval '2 days' WHERE id=$1`,[id,day(0)]);
  await lost();
  const card = await openTask(page,buyer,/Review placement after loss/);
  await expect(card).toContainText('Change expired at placement start.');
  await expect(card.getByText('Request a change')).toHaveCount(0);
  await expect(card.locator('.settlement').getByText('Open dispute',{exact:true})).toBeVisible();
  await expect(card.locator('.access-loss a')).toHaveCount(0);
  await fits(page);
});
