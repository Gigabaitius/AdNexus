const { test, expect, login, fits } = require('./fixtures');
const { marketplace, day } = require('../testing/marketplace');
const { requestPlacement } = require('../testing/tasks');

async function declined(baseURL) {
  const market = marketplace(baseURL);
  const buyer = await market.member('Buyer');
  const owner = await market.member('First');
  const original = await market.publish(owner);
  const source = await requestPlacement(market,buyer,original);
  const result = await market.api('campaigns/requests/'+source.id,owner.token,{status:'declined'});
  expect(result.status).toBe(200);
  return {market,buyer,source,original};
}

async function history(page,buyer) {
  await login(page,buyer.username);
  await page.getByRole('link',{name:'Campaigns',exact:true}).click();
  const panel = page.locator('.replacement-history');
  await expect(panel).toContainText('Request declined');
  return panel;
}

test('buyer reviews a fresh quote after a price change and follows the new request',async({page,baseURL})=>{
  const {market,buyer,original} = await declined(baseURL);
  const publisher = await market.member('Next');
  const site = await market.publish(publisher);
  const panel = await history(page,buyer);
  const card = panel.locator('.replacement-option').filter({hasText:site.name});
  const incoming = async() => (await market.api('campaigns/requests?box=incoming',publisher.token)).data;
  async function review() {
    await panel.getByText('Find a replacement',{exact:true}).click();
    await expect(panel).toContainText('Free budget 250.00 EUR');
    await expect(card).toContainText('First available');
    await card.getByText('Review replacement').click();
    await expect(card).toContainText('City guide v1');
    await expect(card).toContainText('https://example.com/guide');
    await fits(page);
  }
  await review();
  expect(await incoming()).toHaveLength(0);
  const change = await market.api('platforms/'+site.id+'/pricing',publisher.token,{price_cpm:12},'PUT');
  expect(change.status).toBe(200);
  await card.getByText('Send replacement request').click();
  await expect(panel).toContainText('This option changed');
  expect(await incoming()).toHaveLength(0);
  await panel.getByText('Reload campaign history').click();
  await review();
  await card.getByText('Send replacement request').click();
  await expect(panel).toContainText('Replacement sent');
  const requests = await incoming();
  expect(requests).toHaveLength(1);
  expect(requests[0].message).toBe('');
  expect(JSON.stringify(requests)).not.toContain(original.url);
  await panel.getByText('Request #'+requests[0].id,{exact:true}).click();
  await expect(page).toHaveURL(new RegExp('#requests-sent/'+requests[0].id+'$'));
  await fits(page);
});

test('out of time, buyer can start fresh or finish only the original request',async({page,baseURL})=>{
  const {buyer,source} = await declined(baseURL);
  await require('../testing/app').database.run('UPDATE campaigns SET start_date=$2,end_date=$3 WHERE id=$1',
    [source.campaignId,day(-2),day(0)]);
  const panel = await history(page,buyer);
  await panel.getByText('Find a replacement',{exact:true}).click();
  await expect(panel).toContainText('No booking days');
  await expect(panel.locator('.replacement-option')).toHaveCount(0);
  await panel.getByRole('button',{name:'Start a new draft'}).click();
  await expect(page.getByLabel('Campaign name')).toBeFocused();
  await expect(page.getByLabel('Campaign name')).toHaveValue('');
  await page.locator('#cancel-campaign').click();
  await panel.getByRole('button',{name:'Finish without replacement'}).click();
  await panel.getByText('Confirm without replacement').click();
  await expect(panel).toContainText('Finished without replacement');
  const brief = page.locator('#campaign-brief');
  await brief.locator('.settlement summary').click();
  await brief.getByRole('button',{name:'Close campaign',exact:true}).click();
  await expect(brief).toContainText('Campaign closed');
  await page.reload();
  await expect(panel).toContainText('Finished without replacement');
  await expect(panel.locator('button')).toHaveCount(0);
  await fits(page);
});
