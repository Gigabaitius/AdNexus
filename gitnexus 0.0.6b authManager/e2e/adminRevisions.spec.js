const { test, expect, login, unique } = require('./fixtures');
const { marketplace } = require('../testing/marketplace');
const { check, login: apiLogin } = require('../testing/pilotChecks');

test('administrator edits and moderates only the displayed versions', async ({page, baseURL}) => {
  const market = marketplace(baseURL);
  const { api } = market;
  const admin = await apiLogin(api, 'DemoAdmin');
  const owner = await market.member('Owner');
  const create = async token => {
    const name = unique('Site');
    return check(api('platforms', token, { name, url:'https://example.com/'+name, type:'website',
      audience_size:500,ad_formats:{supports_native:true},currency:'EUR',
      pricing_model:'hybrid',pricing:{flat_daily:100,cpm:2} }),201);
  };
  const draft = await create(admin);
  const pending = await create(owner.token);
  const path = 'platforms/'+draft.id;
  const submit = () => check(api('platforms/'+pending.id+'/submit-moderation',owner.token,{}));
  const moderate = 'platforms/moderation/'+pending.id;
  await submit();
  await login(page,'DemoAdmin');
  const row = site => page.locator('#platformsTableBody tr').filter({hasText:site.name});
  const save = async (control,endpoint) => {
    const response = page.waitForResponse(r=>r.url().endsWith('/api/'+endpoint) && r.request().method()!=='GET');
    await control.click();
    return (await response).status();
  };

  await row(pending).getByTitle('Moderate').click();
  await check(api(moderate,admin,{review_round:1,decision:'requires_changes',notes:'Clarify the brief'}));
  await check(api('platforms/'+pending.id,owner.token,{description:'New pitch'},'PUT'));
  await submit();
  const decision = page.locator('#platformModerationForm');
  await decision.getByLabel('Approve').check();
  expect(await save(decision.locator('[type="submit"]'),moderate)).toBe(409);
  await page.reload();
  await row(pending).getByTitle('Moderate').click();
  await decision.getByLabel('Approve').check();
  expect(await save(decision.locator('[type="submit"]'),moderate)).toBe(200);
  await expect(decision).toBeHidden();

  const edit = page.locator('#platformForm');
  const submitDraft = edit.locator('[type="submit"]');
  await row(draft).getByTitle('Edit').click();
  await expect(edit.locator('#priceFlatDaily')).toHaveValue(/^100(\.00)?$/);
  await check(api(path+'/pricing',admin,{pricing_revision:1,price_flat_daily:120},'PUT'));
  await edit.locator('#priceCPM').fill('3');
  expect(await save(submitDraft,path)).toBe(409);
  await page.reload();
  await row(draft).getByTitle('Edit').click();
  await expect(edit.locator('#priceFlatDaily')).toHaveValue(/^120(\.00)?$/);
  await edit.locator('#priceCPM').fill('3');
  expect(await save(submitDraft,path)).toBe(200);
  const { pricing } = await check(api(path,admin));
  expect(Number(pricing.price_flat_daily)).toBe(120);
  expect(Number(pricing.price_cpm)).toBe(3);
});
