const { test, expect, register, login, password, fits } = require('./fixtures');
const mailbox = require('../testing/mailbox');
const nextPassword = 'Changed23!';

test('new member resends verification and only the latest link can confirm the address', async ({ page, context }) => {
  const name = await register(page);
  const email = name + '@example.com';
  const original = mailbox.link(email);
  await page.getByRole('button', { name: 'Resend email' }).click();
  await expect(page.locator('#email-result')).toContainText('Email sent');
  const second = await context.newPage();
  await second.goto(original);
  await second.getByRole('button', { name: 'Confirm email' }).click();
  await expect(second.getByRole('alert')).toContainText('Invalid or expired');
  await second.goto(mailbox.link(email));
  await expect(second).toHaveURL(/access\.html$/);
  await fits(second);
  await second.getByRole('button', { name: 'Confirm email' }).click();
  await expect(second.getByRole('status')).toContainText('Email verified');
  await expect(page.locator('#email-state')).toHaveText('Email verified');
  await expect(page.locator('#resend-email')).toBeHidden();
  await page.reload();
  await expect(page.locator('#email-state')).toHaveText('Email verified');
});

test('forgot password in a clean browser ends the old session and enables login with new credentials', async ({ page, browser, baseURL }) => {
  const name = await register(page);
  const email = name + '@example.com';
  const other = await browser.newContext({ baseURL, viewport: page.viewportSize() });
  try {
    await other.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    const recovery = await other.newPage();
    await recovery.goto('/pages/login.html');
    await recovery.getByRole('link', { name: 'Forgot password?' }).click();
    await recovery.getByLabel('Email', { exact: true }).fill(email);
    await recovery.getByRole('button', { name: 'Send reset link' }).click();
    await expect(recovery.getByRole('status')).toContainText('check your email');
    await expect.poll(() => mailbox.link(email, 'reset')).toBeTruthy();
    await recovery.goto(mailbox.link(email, 'reset'));
    await expect(recovery).toHaveURL(/access\.html$/);
    await recovery.getByLabel('New password').fill(nextPassword);
    await recovery.getByLabel('Confirm password').fill(password);
    await recovery.getByRole('button', { name: 'Reset password' }).click();
    await expect(recovery.getByRole('alert')).toContainText('do not match');
    await fits(recovery);
    await recovery.getByLabel('Confirm password').fill(nextPassword);
    await recovery.getByRole('button', { name: 'Reset password' }).click();
    await expect(recovery.getByRole('status')).toContainText('Password reset');
    await page.reload();
    await expect(page).toHaveURL(/login\.html$/);
    await login(recovery, email, nextPassword);
    await expect(recovery.locator('#username')).toHaveText(name);
  } finally { await other.close(); }
});

test('profile password change checks the current password and signs out other tabs', async ({ page, context }) => {
  const name = await register(page);
  const other = await context.newPage();
  await other.goto('/pages/account.html#sessions');
  await expect(other.locator('#username')).toHaveText(name);
  await page.locator('#password-settings summary').click();
  await page.getByLabel('Current password').fill('wrong');
  await page.getByLabel('New password').fill(nextPassword);
  await page.getByLabel('Confirm password').fill(nextPassword);
  await page.getByRole('button', { name: 'Update password' }).click();
  await expect(page.locator('#password-result')).toContainText('Incorrect');
  await fits(page);
  await page.getByLabel('Current password').fill(password);
  await page.getByRole('button', { name: 'Update password' }).click();
  await expect(page.getByText('Password changed.', { exact: false })).toBeVisible();
  await expect(other).toHaveURL(/login\.html$/);
  await login(other, name, nextPassword);
  await expect(other).toHaveURL(/account\.html#sessions$/);
});
