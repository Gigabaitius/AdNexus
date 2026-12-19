const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Client } = require('pg');

// Never migrate, truncate or drop the application's database in this suite.
const name = 'adnexus_test_' + crypto.randomBytes(10).toString('hex');
Object.assign(process.env, {
  NODE_ENV: 'test',
  DB_NAME: name,
  SECRET_KEY: crypto.randomBytes(32).toString('hex'),
  JWT_REFRESH_SECRET: crypto.randomBytes(32).toString('hex'),
  ADMIN_USERNAME: 'DemoAdmin',
  ADMIN_EMAIL: 'admin@example.com',
  ADMIN_PASSWORD: 'Temporary7!'
});
const { database } = require('../backend/config/database');
const { startServer } = require('../backend/server');
const { runMigrations } = require('../backend/migrations/migrationRunner');
const maintenance = new Client({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 5432),
  database: 'postgres',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD,
  ssl: process.env.DB_SSL === 'true'
});
let created = false;
let server;
let base;

before(async () => {
  await maintenance.connect();
  await maintenance.query('CREATE DATABASE ' + name);
  created = true;
  server = await startServer(0);
  base = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await database.close();
  try {
    if (created) await maintenance.query('DROP DATABASE ' + name);
  } finally {
    await maintenance.end();
  }
});

const credentials = { username: 'Alice', email: 'alice@example.com', password: 'Temporary7!' };
const login = { usernameOrEmail: credentials.username, password: credentials.password };

async function api(action, { body, token, cookie, browser, method } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (browser) headers['X-Session-Mode'] = 'cookie';
  if (cookie) headers.Cookie = cookie.split(';')[0];
  const response = await fetch(base + '/api/users/' + action, {
    method: method || (body ? 'POST' : 'GET'), headers, body: JSON.stringify(body)
  });
  return { status: response.status, cookie: response.headers.get('set-cookie'), data: await response.json() };
}

test('migration rerun preserves existing users and applies each file once', async () => {
  await runMigrations();
  const row = await database.get("SELECT count(*)::int AS n FROM migrations WHERE filename = '001_refresh_tokens.sql'");
  assert.equal(row.n, 1);
  assert.equal((await database.get('SELECT username FROM users')).username, 'DemoAdmin');
});

test('public entry points and marketplace search respond', async () => {
  for (const path of ['/', '/pages/login.html', '/pages/register.html', '/js/main.js',
    '/js/authManager.js', '/pages/account.html', '/api/platforms/search']) {
    assert.equal((await fetch(base + path)).status, 200, path);
  }
});

test('registration creates a usable session without granting requested roles', async () => {
  const result = await api('register', { body: { ...credentials, is_admin: true, is_moderator: true } });
  assert.equal(result.status, 201);
  const { user, accessToken, refreshToken } = result.data;
  assert.equal(user.is_admin, false);
  assert.equal(user.is_moderator, false);
  assert.equal(user.password_hash, undefined);
  const me = await api('me', { token: accessToken });
  assert.equal(me.data.username, credentials.username);
  assert.equal(me.data.password_hash, undefined);
  assert.equal((await api('all', { token: accessToken })).status, 403);
  const refresh = await api('refresh', { body: { refreshToken } });
  assert.equal(refresh.status, 200);
  assert.equal((await api('register', { body: credentials })).status, 409);
});

test('invalid input, wrong password and missing credentials fail', async () => {
  assert.equal((await api('register', { body: {} })).status, 400);
  assert.equal((await api('login', { body: { ...login, password: 'Invalid42!' } })).status, 401);
  assert.equal((await api('me')).status, 401);
  assert.equal((await api('refresh', { body: {} })).status, 401);
});

test('only one concurrent rotation succeeds, logout invalidates both tokens', async () => {
  const signedIn = await api('login', { body: login });
  assert.equal(signedIn.status, 200);
  const body = { refreshToken: signedIn.data.refreshToken };
  const rotations = await Promise.all([api('refresh', { body }), api('refresh', { body })]);
  assert.deepEqual(rotations.map(r => r.status).sort(), [200, 401]);
  const { accessToken, refreshToken } = rotations.find(r => r.status === 200).data;
  assert.notEqual(refreshToken, body.refreshToken);
  assert.equal((await api('me', { token: accessToken })).status, 200);
  assert.equal((await api('logout', { body: { refreshToken } })).status, 200);
  assert.equal((await api('me', { token: accessToken })).status, 401);
  assert.equal((await api('refresh', { body: { refreshToken } })).status, 401);
});

test('web login uses an HttpOnly cookie and rotates it without leaking it to JS', async () => {
  const web = { browser: true, body: {} };
  const first = await api('login', { ...web, body: { ...login, usernameOrEmail: credentials.email } });
  assert.equal(first.status, 200);
  assert.match(first.cookie, /HttpOnly/);
  assert.match(first.cookie, /SameSite=Strict/);
  assert.equal(first.data.refreshToken, undefined);
  const next = await api('refresh', { ...web, cookie: first.cookie });
  assert.equal(next.status, 200);
  assert.notEqual(next.cookie, first.cookie);
  assert.equal(next.data.refreshToken, undefined);
  const logout = await api('logout', { ...web, cookie: next.cookie });
  assert.match(logout.cookie, /adnexus_refresh=;/);
  assert.equal((await api('refresh', { ...web, cookie: next.cookie })).status, 401);
});

test('admin can create a user without replacing the current session', async () => {
  const { data } = await api('login', { body: { ...login, usernameOrEmail: 'DemoAdmin' } });
  const token = data.accessToken;
  const newUser = await api('', { token, browser: true, body: {
    ...credentials, username: 'Editor', email: 'editor@example.com', is_moderator: true
  } });
  assert.equal(newUser.status, 201);
  assert.equal(newUser.data.user.is_moderator, true);
  assert.equal(newUser.cookie, null);
  assert.equal((await api('me', { token })).data.username, 'DemoAdmin');
  assert.equal((await api('revoke-all', { token, body: {} })).status, 200);
  assert.equal((await api('me', { token })).status, 401);
});

test('role writes also work on PostgreSQL installations with boolean columns', async () => {
  const UserModel = require('../backend/models/user/userModel');
  await database.withTransaction(async () => {
    await database.run(`CREATE TEMP TABLE users (LIKE public.users INCLUDING ALL) ON COMMIT DROP`);
    for (const role of ['is_admin', 'is_moderator']) {
      await database.run(`ALTER TABLE users ALTER COLUMN ${role} DROP DEFAULT,
        ALTER COLUMN ${role} TYPE boolean USING ${role}::boolean`);
    }
    const user = await UserModel.create({ ...credentials, is_admin: true });
    assert.equal(user.is_admin, true);
    await UserModel.update(user.id, { is_admin: false, is_moderator: true });
    const roles = await UserModel.findById(user.id);
    assert.equal(roles.is_admin, false);
    assert.equal(roles.is_moderator, true);
    const moderators = await UserModel.search({ role: 'moderator' });
    assert.equal(moderators.data.length, 1);
  });
});

test('registration rolls back all inserts if session creation fails', async t => {
  const AuthService = require('../backend/services/user/authService');
  t.mock.method(AuthService, 'startSession', async () => { throw new Error('test interruption'); });
  const fields = { ...credentials, username: 'Rollback', email: 'rollback@example.com' };
  await assert.rejects(AuthService.register(fields), /test interruption/);
  assert.equal(await database.get('SELECT id FROM users WHERE username = $1', [fields.username]), undefined);
});
