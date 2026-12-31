const { approveObject } = require('../testing/adObjects');
const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { start, stop, database } = require('../testing/app');
const mailbox = require('../testing/mailbox');
const { marketplace, unique, password, day } = require('../testing/marketplace');
let market;
before(async () => { market = marketplace(await start()); });
after(stop);

const post = (path, body, session) => market.api('users/' + path, session, body);
const changed = 'Replacement9!';
const login = (name, value = password) => post('login', { usernameOrEmail: name, password: value });
const verify = token => post('verify-email', { token });
const reset = token => post('reset-password', { token, password: changed, confirmPassword: changed });
const resend = user => post(user.id + '/verify-email/send', {}, user.accessToken);

async function signup() {
  const username = unique('Account');
  const email = username + '@example.com';
  const result = await post('register', { username, email, password });
  assert.equal(result.status, 201);
  assert.equal(result.user.email_verified, false);
  return { ...result, username, email, id: result.user.id };
}

async function recovery(email, recipient = email) {
  const prior = mailbox.link(recipient, 'reset');
  const result = await post('forgot-password', { email });
  assert.equal(result.status, 202);
  for (let i = 0; i < 100; i++) {
    const link = mailbox.link(recipient, 'reset');
    if (link && link !== prior) return link.split('=')[1];
    await delay(30);
  }
  assert.fail('Reset email not delivered');
}

test('verification is bound to the address and purpose, stored as a digest and consumed once', async () => {
  const user = await signup();
  const link = mailbox.link(user.email);
  assert.ok(link.startsWith(process.env.APP_URL + '/pages/access.html#verify='));
  const token = link.split('=')[1];
  assert.ok(!JSON.stringify(user).includes(token));
  assert.equal((await database.get('SELECT token FROM user_verification_tokens WHERE user_id=$1', [user.id])).token.length, 64);
  assert.equal((await reset(token)).status, 400);
  const responses = await Promise.all([verify(token), verify(token)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 400]);
  assert.equal((await market.api('users/me', user.accessToken)).email_verified, true);
  assert.equal((await resend(user)).status, 'verified');
});

test('retry after SMTP rejection keeps one account, replaces links and enforces owner and sending limits', async () => {
  mailbox.reject = true;
  let user;
  try {
    user = await signup();
    assert.equal(user.verification, 'unavailable');
    assert.equal(mailbox.link(user.email), undefined);
  } finally { mailbox.reject = false; }
  const other = await signup();
  assert.equal((await resend({ ...user, accessToken: other.accessToken })).status, 403);
  assert.equal((await resend(user)).status, 'sent');
  const old = mailbox.link(user.email).split('=')[1];
  await resend(user);
  assert.equal((await verify(old)).status, 400);
  await resend(user);
  await resend(user);
  assert.equal((await resend(user)).status, 429);
  assert.equal((await verify(mailbox.link(user.email).split('=')[1])).status, 200);
});

test('guest recovery has a uniform response, validates passwords and revokes sessions on every device', async () => {
  const user = await signup();
  const second = await login(user.email);
  const unknown = await post('forgot-password', { email: 'unknown@example.com' });
  assert.deepEqual(await post('forgot-password', { email: user.email }), unknown);
  for (let i = 0; i < 100 && !mailbox.link(user.email, 'reset'); i++) await delay(30);
  const old = mailbox.link(user.email, 'reset').split('=')[1];
  const token = await recovery(user.email);
  assert.equal((await reset(old)).status, 400);
  assert.equal((await verify(token)).status, 400);
  for (const [value, confirmation] of [['weak','weak'],[changed,password]]) {
    assert.equal((await post('reset-password', { token, password: value, confirmPassword: confirmation })).status, 400);
  }
  const results = await Promise.all([reset(token), reset(token)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 400]);
  for (const session of [user, second]) {
    assert.equal((await market.api('users/me', session.accessToken)).status, 401);
    assert.equal((await post('refresh', { refreshToken: session.refreshToken })).status, 401);
  }
  assert.equal((await login(user.email)).status, 401);
  assert.equal((await login(user.username, changed)).status, 200);
});

test('expired, suspended and changed-address accounts cannot use old mail links', async () => {
  const u = await signup();
  const original = mailbox.link(u.email).split('=')[1];
  const expired = await recovery(u.email);
  await database.run("UPDATE user_verification_tokens SET expires_at=now() AT TIME ZONE 'UTC' - interval '1 day' WHERE user_id=$1", [u.id]);
  assert.equal((await verify(original)).status, 400);
  assert.equal((await reset(expired)).status, 400);
  const token = await recovery(u.email);
  await database.run("UPDATE users SET status='suspended' WHERE id=$1", [u.id]);
  assert.equal((await reset(token)).status, 400);
  assert.equal((await login(u.username)).status, 401);
  assert.equal((await market.api('users/me', u.accessToken)).status, 401);
  const member = await market.member('Verified');
  const address = member.username + '@example.com';
  const previous = await recovery(address);
  const save = body => market.api('users/' + member.id, member.token, body, 'PUT');
  const email = unique('New') + '@example.com';
  assert.equal((await save({ email })).status, 400);
  assert.equal((await save({ email, currentPassword: password })).status, 202);
  assert.equal((await login(email)).status, 401);
  assert.equal((await confirmChange(member, email, codeFor(email))).status, 200);
  assert.equal((await login(email)).user.email_verified, true);
  assert.equal((await reset(previous)).status, 400);
});

test('change from profile requires the current password and invalidates outstanding reset links', async () => {
  const user = await signup();
  const link = await recovery(user.email);
  const change = currentPassword => post('change-password',
    { currentPassword, password: changed, confirmPassword: changed }, user.accessToken);
  assert.equal((await change('wrong')).status, 400);
  assert.equal((await change(password)).status, 200);
  assert.equal((await reset(link)).status, 400);
  assert.equal((await change(password)).status, 401);
  assert.equal((await login(user.email, changed)).status, 200);
});

test('unverified members can prepare drafts, then submit their listing and send a request after verification', async () => {
  const target = await market.publish(await market.member('Host'));
  const u = await signup();
  const create = (path, body) => market.api(path, u.accessToken, body);
  const platform = await create('platforms', { name: 'Account news', type: 'website', url: 'https://example.com/account',
    pricing_model: 'cpm', pricing: { cpm: 10 }, currency: 'EUR', audience_size: 2000, ad_formats: { supports_native: true } });
  const draft = await create('campaigns/drafts', { title: 'Promotion', description: 'Spring issue', budget_total: 250,
    currency: 'EUR', objective: 'traffic', start_date: day(0), end_date: day(8) });
  const submit = () => create('platforms/' + platform.data.id + '/submit-moderation', {});
  const send = () => create('campaigns/requests', { object_version: 1, campaignId: draft.data.id, platforms: [
    { id: target.id, format: 'native', model: 'cpm', rate: 10, currency: 'EUR' }] });
  for (const result of [await submit(), await send()]) {
    assert.equal(result.status, 400);
    assert.match(result.message, /Verify your email/);
  }
  assert.equal((await verify(mailbox.link(u.email).split('=')[1])).status, 200);
  await approveObject(market.api, u.accessToken, draft.data.id);
  assert.equal((await submit()).status, 200);
  assert.equal((await send()).status, 201);
});

test('reset rolls back password and token consumption if closing sessions fails', async t => {
  const account = require('../backend/services/user/accountAccess');
  const sessions = require('../backend/models/user/userRefreshTokenModel');
  const user = await signup();
  const token = await recovery(user.email);
  const failure = t.mock.method(sessions, 'revokeAllUserTokens', async () => { throw new Error('test interruption'); });
  await assert.rejects(account.redeem(token, 'password_reset', changed), /test interruption/);
  failure.mock.restore();
  assert.equal((await login(user.email)).status, 200);
  assert.equal((await reset(token)).status, 200);
  assert.equal((await login(user.email, changed)).status, 200);
});

test('an expired refresh session ends access without affecting a new login', async () => {
  const user = await signup();
  await database.run("UPDATE user_refresh_tokens SET expires_at=now()-interval '1 minute' WHERE user_id=$1", [user.id]);
  assert.equal((await market.api('users/me', user.accessToken)).status, 401);
  assert.equal((await post('refresh', { refreshToken: user.refreshToken })).status, 401);
  assert.equal((await login(user.username)).status, 200);
});

const changeEmail = (user, email, currentPassword = password) =>
  market.api('users/' + user.id, user.token, { email, currentPassword }, 'PUT');
const confirmChange = (user, email, code) => post('confirm-email-change', { email, code }, user.token);
const codeFor = email => mailbox.letters.findLast(letter => letter.to === email)?.text.match(/\b[A-F0-9]{16}\b/)?.[0];

test('a failed delivery, typo and delayed code leave the old verified contact and booking intact', async t => {
  const buyer = await market.member('Buyer');
  const owner = await market.member('Owner');
  const site = await market.publish(owner);
  const booking = await require('../testing/reservations').reserve(market.api, buyer, owner, site);
  const before = buyer.username + '@example.com';
  const email = unique('Correct') + '@example.com';
  const typo = unique('Typo') + '@example.com';
  assert.equal((await changeEmail(buyer, email, 'wrong')).status, 400);
  assert.equal(codeFor(email), undefined);
  mailbox.reject = true;
  t.after(() => { mailbox.reject = false; });
  assert.equal((await changeEmail(buyer, email)).status, 503);
  mailbox.reject = false;
  assert.equal((await changeEmail(buyer, before)).status, 400);
  assert.equal((await changeEmail(buyer, owner.username + '@example.com')).status, 409);
  assert.equal((await changeEmail(buyer, typo)).status, 202);
  const stale = codeFor(typo);
  assert.ok(stale);
  const next = await changeEmail(buyer, email);
  assert.equal(next.status, 202);
  const code = codeFor(email);
  assert.ok(code && !JSON.stringify(next).includes(code));
  assert.equal((await confirmChange(buyer, typo, stale)).status, 400);
  assert.equal((await confirmChange(buyer, typo, code)).status, 400);
  assert.equal((await confirmChange(owner, email, code)).status, 400);
  const me = await market.api('users/me', buyer.token);
  assert.equal(me.email, before);
  assert.equal(me.email_verified, true);
  const second = await login(before);
  const results = await Promise.all([confirmChange(buyer, email, code), confirmChange(buyer, email, code)]);
  assert.equal(results.filter(r => r.status === 200).length, 1);
  assert.ok(results.every(r => [200,400,401].includes(r.status)));
  assert.equal((await market.api('users/me', second.accessToken)).status, 401);
  assert.equal((await market.api('users/me', buyer.token)).status, 401);
  assert.equal((await login(before)).status, 401);
  const restored = await login(email);
  assert.equal(restored.user.id, buyer.id);
  assert.equal(restored.user.email_verified, true);
  const row = (await market.api('campaigns/bookings?id=' + booking.id, restored.accessToken)).data[0];
  assert.equal(row.status, 'confirmed');
  assert.equal(row.budget_remaining, '59.75');
});

test('expired codes, password recovery and the hourly limit preserve the original address', async () => {
  const member = await market.member('Member');
  const before = member.username + '@example.com';
  const email = unique('New') + '@example.com';
  assert.equal((await changeEmail(member,email)).status, 202);
  await database.run("UPDATE user_verification_tokens SET expires_at=now() AT TIME ZONE 'UTC' WHERE user_id=$1 AND type='email_change'", [member.id]);
  assert.equal((await confirmChange(member,email,codeFor(email))).status, 400);
  assert.equal((await changeEmail(member,email)).status, 202);
  const old = codeFor(email);
  assert.equal((await reset(await recovery(before))).status, 200);
  member.token = (await login(before, changed)).accessToken;
  assert.equal((await confirmChange(member,email,old)).status, 400);
  for (let i=0; i<3; i++) assert.equal((await changeEmail(member,email,changed)).status, 202);
  const latest = codeFor(email);
  assert.equal((await changeEmail(member,email,changed)).status, 429);
  assert.equal((await confirmChange(member,email,latest)).status, 200);
});

test('two members confirming one address keep one owner and a usable account for the other', async () => {
  const members = [await market.member('First'), await market.member('Second')];
  const email = unique('Shared') + '@example.com';
  const codes = [];
  for (const member of members) {
    assert.equal((await changeEmail(member,email)).status,202);
    codes.push(codeFor(email));
  }
  const results = await Promise.all(members.map((member,i) => confirmChange(member,email,codes[i])));
  assert.deepEqual(results.map(r => r.status).sort(),[200,409]);
  const loser = results.findIndex(r => r.status === 409);
  const me = await market.api('users/me',members[loser].token);
  assert.equal(me.email,members[loser].username + '@example.com');
  assert.equal(me.email_verified,true);
  assert.equal((await login(email)).user.id,members[1-loser].id);
});

test('email confirmation rolls back the address and code when session closure fails', async t => {
  const service = require('../backend/services/user/accountAccess');
  const sessions = require('../backend/models/user/userRefreshTokenModel');
  const user = await market.member('Rollback');
  const email = unique('Retry') + '@example.com';
  assert.equal((await changeEmail(user,email)).status,202);
  const code = codeFor(email);
  const fail = t.mock.method(sessions, 'revokeAllUserTokens', async () => { throw new Error('test interruption'); });
  await assert.rejects(service.confirmEmailChange(user.id,{email,code}), /test interruption/);
  fail.mock.restore();
  assert.equal((await market.api('users/me',user.token)).email, user.username + '@example.com');
  assert.equal((await confirmChange(user,email,code)).status,200);
});

test('an upgrade reports conflicting account IDs before enforcing the mailbox key', async () => {
  const sql = await require('node:fs/promises').readFile(
    require.resolve('../backend/migrations/029_platform_revisions_email.sql'), 'utf8');
  const db = await database.pool.connect();
  try {
    await db.query(`BEGIN;
      CREATE SCHEMA upgrade_test;
      SET LOCAL search_path = upgrade_test;
      CREATE TABLE users (id integer, email text UNIQUE);
      CREATE TABLE platform_moderation (platform_id integer);
      CREATE TABLE platform_pricing (platform_id integer);
      INSERT INTO platform_moderation VALUES (1);
      INSERT INTO platform_pricing VALUES (1);
      INSERT INTO users VALUES (1,'Contact@example.com'), (2,'Contact@EXAMPLE.Com');
      SAVEPOINT before_upgrade`);
    await assert.rejects(db.query(sql), /user ID groups \{1,2\}/);
    await db.query('ROLLBACK TO SAVEPOINT before_upgrade');
    assert.equal((await db.query('SELECT id FROM users')).rowCount,2);
    await db.query("UPDATE users SET email='contact@example.com' WHERE id=2");
    await db.query(sql);
    const migrated = await db.query('SELECT review_round, pricing_revision FROM platform_moderation JOIN platform_pricing USING (platform_id)');
    assert.deepEqual(migrated.rows,[{review_round:2,pricing_revision:2}]);
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
});

test('one mailbox key across concurrent registration, sign-in, email change and recovery', async () => {
  const local = unique('Mailbox');
  const email = local + '@example.com';
  const variant = local + '@EXAMPLE.Com';
  const attempts = await Promise.all([email,variant].map(address =>
    post('register', {username:unique('User'),email:address,password})));
  assert.deepEqual(attempts.map(r => r.status).sort(), [201,409]);
  const id = attempts.find(r => r.status === 201).user.id;
  assert.equal((await login(email)).user.id,id);
  assert.equal((await login(variant)).user.id,id);
  assert.equal((await login(email.toLowerCase())).status,401);
  const member = await market.member('Move');
  assert.equal((await changeEmail(member,variant)).status,409);
  assert.equal((await changeEmail(member,member.username+'@EXAMPLE.COM')).status,400);
  const replacing = unique('New') + '@example.com';
  const upperDomain = replacing.replace('@example.com','@EXAMPLE.COM');
  assert.equal((await changeEmail(member,replacing)).status,202);
  assert.equal((await confirmChange(member,upperDomain,codeFor(replacing))).status,200);
  assert.equal((await login(replacing)).user.id,member.id);
  const token = await recovery(upperDomain,replacing);
  assert.equal((await reset(token)).status,200);
  assert.equal((await login(upperDomain,changed)).user.id,member.id);
});

// Run last because this deliberately exhausts the shared verification limit.
test('throttling repeated failed confirmations leaves the login endpoint available', async () => {
  const user = await signup();
  const token = user.id + '.' + 'a'.repeat(64);
  for (let i = 0; i < 15; i++) {
    if ((await verify(token)).status === 429) break;
  }
  assert.equal((await verify(token)).status, 429);
  assert.equal((await login(user.username)).status, 200);
});
