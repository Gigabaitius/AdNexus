const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { runMigrations } = require('../backend/migrations/migrationRunner');

let base;
before(async () => {
  base = await start();
  const response = await api('register', { body: { ...credentials, username: 'Member', email: 'member@example.com' } });
  assert.equal(response.status, 201);
});
after(stop);

const credentials = { username: 'Alice', email: 'alice@example.com', password: 'Temporary7!' };
const login = { usernameOrEmail: 'Member', password: credentials.password };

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
  assert.equal((await database.get("SELECT username FROM users WHERE username = 'DemoAdmin'")).username, 'DemoAdmin');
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
  const first = await api('login', { ...web, body: { ...login, usernameOrEmail: 'member@example.com' } });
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

test('profile edits persist, validation and ownership apply, changed contact loses verification', async () => {
  const { data } = await api('register', { body: { ...credentials, username: 'Publisher', email: 'pub@example.com' } });
  const token = data.accessToken;
  const id = data.user.id;
  const path = id + '/profile';
  const save = body => api(path, { method: 'PUT', body, token });
  assert.equal((await save({ phone: 'not a number' })).status, 400);
  assert.equal((await save({ bio: 'Z'.repeat(501) })).status, 400);
  await database.run('UPDATE user_profiles SET company_verified = true WHERE user_id = $1', [id]);
  const result = await save({ company_name: 'Ad Studio', bio: 'News', preferred_language: 'ru', timezone: 'Europe/Moscow' });
  assert.equal(result.status, 200);
  assert.equal(result.data.profile.company_verified, false);
  assert.equal(result.data.profile.company_name, 'Ad Studio');
  await save({ bio: '' });
  const me = await api('me', { token });
  assert.equal(me.data.profile.bio, null);
  assert.equal(me.data.profile.timezone, 'Europe/Moscow');
  const other = await api('login', { body: login });
  assert.equal((await api(path, { method: 'PUT', token: other.data.accessToken, body: { bio: 'Other' } })).status, 403);
});

test('session management is limited to the owner and keeps the current session active', async () => {
  const created = await api('register', { body: { ...credentials, username: 'Devices', email: 'devices@example.com' } });
  assert.equal(created.status, 201);
  const body = { ...login, usernameOrEmail: 'Devices' };
  const first = await api('login', { body });
  const second = await api('login', { body });
  const token = first.data.accessToken;
  const sessions = (await api('sessions', { token })).data.sessions;
  assert.equal(sessions.filter(s => s.current).length, 1);
  assert.ok(sessions.every(s => !s.token && !s.refreshToken && !s.ipAddress));
  const target = (await api('sessions', { token: second.data.accessToken })).data.sessions.find(s => s.current);
  const end = access => api('sessions/' + target.id, { method: 'DELETE', token: access });
  const other = await api('login', { body: login });
  assert.equal((await end(other.data.accessToken)).status, 404);
  assert.equal((await end(second.data.accessToken)).status, 400);
  assert.equal((await end(token)).status, 200);
  assert.equal((await api('me', { token: second.data.accessToken })).status, 401);
  assert.equal((await api('me', { token })).status, 200);
});

test('draft, correction, moderation and publication preserve submitted details and permissions', async () => {
  const signup = await api('register', { body: { ...credentials, username: 'EditorTwo', email: 'two@example.com' } });
  const link = require('../testing/mailbox').link('two@example.com');
  assert.equal((await api('verify-email', { body: { token: link.split('=')[1] } })).status, 200);
  const owner = signup.data.accessToken;
  const admin = (await api('login', { body: { ...login, usernameOrEmail: 'DemoAdmin' } })).data.accessToken;
  const other = (await api('login', { body: login })).data.accessToken;
  const request = async (path, token, body, method) => {
    const res = await fetch(base + '/api/platforms' + path, {
      method: method || (body ? 'POST' : 'GET'),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(body)
    });
    return { status: res.status, ...await res.json() };
  };
  const draft = {
    name: 'Design journal', type: 'website', url: 'https://example.com/journal',
    pricing_model: 'cpm', pricing: { cpm: 10 }, currency: 'EUR', audience_size: 2000,
    ad_formats: { supports_native: true }
  };
  const result = await request('', owner, draft);
  assert.equal(result.status, 201);
  const id = result.data.id;
  assert.equal(result.data.status, 'draft');
  assert.equal(result.data.audience.audience_size, 2000);
  assert.equal(result.data.ad_formats.supports_native, true);
  assert.equal((await request('', owner, draft)).status, 400);
  const queue = () => request('/moderation/pending', admin);
  const submit = token => request('/' + id + '/submit-moderation', token, {});
  const decide = (token, decision, notes, review_round) =>
    request('/moderation/' + id, token, { decision, notes, review_round });
  assert.equal((await queue()).data.pagination.total, 0);
  assert.equal((await request('/search?status=draft')).data.length, 0);
  assert.equal((await submit(other)).status, 404);
  assert.equal((await submit(owner)).status, 200);
  assert.equal((await submit(owner)).status, 400);
  const first = (await queue()).data.data[0];
  assert.equal(first.platform_id, id);
  assert.equal(first.review_round, 1);
  assert.equal((await decide(owner, 'approved')).status, 403);
  assert.equal((await decide(admin, 'requires_changes', 'Please add details')).status, 200);
  const returned = (await request('', owner)).data[0];
  assert.equal(returned.status, 'draft');
  assert.equal(returned.moderation_notes, 'Please add details');
  const update = await request('/' + id, owner, {
    ...draft, description: 'Design stories', audience_size: 3000,
    pricing: { cpm: 15 }, pricing_revision: result.data.pricing.pricing_revision
  }, 'PUT');
  assert.equal(update.status, 200);
  assert.equal((await submit(owner)).status, 200);
  const second = (await queue()).data.data[0];
  assert.equal(second.review_round, 2);
  assert.equal((await decide(admin, 'approved')).status, 409);
  assert.equal((await decide(admin, 'approved', undefined, first.review_round)).status, 409);
  assert.equal((await decide(admin, 'requires_changes', 'Please double-check', second.review_round)).status, 200);
  // A resubmission without edits must invalidate the previous approval too.
  assert.equal((await submit(owner)).status, 200);
  assert.equal((await decide(admin, 'approved', undefined, second.review_round)).status, 409);
  assert.deepEqual(await database.all("SELECT id FROM notifications WHERE title='Platform approved'"), []);
  const current = (await queue()).data.data[0];
  assert.equal(current.review_round, 3);
  assert.equal((await decide(admin, 'approved', undefined, current.review_round)).status, 200);
  assert.equal((await decide(admin, 'rejected', 'Late decision')).status, 400);
  assert.equal((await queue()).data.pagination.total, 0);
  assert.equal((await request('/search?q=journal&type=website')).data.length, 0);
  await require('../testing/marketplace').marketplace(base).verify({ token: owner }, id, admin);
  const catalog = await request('/search?q=journal&type=website');
  assert.equal(catalog.data[0].status, 'active');
  assert.equal(catalog.data[0].audience.size, 3000);
  assert.equal(Number(catalog.data[0].pricing.cpm), 15);
  assert.equal((await request('', other)).data.length, 0);
  assert.equal((await request('/' + id, other)).status, 403);
  const next = await request('', owner, { ...draft, url: 'https://example.com/second' });
  const path = '/' + next.data.id;
  assert.equal((await request(path + '/submit-moderation', owner, {})).status, 200);
  const review = '/moderation' + path;
  assert.equal((await request(review, admin, { decision: 'rejected' })).status, 400);
  assert.equal((await request(review, admin, { decision: 'rejected', notes: 'Duplicate content' })).status, 200);
  assert.equal((await request('/search?status=rejected')).data.length, 1);
  assert.equal((await request('?status=rejected', owner)).data[0].moderation_notes, 'Duplicate content');
  assert.equal((await request(path, owner, undefined, 'DELETE')).status, 200);
  assert.equal((await request('', owner)).data.length, 1);
  assert.equal((await request(path, owner)).status, 404);
});
