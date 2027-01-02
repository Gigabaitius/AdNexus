const { test, expect, login, fits } = require('./fixtures');
const { marketplace, day, unique } = require('../testing/marketplace');
const { requestPlacement } = require('../testing/tasks');

async function visit(page,buyer) {
  await login(page,buyer.username);
  await page.getByRole('link',{name:'Campaigns',exact:true}).click();
  return page.locator('#campaign-brief');
}

test('cancel, archive and restore an unsent campaign without creating a placement',async({page,baseURL})=>{
  const market=marketplace(baseURL);
  const buyer=await market.member('Buyer');
  const draft=await market.api('campaigns/drafts',buyer.token,{title:unique('Tour'),objective:'traffic',
    start_date:day(1),end_date:day(30),currency:'EUR',budget_total:100});
  expect(draft.status).toBe(201);
  const card=await visit(page,buyer);
  const phase=card.locator('.campaign-phase');
  await expect(phase).toHaveText('Draft');
  await card.getByRole('button',{name:'Cancel draft',exact:true}).click();
  await card.getByRole('button',{name:'Go back'}).click();
  await expect(phase).toHaveText('Draft');
  await card.getByRole('button',{name:'Cancel draft',exact:true}).click();
  await card.getByRole('button',{name:'Confirm cancel draft'}).click();
  await expect(phase).toHaveText('Draft cancelled');
  await expect(page.locator('#edit-campaign')).toBeHidden();
  await card.getByRole('button',{name:'Archive campaign'}).click();
  await expect(page.locator('#campaign-picker option')).toHaveCount(0);
  const archive=page.locator('#campaign-archive');
  await archive.locator('summary').click();
  await expect(archive).toContainText(draft.data.title);
  await fits(page);
  await archive.getByRole('button',{name:'Restore to list'}).click();
  await expect(archive).toContainText('The archive is empty');
  await expect(phase).toBeVisible();
  await expect(phase).toHaveText('Draft cancelled');
  await expect(page.locator('#campaign-picker')).toHaveValue(String(draft.data.id));
  const result=await market.api('campaigns/drafts',buyer.token);
  expect(result.data[0].requested).toEqual([]);
});

test('explain the blocker, pause and resume, stop new placements and close after withdrawal',async({page,baseURL})=>{
  test.setTimeout(60000);
  const market=marketplace(baseURL);
  const buyer=await market.member('Buyer');
  const publisher=await market.member('Publisher');
  const source=await requestPlacement(market,buyer,await market.publish(publisher));
  const card=await visit(page,buyer);
  const phase=card.locator('.campaign-phase');
  const open=card.locator('.campaign-blockers');
  await expect(phase).toHaveText('Active');
  await open.locator('summary').click();
  await expect(open).toContainText('Publisher reviews the request');
  await expect(open.getByRole('link')).toHaveAttribute('href','#requests-sent/'+source.id);
  await card.getByRole('button',{name:'Pause campaign'}).click();
  await expect(phase).toHaveText('Paused');
  await expect(page.locator('#send-panel')).toBeHidden();
  await open.locator('summary').click();
  await expect(open).toContainText('Resume the campaign or end this request');
  await card.getByRole('button',{name:'Resume campaign'}).click();
  await expect(phase).toHaveText('Active');
  await card.getByRole('button',{name:'Stop new placements'}).click();
  await fits(page);
  await card.getByRole('button',{name:'Confirm stop new placements'}).click();
  await expect(phase).toHaveText('Finishing');
  await expect(card.getByRole('button',{name:'Resume campaign'})).toHaveCount(0);
  await expect(card.getByRole('button',{name:'Close campaign'})).toHaveCount(0);
  await open.locator('summary').click();
  await open.getByRole('link').click();
  const order=page.locator('#request-list');
  await order.getByRole('button',{name:'Withdraw request'}).click();
  await order.getByRole('button',{name:'Confirm withdrawal'}).click();
  await expect(order.locator('.badge').first()).toHaveText('withdrawn');
  await page.getByRole('link',{name:'Campaigns',exact:true}).click();
  await card.locator('.settlement summary').click();
  await card.getByRole('button',{name:'Close campaign',exact:true}).click();
  await expect(phase).toHaveText('Campaign closed');
  await expect(open).toHaveCount(0);
  await fits(page);
});
