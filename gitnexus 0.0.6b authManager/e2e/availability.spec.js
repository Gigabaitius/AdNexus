const { test, expect, fits, login } = require('./fixtures');
const { marketplace, day, unique } = require('../testing/marketplace');
const { requestPlacement } = require('../testing/tasks');
const { approveObject } = require('../testing/adObjects');
const weekly = {pricing_model:'flat_rate', pricing:{flat_weekly:50}};

test('a closure after preview keeps the other platform, message and selected format', async ({page, baseURL}) => {
  const {api, member, publish} = marketplace(baseURL);
  const owner = await member('Host');
  const buyer = await member('Buyer');
  const group = unique('News');
  const one = await publish(owner, {...weekly, name:group+' first'});
  const two = await publish(owner, {...weekly, name:group+' second'});
  const draft = await api('campaigns/drafts',buyer.token,{title:unique('Launch'),currency:'EUR',
    objective:'traffic',budget_total:150,start_date:day(3),end_date:day(11)});
  await approveObject(api,buyer.token,draft.data.id);
  await login(page,buyer.username);
  await page.getByRole('link',{name:'Campaigns',exact:true}).click();
  await page.getByText('Browse catalog').click();
  await page.getByRole('searchbox').fill(group);
  await page.getByRole('button',{name:'Search',exact:true}).click();
  for (const site of [one,two]) {
    await page.locator('#results article').filter({hasText:site.name}).getByText('Add to campaign').click();
  }
  await page.getByText('Review selection',{exact:false}).click();
  const first = page.locator('#chosen article').filter({hasText:one.name});
  const second = page.locator('#chosen article').filter({hasText:two.name});
  await expect(second).toContainText('First available · '+day(3)+' — '+day(9));
  await first.getByLabel('Ad format').selectOption('native');
  const message = page.getByLabel('Message to publishers');
  await message.fill('Save this brief');
  expect((await api('platforms/'+two.id+'/availability',owner.token,{day:day(7),blocked:true},'PUT')).status).toBe(200);
  await page.locator('#send').click();
  await expect(second).toContainText('No room for 7 consecutive days');
  await expect(page.locator('#send')).toBeDisabled();
  await expect(first).toContainText('First available');
  await expect(message).toHaveValue('Save this brief');
  await expect(first.getByLabel('Ad format')).toHaveValue('native');
  await second.getByText('Remove').click();
  await fits(page);
  await page.locator('#send').click();
  await expect(page.locator('#request-status')).toHaveText('1 request sent');
  const inbox = (await api('campaigns/requests?box=incoming',owner.token)).data;
  expect(inbox).toHaveLength(1);
  expect(inbox[0].message).toBe('Save this brief');
});

test('failed confirmation keeps edits and offers a new week using the revised material deadline',async ({page,baseURL}) => {
  const market = marketplace(baseURL);
  const {api,member,publish} = market;
  const owner = await member('Host');
  const buyer = await member('Buyer');
  const site = await publish(owner,weekly);
  const request = await requestPlacement(market,buyer,site,18);
  const path = 'campaigns/requests/'+request.id;
  expect((await api(path,owner.token,{status:'accepted'})).status).toBe(200);
  expect((await api(path+'/proposals',buyer.token,{previous_id:null,start_date:day(3),end_date:day(9)})).status).toBe(201);
  await login(page,owner.username);
  await page.getByRole('link',{name:'Requests',exact:true}).click();
  const card = page.locator('#request-list article');
  await card.getByText('Revise terms').click();
  const position = card.getByLabel('Placement position');
  await position.fill('Keep this position');
  await card.getByLabel('Offer total').fill('64.50');
  expect((await api('platforms/'+site.id+'/availability',owner.token,{day:day(5),blocked:true},'PUT')).status).toBe(200);
  await card.getByText('Confirm booking').click();
  await expect(card).toContainText('The proposed dates no longer fit');
  await expect(card.getByText('Confirm booking')).toBeHidden();
  await expect(card).toContainText('First available · '+day(6));
  await card.getByLabel('Materials due (days before start)').fill('12');
  await card.getByText('Find available dates').click();
  await expect(card).toContainText('First available · '+day(12));
  await card.getByText('Use available dates').click();
  await expect(card.getByLabel('Placement end')).toHaveValue(day(18));
  await expect(position).toHaveValue('Keep this position');
  await fits(page);
  await card.getByText('Send revised offer').click();
  await expect(card).toContainText('Your offer · 64.50 EUR');
  const sent = (await api('campaigns/requests?box=sent',buyer.token)).data[0];
  expect(sent.proposal.position_name).toBe('Keep this position');
  expect((await api(path+'/book',buyer.token,{proposal_id:sent.proposal.id})).status).toBe(201);
});

test('a replaced address blocks an old form until both sides review a fresh offer', async ({page,baseURL}) => {
  const market = marketplace(baseURL);
  const {api,member,publish} = market;
  const owner = await member('Host');
  const buyer = await member('Buyer');
  const site = await publish(owner,weekly);
  const request = await requestPlacement(market,buyer,site);
  const path = 'campaigns/requests/'+request.id;
  expect((await api(path,owner.token,{status:'accepted'})).status).toBe(200);
  expect((await api(path+'/proposals',buyer.token,{previous_id:null,start_date:day(4),end_date:day(10)})).status).toBe(201);
  await login(page,owner.username);
  await page.getByRole('link',{name:'Requests',exact:true}).click();
  const card = page.locator('#request-list article').filter({hasText:request.title});
  await expect(card.getByText('Confirm booking')).toBeVisible();
  const address = 'https://other.example.com/'+site.name;
  await require('../testing/app').database.run('UPDATE platforms SET url=$2 WHERE id=$1',[site.id,address]);
  const {password} = require('../testing/marketplace');
  const admin = await api('users/login',null,{usernameOrEmail:'DemoAdmin',password});
  await market.verify(owner,site.id,admin.accessToken);
  await card.getByText('Confirm booking').click();
  await expect(card).toContainText('Request changed');
  await expect(card.getByText('Confirm booking')).toBeHidden();
  await page.locator('#refresh-requests').click();
  await expect(card).toContainText('Platform address changed to '+address);
  await expect(card).toContainText('Requested platform · '+site.url);
  await expect(card.getByText('Confirm booking')).toBeHidden();
  await card.getByText('Revise terms').click();
  await fits(page);
  await card.getByText('Send revised offer').click();
  await expect(card).toContainText('Your offer');
  const sent = (await api('campaigns/requests?box=sent&id='+request.id,buyer.token)).data[0];
  expect(sent.proposal.platform_url).toBe(address);
  expect(sent.proposal.platform_version).toBe(sent.platform_version);
  expect((await api(path+'/book',buyer.token,{proposal_id:sent.proposal.id})).status).toBe(201);
});

test('a stale minimum keeps the full batch and message until the advertiser confirms the new amount', async ({page,baseURL}) => {
  const {api,member,publish} = marketplace(baseURL);
  const owner = await member('Host'), buyer = await member('Buyer');
  const first = await publish(owner), second = await publish(owner);
  const draft = await api('campaigns/drafts',buyer.token,{title:unique('Launch'),currency:'EUR',
    objective:'traffic',budget_total:100,start_date:day(3),end_date:day(11),
    selection:[first,second].map(({id})=>({id,platform_version:1,format:'native'}))});
  await approveObject(api,buyer.token,draft.data.id);
  await login(page,buyer.username);
  await page.getByRole('link',{name:'Campaigns',exact:true}).click();
  const send = page.locator('#send');
  await expect(send).toBeEnabled();
  const message = page.getByLabel('Message to publishers');
  await message.fill('Save the original message');
  expect((await api('platforms/'+second.id+'/pricing',owner.token,{minimum_budget:90,currency:'EUR'},'PUT')).status).toBe(200);
  await send.click();
  const selected = page.locator('#chosen article');
  const changed = selected.filter({hasText:second.name});
  await expect(changed).toContainText('Minimum changed · 0 EUR → 90 EUR');
  await expect(changed.getByText('Remove')).toBeVisible();
  await expect(selected).toHaveCount(2);
  await expect(message).toHaveValue('Save the original message');
  await expect(send).toBeDisabled();
  await changed.getByText('Use current listing').click();
  await expect(send).toBeEnabled();
  await expect(message).toHaveValue('Save the original message');
  await fits(page);
  await send.click();
  await expect(page.locator('#request-status')).toHaveText('2 requests sent');
});

test('a stale budget warning becomes a block and preserves the other selection and message', async ({page, baseURL}) => {
  const market = marketplace(baseURL);
  const { api, member, publish } = market;
  const owner = await member('Host');
  const buyer = await member('Brand');
  const { confirmedPlacement } = require('../testing/reports');
  const item = await confirmedPlacement(require('../testing/app').database, market, buyer, owner);
  const group = unique('City');
  const sites = [];
  for (const minimum_budget of [59.75, 59.76]) {
    const site = await publish(owner, { name: group + ' ' + sites.length });
    expect((await api('platforms/' + site.id + '/pricing', owner.token, { minimum_budget, currency:'EUR' }, 'PUT')).status).toBe(200);
    sites.push(site);
  }
  await login(page, buyer.username);
  await page.getByRole('link', {name:'Campaigns', exact:true}).click();
  await expect(page.locator('#campaign-brief')).toContainText('Accepted 0.00 EUR · Reserved 40.25 EUR · Remaining 59.75 EUR');
  await page.getByText('Browse catalog').click();
  await page.getByRole('searchbox').fill(group);
  await page.getByRole('button', {name:'Search', exact:true}).click();
  for (const site of sites) {
    await page.locator('#results article').filter({ hasText:site.name }).getByText('Add to campaign').click();
  }
  await page.getByText('Review selection', {exact:false}).click();
  const over = page.locator('#chosen article').filter({hasText:sites[1].name});
  await expect(over).toContainText('requires releasing another reserve');
  const message = page.getByLabel('Message to publishers');
  await message.fill('Check these dates');
  const path = 'campaigns/bookings/' + item.id + '/report';
  const report = await api(path, owner.token, { previous_id: null, publication_id: item.publicationId,
    impressions: 4500, clicks: 20, conversions: 1 });
  expect((await api(path + '/review', buyer.token, { submission_id: report.data.id, decision:'confirmed' })).status).toBe(200);
  await page.locator('#send').click();
  await expect(over).toContainText('exceeds the budget left');
  await expect(page.locator('#send')).toBeDisabled();
  await expect(page.locator('#campaign-brief')).toContainText('Accepted 40.25 EUR · Reserved 0.00 EUR');
  await over.getByRole('button', {name:'Remove',exact:true}).click();
  await expect(message).toHaveValue('Check these dates');
  await expect(over).toHaveCount(0);
  await expect(page.locator('#chosen article')).toContainText(sites[0].name);
  await expect(page.locator('#send')).toBeEnabled();
  await fits(page);
});
