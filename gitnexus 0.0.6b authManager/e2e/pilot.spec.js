const { test, expect, register, confirmEmail, password, unique, menu, fits, reviewObject, login } = require('./fixtures');
const { marketplace, day } = require('../testing/marketplace');
const { setWindow } = require('../testing/publications');
const { requestPlacement } = require('../testing/tasks');
const { reserve } = require('../testing/reservations');

async function independentPage(browser,baseURL,work) {
  const other = await browser.newContext({baseURL});
  const errors = [];
  await other.route('**/*',route=>new URL(route.request().url()).origin===baseURL ? route.continue() : route.abort());
  other.on('response',response=>{ if (response.status()>=500) errors.push(response.status()); });
  const page = await other.newPage();
  page.on('pageerror',err=>errors.push(err.message));
  try {
    await work(page);
    expect(errors).toEqual([]);
  } finally { await other.close(); }
}

const section = (page,name) => page.getByRole('link',{name,exact:true}).click();
async function panel(page,kind) {
  const box = page.locator('#booking-list .'+kind);
  if (!await box.evaluate(el=>el.open)) await box.locator('summary').first().click();
  return box;
}

async function submitReview(page,advertiser) {
  const reviews = await panel(page,'feedback');
  if (advertiser) {
    await reviews.getByLabel('Platform score').selectOption('5');
    await reviews.getByLabel('Owner score').selectOption('4');
  } else {
    await expect(reviews.getByLabel('Advertiser score')).toBeVisible();
    await expect(reviews).not.toContainText('Published as agreed');
    await reviews.getByLabel('Advertiser score').selectOption('5');
  }
  await reviews.getByLabel('Public comment').fill(advertiser?'Published as agreed':'Clear instructions');
  await reviews.getByText('Submit review').click();
  await expect(reviews).toContainText(advertiser?'Waiting for release':'Published as agreed');
}

test('two confirmed accounts complete a placement, close the campaign and exchange blind reviews',async ({page,browser,baseURL}) => {
  test.setTimeout(90000);
  const market = marketplace(baseURL);
  await independentPage(browser,baseURL,async host=>{
    const owner = await register(host);
    await confirmEmail(host,owner);
    const {accessToken} = await market.api('users/login',null,{usernameOrEmail:owner,password});
    // Exercise the real listing, moderation and ownership endpoints without an external DNS request.
    const site = await market.publish({token:accessToken});
    const buyer = await register(page);
    await confirmEmail(page,buyer);
    await menu(page,'Home');
    await page.getByRole('searchbox').fill(site.name);
    await page.getByRole('button',{name:'Search',exact:true}).click();
    await page.locator('#results article').filter({hasText:site.name}).getByText('Add to campaign').click();
    await page.getByText('Review selection',{exact:false}).click();
    const form = page.locator('#campaign-form');
    await form.getByLabel('Campaign name').fill(unique('Pilot'));
    await form.getByLabel('Total budget').fill('10');
    await form.getByLabel('Start date').fill(day(1));
    await form.getByLabel('End date').fill(day(15));
    await form.getByText('Create campaign').click();
    await reviewObject(page,baseURL);
    const campaignId = Number(await page.locator('#campaign-picker').inputValue());
    await page.locator('#chosen').getByLabel('Ad format').selectOption('banner');
    await page.locator('#send').click();
    const card = page.locator('#request-list article');
    const inbox = host.locator('#request-list article');
    await expect(card.locator('.badge')).toHaveText('pending');
    await section(host,'Requests');
    await inbox.getByText('Accept',{exact:true}).click();
    await expect(inbox.locator('.badge')).toHaveText('accepted');
    await page.locator('#refresh-requests').click();
    await card.getByText('Propose dates and price').click();
    await card.getByLabel('Placement start').fill(day(4));
    await card.getByLabel('Placement end').fill(day(4));
    await card.getByLabel('Impressions').fill('1000');
    await card.getByText('Send offer').click();
    await expect(card).toContainText('Your offer · 10.00 EUR');
    await host.locator('#refresh-requests').click();
    await inbox.getByText('Confirm booking').click();
    await expect(inbox.locator('.badge')).toHaveText('booked');
    const id = (await market.api('campaigns/requests?box=incoming',accessToken)).data[0].booking_id;
    const booking = {id,campaignId};
    await section(page,'Bookings');
    const ad = await panel(page,'creative');
    await ad.getByLabel('Headline').fill('Walks in town');
    await ad.getByLabel('Ad text').fill('See the city with a local guide.');
    await ad.getByLabel('Button text').fill('Join us');
    await ad.getByText('Send for review').click();
    await expect(ad).toContainText('Attach the ad file');
    const buffer = await require('sharp')({create:{width:160,height:80,channels:3,background:'#2187ac'}}).png().toBuffer();
    await ad.getByLabel('Banner image').setInputFiles({name:'walk.png',mimeType:'image/png',buffer});
    await ad.getByText('Send for review').click();
    await expect(ad.locator('.ad-state')).toHaveText('In review');
    await section(host,'Bookings');
    const preview = await panel(host,'creative');
    await preview.getByText('Approve ad').click();
    await expect(preview.locator('.ad-state')).toHaveText('Approved');
    // Simulate the placement day and then the first reporting day in this worker's DB only.
    const {database} = require('../testing/app');
    await setWindow(database,booking,0);
    await host.reload();
    const publication = await panel(host,'publication');
    await publication.getByLabel('Publication URL').fill(site.url+'/guide');
    await publication.getByText('Send publication link').click();
    await expect(publication.locator('.ad-state')).toHaveText('Awaiting review');
    await page.reload();
    const proof = await panel(page,'publication');
    await proof.getByText('Confirm publication').click();
    await expect(proof.locator('.ad-state')).toHaveText('Confirmed');
    await setWindow(database,booking,-1);
    await host.reload();
    const report = await panel(host,'report');
    await report.getByLabel('Impressions',{exact:true}).fill('1000');
    await report.getByLabel('Clicks',{exact:true}).fill('15');
    await report.getByLabel('Actions',{exact:true}).fill('1');
    await report.getByText('Send report').click();
    await expect(report.locator('.ad-state')).toHaveText('Awaiting review');
    await page.reload();
    const review = await panel(page,'report');
    await review.getByText('Confirm report').click();
    await expect(page.locator('#booking-list')).toContainText('Remaining budget 0.00 EUR');
    await section(page,'Campaigns');
    const brief = page.locator('#campaign-brief');
    await brief.locator('.settlement summary').click();
    await brief.getByText('Close campaign',{exact:true}).click();
    await expect(brief).toContainText('Campaign closed');
    await expect(page.locator('#ad-object')).toBeHidden();
    await section(page,'Bookings');
    await submitReview(page,true);
    await host.reload();
    await submitReview(host,false);
    await page.reload();
    await expect(await panel(page,'feedback')).toContainText('Clear instructions');
    await fits(page);
    await fits(host);
  });
});

test('declined request can be closed without creating a reservation',async ({page,baseURL})=>{
  const market = marketplace(baseURL);
  const owner = await market.member('Paper');
  const buyer = await market.member('Brand');
  const site = await market.publish(owner);
  const item = await requestPlacement(market,buyer,site);
  expect((await market.api('campaigns/requests/'+item.id,owner.token,{status:'declined'})).status).toBe(200);
  await login(page,buyer.username);
  await section(page,'Campaigns');
  const brief = page.locator('#campaign-brief');
  await brief.locator('.settlement summary').click();
  await brief.getByRole('button',{name:'Close campaign'}).click();
  await expect(brief).toContainText('Campaign closed');
  await expect(brief).toContainText('Remaining 250.00 EUR');
  await expect(page.locator('#ad-object')).toBeHidden();
});

test('final failed booking releases dates and both parties see the same decision',async ({page,baseURL})=>{
  const market = marketplace(baseURL);
  const owner = await market.member('Paper');
  const buyer = await market.member('Brand');
  const site = await market.publish(owner);
  const item = await reserve(market.api,buyer,owner,site,35,3);
  const path = 'campaigns/settlement/';
  const opened = await market.api(path+item.id,buyer.token,{action:'open',case_id:null,note:'Placement cancelled by publisher'});
  const admin = await market.api('users/login',null,{usernameOrEmail:'DemoAdmin',password});
  const case_id = opened.data.id;
  const decided = await market.api(path+'reviews/'+item.id,admin.accessToken,
    {case_id,outcome:'failed',amount:0,fault:'publisher',note:'Publisher cannot deliver'});
  expect(decided.status).toBe(200);
  await login(page,buyer.username);
  await section(page,'Bookings');
  const card = page.locator('#booking-list article');
  await expect(card).toContainText('Remaining budget 59.75 EUR');
  await require('../testing/app').database.run('UPDATE booking_disputes SET appeal_until=$1 WHERE id=$2',[day(-1),case_id]);
  await page.reload();
  await expect(card).toContainText('Remaining budget 100.00 EUR');
  for (const actor of [buyer,owner]) {
    if (actor===owner) {
      await menu(page,'Log out');
      await expect(page).toHaveURL(/index\.html$/);
      await login(page,owner.username);
      await section(page,'Bookings');
    }
    await expect(card.locator('.badge').first()).toHaveText('Not fulfilled');
    await expect(await panel(page,'settlement')).toContainText('Publisher cannot deliver');
    await expect(card.locator('.feedback')).toHaveCount(0);
    await section(page,'Requests');
    if (actor===buyer) await page.getByRole('button',{name:'Sent',exact:true}).click();
    await expect(page.locator('#request-list')).toContainText('Not fulfilled. Dates released.');
    await fits(page);
  }
  await menu(page,'Home');
  await page.getByRole('searchbox').fill(site.name);
  await page.getByRole('button',{name:'Search',exact:true}).click();
  const summary = page.locator('#results article').filter({hasText:site.name}).locator('.reputation');
  await summary.locator('summary').click();
  await expect(summary).toContainText('Failed placements with assigned responsibility · 1');
});

test('counteroffer, creative revision, move and mutual cancellation leave one history and one refund',async ({page,browser,baseURL})=>{
  test.setTimeout(60000);
  const market = marketplace(baseURL);
  const buyer = await market.member('Agency');
  const owner = await market.member('Media');
  const site = await market.publish(owner);
  // reserve creates an initial proposal (45 EUR) and a counteroffer (40.25 EUR).
  await reserve(market.api,buyer,owner,site);
  await independentPage(browser,baseURL,async host=>{
    await login(page,buyer.username);
    await login(host,owner.username);
    await section(page,'Bookings');
    const card = page.locator('#booking-list .reservation');
    const other = host.locator('#booking-list .reservation');
    const ad = await panel(page,'creative');
    await ad.getByLabel('Headline').fill('Walking tours');
    await ad.getByLabel('Ad text').fill('Tours every day.');
    await ad.getByText('Send for review').click();
    await expect(ad.locator('.ad-state')).toHaveText('In review');
    await section(host,'Bookings');
    const preview = await panel(host,'creative');
    await preview.getByLabel('Review comment').fill('Please include the meeting point');
    await preview.getByText('Request changes').click();
    await expect(preview.locator('.ad-state')).toHaveText('Changes requested');
    await page.reload();
    await panel(page,'creative');
    await ad.getByLabel('Ad text').fill('Meet at the main square.');
    await ad.getByText('Send for review').click();
    await expect(ad.locator('.ad-version')).toHaveText('Version 2');
    await card.getByText('Request a change').click();
    await card.getByLabel('New start date').fill(day(6));
    await card.getByText('Request reschedule').click();
    await expect(card).toContainText('Withdraw change');
    await host.reload();
    await other.getByText('Approve reschedule').click();
    await expect(other.locator('.reserved-terms')).toContainText(day(6)+' — '+day(8));
    await other.getByText('Request a change').click();
    await other.getByLabel('Change type').selectOption('cancel');
    await other.getByText('Request cancellation').click();
    await expect(other).toContainText('Withdraw change');
    await page.reload();
    await expect(card).toContainText('Remaining budget 59.75 EUR');
    await card.getByText('Approve cancellation').click();
    await expect(card).toContainText('Remaining budget 100.00 EUR');
    await expect(card.locator('.feedback')).toHaveCount(0);
    await card.getByText('Negotiation history').click();
    for (const event of ['45.00 EUR','40.25 EUR','Booking rescheduled','Booking cancelled']) {
      await expect(card.locator('li').filter({hasText:event}).first()).toBeVisible();
    }
    await host.reload();
    await expect(other.locator('.badge').first()).toHaveText('Cancelled');
    await expect(other.getByText('Approve ad')).toHaveCount(0);
    await fits(page);
    await fits(host);
  });
});

test('one more day makes the week fit, then a delisted offer can be withdrawn and closed', async ({page, baseURL}) => {
  const { member, publish, api } = marketplace(baseURL);
  const owner = await member('Weekly');
  const buyer = await member('Agency');
  const site = await publish(owner, {
    pricing_model: 'flat_rate', pricing: {flat_weekly: 50}, availability: {advance_booking_days: 3}
  });
  const result = await api('campaigns/drafts', buyer.token, {
    title: unique('Week'), objective: 'traffic', currency: 'EUR', budget_total: 50,
    start_date: day(0), end_date: day(8)
  });
  expect(result.status).toBe(201);
  await require('../testing/adObjects').approveObject(api, buyer.token, result.data.id);

  await login(page, buyer.username);
  await section(page, 'Campaigns');
  await page.getByText('Browse catalog').click();
  await page.getByRole('searchbox').fill(site.name);
  await page.getByRole('button', {name: 'Search', exact: true}).click();
  await page.locator('#results article').filter({hasText: site.name}).getByText('Add to campaign').click();
  await page.getByText('Review selection', {exact: false}).click();
  const chosen = page.locator('#chosen');
  await expect(chosen).toContainText('Needs 7 days starting on or after ' + day(3));
  await expect(page.locator('#send')).toBeDisabled();
  await page.getByText('Edit campaign', {exact: true}).click();
  await page.locator('#campaign-form').getByLabel('End date').fill(day(9));
  await page.getByText('Save campaign', {exact: true}).click();
  await expect(chosen).toContainText(site.name);
  await expect(page.locator('#send')).toBeEnabled();
  await page.locator('#send').click();
  const card = page.locator('#request-list article');
  await expect(card.locator('.badge')).toHaveText('pending');

  await require('../testing/app').database.run("UPDATE platforms SET visibility='private' WHERE id=$1", [site.id]);
  await page.locator('#refresh-requests').click();
  await expect(card).toContainText('Listing no longer published.');
  await card.getByText('Withdraw request').click();
  await card.getByText('Confirm withdrawal').click();
  await expect(card.locator('.badge')).toHaveText('withdrawn');
  await section(page, 'Campaigns');
  const brief = page.locator('#campaign-brief');
  await brief.locator('.settlement summary').click();
  await brief.getByRole('button', {name: 'Close campaign'}).click();
  await expect(brief).toContainText('Campaign closed');
  await expect(brief).toContainText('Remaining 50.00 EUR');
  await fits(page);
});
