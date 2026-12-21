const { test: base, expect } = require('@playwright/test');
const { password, unique } = require('../testing/marketplace');

const test = base.extend({
  origin: [async ({}, use) => {
    const app = require('../testing/app');
    try {
      await use(await app.start());
    } finally {
      await app.stop();
    }
  }, { scope: 'worker' }],
  baseURL: async ({ origin }, use) => use(origin),
  // Only test against the local server. Skip third-party scripts in the legacy admin page.
  browserChecks: [async ({ context, origin }, use) => {
    const errors = [];
    context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
    context.on('response', r => {
      if (r.status() >= 500) errors.push(r.status() + ' ' + new URL(r.url()).pathname);
    });
    context.on('request', r => {
      const url = new URL(r.url());
      if (url.searchParams.has('password')) errors.push('Password found in a URL');
    });
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await use();
    expect(errors).toEqual([]);
  }, { auto: true }]
});

async function menu(page, action) {
  const nav = page.getByRole('navigation', { name: 'Main' });
  const toggle = nav.getByRole('button', { name: 'Menu' });
  await expect(nav).toBeVisible();
  if (await toggle.isVisible()) await toggle.click();
  await nav.getByText(action, { exact: true }).click();
}

async function register(page, username = unique('Person')) {
  await page.goto('/pages/register.html');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Email').fill(username + '@example.com');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.locator('#username')).toHaveText(username);
  return username;
}

async function confirmEmail(page, username) {
  await page.goto(require('../testing/mailbox').link(username + '@example.com'));
  await page.getByRole('button', { name: 'Confirm email' }).click();
  await page.getByRole('link', { name: 'Go to my account' }).click();
  await expect(page.locator('#email-state')).toHaveText('Email verified');
}

async function login(page, name, secret = password) {
  await page.goto('/pages/login.html');
  await page.getByLabel('Username or email').fill(name);
  await page.getByLabel('Password').fill(secret);
  await page.getByRole('button', { name: 'Log in' }).click();
}

async function fits(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

async function reviewObject(page, baseURL) {
  const { marketplace } = require('../testing/marketplace');
  const { approval, details } = require('../testing/adObjects');
  const { api } = marketplace(baseURL);
  const form = page.locator('#object-form');
  await expect(page.locator('#send')).toBeDisabled();
  await form.getByLabel('Object name').fill(details.name);
  await form.getByLabel('Offer details').fill(details.offer);
  await form.getByLabel('Final destination URL').fill(details.destination);
  await form.getByLabel('Advertiser or client name').fill(details.principal);
  await form.getByText('Submit object for review').click();
  await expect(page.locator('#object-current')).toContainText('Awaiting review');
  await expect(page.locator('#send')).toBeDisabled();
  const id = await page.locator('#campaign-picker').inputValue();
  const admin = await api('users/login', null, { usernameOrEmail: 'DemoAdmin', password });
  const result = await api('campaigns/objects/' + id + '/review', admin.accessToken, approval);
  expect(result.status).toBe(200);
  await page.getByText('Refresh object status').click();
  await expect(page.locator('#object-current')).toContainText('Approved');
}

module.exports = { reviewObject, confirmEmail, test, expect, register, login, menu, password, unique, fits };
