const { test, expect, login, menu, fits } = require('./fixtures');
const { marketplace, day } = require('../testing/marketplace');
const { addResult } = require('../testing/results');
const { setWindow } = require('../testing/publications');
const { check } = require('../testing/pilotChecks');

async function placement(baseURL) {
  const market=marketplace(baseURL);
  const buyer=await market.member('Brand');
  const owner=await market.member('Owner');
  const {database}=require('../testing/app');
  const item=await addResult(database,market,buyer,owner,{impressions:100,clicks:10,conversions:2},{volume:101});
  await setWindow(database,item,-8,-6);
  await database.run('UPDATE booking_creatives SET submitted_at=$2 WHERE booking_id=$1',[item.id,day(-9)+'T23:59:59Z']);
  await database.run('UPDATE booking_publications SET submitted_at=$2,reviewed_at=$3 WHERE booking_id=$1',
    [item.id,day(-7)+'T11:00:00Z',day(-6)+'T11:00:00Z']);
  await database.run('UPDATE booking_reports SET submitted_at=$2 WHERE booking_id=$1',[item.id,day(-5)+'T11:00:00Z']);
  return {market,buyer,owner,database,item};
}

async function history(page,user) {
  await login(page,user.username);
  await page.getByRole('link',{name:'Bookings',exact:true}).click();
  const panel=page.locator('#reliability-history');
  await panel.locator('summary').click();
  return panel;
}

test('buyer distinguishes a late answer from the accepted price and the confirmed delivery',async({page,baseURL})=>{
  const {market,buyer,owner,item}=await placement(baseURL);
  const path='campaigns/reputation/'+item.id;
  await check(market.api(path,owner.token,{score:3,body:'First private score'}),201);
  const panel=await history(page,buyer);
  await expect(panel).toContainText('No published rating received');
  await expect(panel).not.toContainText('First private score');
  await expect(panel).toContainText(day(-364)+' – '+day(0)+' UTC');
  const events=panel.getByRole('listitem');
  await expect(events).toHaveCount(3);
  await expect(events.filter({hasText:'Materials'})).toContainText('On time · Counted');
  const late=events.filter({hasText:'Decision on report'});
  await expect(late).toContainText('Late · Counted');
  await expect(late).toContainText('Due '+day(-2));
  await expect(panel).toContainText('Accepted 40.25 · Agreed 40.25 EUR');
  await expect(panel).toContainText('Confirmed 100 · Target 101 impressions');
  await check(market.api(path,buyer.token,{score:4,owner_score:5,body:'Platform review'}),201);
  await panel.getByRole('button',{name:'Refresh history'}).click();
  await expect(panel).toContainText('Advertiser 3/5 · Included in all-time rating');
  await fits(page);
  await panel.getByRole('combobox').selectOption('publisher');
  await expect(panel).toContainText('No bookings for this selection.');
  await panel.getByRole('combobox').selectOption('advertiser');
  await panel.getByRole('link',{name:'Booking #'+item.id}).click();
  await expect(page).toHaveURL(new RegExp('#bookings/'+item.id+'$'));
  await expect(panel.locator('summary')).toBeVisible();
  await expect(panel.locator('#reliability-list')).toBeHidden();
  await panel.locator('summary').click();
  await expect(panel).toContainText('Decision on report');
  await expect(panel.getByRole('combobox')).toHaveCount(0);
});

test('publisher sees why access loss excludes a late link and retains history after transfer',async({page,baseURL})=>{
  const {market,owner,item,database}=await placement(baseURL);
  const successor=await market.member('Successor');
  await database.run('INSERT INTO platform_access_interruptions(platform_id,lost_on,restored_on) VALUES ($1,$2,$3)',
    [item.siteId,day(-8),day(-7)]);
  const panel=await history(page,owner);
  await expect(panel).toContainText('Excluded · Access was lost at the cutoff');
  await expect(panel).toContainText('Yes · Counted');
  await expect(panel).not.toContainText('Decision on report');
  await fits(page);
  await database.run('UPDATE platforms SET user_id=$2 WHERE id=$1',[item.siteId,successor.id]);
  await panel.getByRole('button',{name:'Refresh history'}).click();
  await expect(panel).toContainText('The platform changed');
  await expect(panel.getByRole('link')).toHaveCount(0);
  await menu(page,'Log out');
  await expect(page).toHaveURL(/index\.html$/);
  await history(page,successor);
  await expect(panel).toContainText('No bookings for this selection.');
  await expect(panel).not.toContainText('Booking #'+item.id);
  await fits(page);
});
