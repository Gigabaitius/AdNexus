const { test, expect, login, menu, fits } = require('./fixtures');
const { marketplace, day, password } = require('../testing/marketplace');
const { confirmedPlacement } = require('../testing/reports');

const base = 'campaigns/settlement/';
async function setup(baseURL) {
  const { database } = require('../testing/app');
  const market = marketplace(baseURL);
  const { api,member } = market;
  const admin = (await api('users/login',null,{usernameOrEmail:'DemoAdmin',password})).accessToken;
  const buyer = await member('Buyer');
  const owner = await member('Owner');
  const item = await confirmedPlacement(database,market,buyer,owner);
  const result = await api(base+item.id,buyer.token,{action:'open',case_id:null,note:'Independent evidence'});
  expect(result.status).toBe(201);
  const id = result.data.id;
  const reviewer = await member('Reviewer');
  async function role(enable) {
    const path = 'users/'+reviewer.id+(enable ? '/promote' : '/revoke');
    expect((await api(path,admin,{role:'moderator'})).status).toBe(200);
  }
  async function late() {
    await database.run('UPDATE booking_disputes SET due_on=$2 WHERE id=$1',[id,day(-1)]);
    await role(true);
  }
  const decision = (case_id,token) => api(base+'reviews/'+item.id,token,
    {case_id,outcome:'partial',delivery_basis:{method:'other',source:'Accepted campaign metrics'},amount:12,fault:'publisher',note:'Partial delivery'});
  return {api,item,buyer,reviewer,role,admin,id,late,decision};
}

async function attention(page,item) {
  await login(page,'DemoAdmin');
  await expect(page.locator('.admin-main')).toBeVisible();
  await menu(page,'My account');
  await page.getByRole('link',{name:'Review',exact:true}).click();
  const panel = page.locator('#assignment-queue');
  const card = panel.locator('article').filter({hasText:'Booking #'+item.id});
  await expect(card).toBeVisible();
  return {panel,card};
}

test('admin finds a waiting appeal, checks eligibility, then an independent moderator receives it',async ({page,baseURL}) => {
  const {api,item,buyer,reviewer,role,admin,id,decision} = await setup(baseURL);
  expect((await decision(id,admin)).status).toBe(200);
  const appeal = await api(base+item.id,buyer.token,{action:'appeal',case_id:id,note:'Additional evidence'});
  expect(appeal.status).toBe(201);
  const {panel,card} = await attention(page,item);
  await expect(card).toContainText('No reviewer');
  await expect(card).not.toContainText('evidence');
  await expect(card.getByRole('button')).toHaveCount(0);
  await panel.getByRole('combobox').selectOption('overdue');
  await expect(card).toHaveCount(0);
  await panel.getByRole('combobox').selectOption('unassigned');
  await expect(card).toBeVisible();
  await role(true);
  try {
    await page.locator('#review-refresh').click();
    await card.getByText('Assign reviewer').click();
    await card.getByText('Cancel',{exact:true}).click();
    await card.getByText('Assign reviewer').click();
    await fits(page);
    await card.getByText('Confirm assignment').click();
    await expect(panel.getByRole('status')).toContainText('Reviewer assigned');
    await expect(card).toHaveCount(0);
    await menu(page,'Log out');
    await expect(page).toHaveURL(/index\.html$/);
    await login(page,reviewer.username);
    await expect(page.locator('#username')).toHaveText(reviewer.username);
    await page.getByRole('link',{name:'Review',exact:true}).click();
    await expect(panel).toBeHidden();
    const assigned = page.locator('#dispute-queue article').filter({hasText:item.title});
    await assigned.locator('summary').first().click();
    await expect(assigned).toContainText('Additional evidence');
    await fits(page);
    expect((await decision(appeal.data.id,reviewer.token)).status).toBe(200);
  } finally { await role(false); }
});

test('a concurrent ruling removes a stale handoff without changing the amount',async ({page,baseURL}) => {
  const {api,item,buyer,role,admin,id,late,decision} = await setup(baseURL);
  await late();
  try {
    const {panel,card} = await attention(page,item);
    await card.getByText('Change reviewer').click();
    expect((await decision(id,admin)).status).toBe(200);
    await card.getByText('Confirm assignment').click();
    await expect(panel.getByRole('status')).toContainText('Assignment or case changed');
    await expect(card).toHaveCount(0);
    const state = (await api(base+item.id,buyer.token)).data;
    expect(state.state).toBe('appealable');
    expect(state.cases[0].amount).toBe(12);
    expect(state.accepted_amount).toBeNull();
  } finally { await role(false); }
});

test('lost transfer response and failed refresh only retry the read, never the handoff',async ({page,baseURL}) => {
  const {item,role,id,late,decision,reviewer} = await setup(baseURL);
  await late();
  try {
    const {panel,card} = await attention(page,item);
    const assigned = page.locator('#dispute-queue article').filter({hasText:item.title});
    await expect(assigned).toBeVisible();
    let writes = 0;
    let lost = false;
    await page.route('**/api/campaigns/settlement/attention**',async route => {
      if (route.request().method()==='POST') {
        writes++;
        await route.fetch();
        return route.abort('failed');
      }
      if (writes && !lost) { lost = true; return route.abort('failed'); }
      return route.fallback();
    });
    await card.getByText('Change reviewer').click();
    await card.getByText('Confirm assignment').click();
    await panel.getByText('Retry update').click();
    await expect(card).toContainText('No other eligible reviewer');
    await expect(card).toContainText(day(-1));
    await expect(assigned).toHaveCount(0);
    expect(writes).toBe(1);
    expect((await decision(id,reviewer.token)).status).toBe(200);
  } finally { await role(false); }
});

test('a ruling drafted before a round trip must be reviewed again after the case returns',async ({page,baseURL}) => {
  const {api,item,buyer,role,admin,id,late} = await setup(baseURL);
  await late();
  await attention(page,item);
  const card = page.locator('#dispute-queue article').filter({hasText:item.title});
  async function draft() {
    await card.locator('summary').first().click();
    await card.getByLabel('Outcome').selectOption('partial');
    await card.getByLabel('Accepted amount').fill('10');
    await card.getByLabel('Responsibility').selectOption('publisher');
    await card.getByLabel('Basis for amount').selectOption('other');
    await card.getByLabel('Supporting records or agreement').fill('Accepted campaign metrics');
    await card.getByLabel('Decision and reasons').fill('Checked delivery against evidence.');
  }
  await draft();
  expect((await api(base+'attention/'+item.id,admin,{case_id:id,revision:0})).status).toBe(200);
  await role(false);
  await require('../backend/services/campaign/settlement').sweep();
  const response = page.waitForResponse(res => res.request().method()==='POST' &&
    res.url().endsWith('/settlement/reviews/'+item.id));
  await card.getByText('Record decision').click();
  expect((await response).status()).toBe(409);
  await expect(card.getByText('Record decision')).toHaveCount(0);
  await expect(page.locator('#dispute-update')).toContainText('Review changed');
  expect((await api(base+item.id,buyer.token)).data.state).toBe('disputed');
  await draft();
  await card.getByText('Record decision').click();
  await expect(card).toHaveCount(0);
  expect((await api(base+item.id,buyer.token)).data.state).toBe('appealable');
});
