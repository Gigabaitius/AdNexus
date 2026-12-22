const { confirmEmail, test, expect, register, login, menu, password, unique, fits } = require('./fixtures');

test('home, registration, reload, logout, incorrect password and email login', async ({ page }) => {
  await page.goto('/');
  await menu(page, 'Register');
  await expect(page).toHaveURL(/register\.html$/);
  const username = unique('User');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Email').fill(username + '@example.com');
  await page.getByLabel('Password').fill('weak');
  await page.locator('#register-form button').click();
  await expect(page.locator('#form-error')).not.toBeEmpty();
  await page.getByLabel('Password').fill(password);
  await page.locator('#register-form button').click();
  await expect(page.locator('#username')).toHaveText(username);
  const cookies = await page.context().cookies();
  expect(cookies.find(c => c.name === 'adnexus_refresh')?.httpOnly).toBe(true);
  expect(await page.evaluate(() => Object.keys(localStorage))).not.toContain('refreshToken');
  await page.reload();
  await expect(page.locator('#username')).toHaveText(username);
  await fits(page);
  await menu(page, 'Log out');
  await expect(page).toHaveURL(/index\.html$/);
  expect((await page.context().cookies()).some(c => c.name === 'adnexus_refresh')).toBe(false);
  await page.goto('/pages/account.html');
  await expect(page).toHaveURL(/login\.html$/);
  await login(page, username, 'WrongPass7!');
  await expect(page.locator('#form-error')).toContainText('Invalid');
  await login(page, username + '@example.com');
  await expect(page.locator('#username')).toHaveText(username);
  await page.goto('/pages/admin.html');
  await expect(page).toHaveURL(/account\.html$/);
});

test('profile validation, persistence and cancelling unsaved changes', async ({ page }) => {
  await register(page);
  const save = page.getByRole('button', { name: 'Save changes' });
  await expect(save).toBeDisabled();
  await page.getByLabel('Phone').fill('invalid');
  await save.click();
  await expect(page.locator('#save-status')).toContainText('phone');
  await page.getByLabel('Phone').fill('+12025550123');
  await page.getByLabel('Company name').fill('Field Press');
  await page.getByLabel('About you').fill('Independent publishing');
  await page.getByLabel('Time zone').selectOption('Europe/Moscow');
  await save.click();
  await expect(page.locator('#save-status')).toHaveText('Changes saved');
  await page.reload();
  await expect(page.getByLabel('Company name')).toHaveValue('Field Press');
  await expect(page.getByLabel('Time zone')).toHaveValue('Europe/Moscow');
  await page.getByLabel('About you').fill('Discard this');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByLabel('About you')).toHaveValue('Independent publishing');
  await expect(save).toBeDisabled();
});

test('end another session while keeping this browser signed in', async ({ page, browser, baseURL }) => {
  const name = await register(page);
  const second = await browser.newPage({ baseURL });
  try {
    await login(second, name);
    await expect(second.locator('#username')).toHaveText(name);
    await page.getByRole('link', { name: 'Sessions' }).click();
    await expect(page.getByText('This session')).toBeVisible();
    await page.getByRole('button', { name: 'End session' }).click();
    await expect(page.getByText('Session ended')).toBeVisible();
    await second.reload();
    await expect(second).toHaveURL(/login\.html$/);
    await page.reload();
    await expect(page.getByText('This session')).toBeVisible();
  } finally {
    await second.close();
  }
});

test('owner edits draft, moderator approves but guest cannot order without ownership proof', async ({ page, browser, baseURL }) => {
  await confirmEmail(page, await register(page));
  const name = unique('Design');
  await page.getByRole('link', { name: 'Platforms', exact: true }).click();
  await page.getByText('+ Add platform').click();
  const form = page.locator('#platform-form');
  await form.getByLabel('Name', { exact: true }).fill(name);
  await form.getByLabel('Address').fill('https://example.com/' + name);
  await form.getByLabel('Audience size').fill('17000');
  await form.getByLabel('Price', { exact: true }).fill('15.50');
  await form.getByText('Save draft').click();
  await expect(page.locator('#draft-status')).toContainText('Choose at least one');
  await form.getByLabel('Native').check();
  await fits(page);
  await form.getByText('Save draft').click();
  const owner = page.locator('#owner-list article').filter({ hasText: name });
  await expect(owner.locator('.badge')).toHaveText('draft');
  await owner.getByText('Submit for review').click();
  await expect(owner.locator('.badge')).toHaveText('pending review');
  const admin = await browser.newPage({ baseURL, viewport: { width: 1366, height: 900 } });
  await admin.route('**/*', route =>
    new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  try {
    await login(admin, 'DemoAdmin');
    await expect(admin.locator('.admin-main')).toBeVisible();
    await menu(admin, 'My account');
    await admin.getByRole('link', { name: 'Review', exact: true }).click();
    const card = admin.locator('#review-list article').filter({ hasText: name });
    await card.getByLabel('Feedback for the owner').fill('Add a short description');
    await card.getByText('Request changes').click();
    await expect(card).toHaveCount(0);
    await page.reload();
    await expect(owner).toContainText('Add a short description');
    await owner.getByText('Edit', { exact: true }).click();
    await expect(form.getByLabel('Native')).toBeChecked();
    await expect(form.getByLabel('Audience size')).toHaveValue('17000');
    await form.getByLabel('Description').fill('Articles about architecture');
    await form.getByText('Save draft').click();
    await expect(form).toBeHidden();
    await owner.getByText('Submit for review').click();
    await expect(owner.locator('.badge')).toHaveText('pending review');
    await admin.getByRole('button', { name: 'Refresh' }).click();
    await expect(card).toContainText('Articles about architecture');
    await card.getByText('Approve', { exact: true }).click();
    await expect(card).toHaveCount(0);
  } finally {
    await admin.close();
  }
  await page.reload();
  await expect(owner.locator('.badge')).toHaveText('active');
  await menu(page, 'Log out');
  await expect(page).toHaveURL(/index\.html$/);
  await page.getByRole('searchbox').fill(name);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.locator('#results')).toContainText('No matching platforms');
  await expect(page.locator('#results h3')).toHaveCount(0);
  await fits(page);
});

test('typing and pressing Enter during catalog startup preserves the filter without a page reload',async ({page})=>{
  const requested = Promise.withResolvers();
  const ready = Promise.withResolvers();
  await page.route('**/js/catalog.js',async route=>{
    requested.resolve();
    await ready.promise;
    await route.continue();
  });
  const documents = [];
  page.on('request',req=>{ if (req.resourceType()==='document') documents.push(req.url()); });
  const term = unique('EarlySearch');
  const search = page.getByRole('searchbox');
  try {
    await page.goto('/pages/index.html',{waitUntil:'domcontentloaded'});
    await requested.promise;
    await search.fill(term);
    await search.press('Enter');
  } finally { ready.resolve(); }
  await expect(page.locator('#results')).toContainText('No matching platforms');
  await expect(search).toHaveValue(term);
  expect(documents).toHaveLength(1);
  await expect(page.getByRole('button',{name:'Search',exact:true})).toBeEnabled();
});
