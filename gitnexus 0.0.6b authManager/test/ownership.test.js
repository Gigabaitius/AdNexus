const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const whileBlocked = require('../testing/whileBlocked');
const { Resolver } = require('node:dns/promises');
const { start, stop, database } = require('../testing/app');
const { marketplace, unique, password } = require('../testing/marketplace');

let api, member, publish, admin;
before(async () => {
  ({ api, member, publish } = marketplace(await start()));
  const login = await api('users/login', null, { usernameOrEmail: 'DemoAdmin', password });
  admin = { id: login.user.id, token: login.accessToken };
});
after(stop);

async function makeDraft(owner) {
  const name = unique('Website');
  const response = await api('platforms', owner.token, {
    name, url: 'https://' + name + '.example.org/about', type: 'website',
    audience_size: 500, ad_formats: { supports_video: true }, currency: 'EUR',
    pricing_model: 'cpm', pricing: { cpm: 19 }
  });
  assert.equal(response.status, 201);
  return response.data;
}

test('manual verification requires a submitted code checked by a different moderator', async () => {
  const owner = await member('Editor');
  const other = await member('Other');
  const item = await publish(owner, {}, false);
  const path = 'platforms/' + item.id + '/verify';
  const review = 'platforms/verification/' + item.id;
  const queue = 'platforms/verification/pending';
  assert.equal((await api(path, other.token, { method: 'manual' })).status, 404);
  assert.equal((await api(path, owner.token, { method: 'oauth' })).status, 400);
  const proof = (await api(path, owner.token, { method: 'manual' })).data;
  assert.match(proof.code, /^adnexus-verify-[a-f0-9]{32}$/);
  assert.equal((await api(path, owner.token)).data.code, proof.code);
  assert.equal((await api(path, other.token)).status, 404);
  const check = { challenge_id: proof.challenge_id };
  const approve = { ...check, decision: 'approved', code: proof.code };
  assert.equal((await api(review, admin.token, approve)).status, 409);
  assert.equal((await api(path + '/check', owner.token, check)).data.submitted, true);
  assert.equal((await api(queue, owner.token)).status, 403);
  const pending = await api(queue, admin.token);
  assert.ok(pending.data.some(p => p.id === item.id));
  assert.ok(!JSON.stringify(pending).includes(proof.code));
  assert.ok(!JSON.stringify(await api('platforms/search?ids=' + item.id)).includes(proof.code));
  assert.ok(!JSON.stringify(await api('platforms/' + item.id, admin.token)).includes(proof.code));
  assert.equal((await api(review, owner.token, approve)).status, 403);
  assert.equal((await api(review, admin.token, { ...approve, code: 'incorrect' })).status, 400);
  const decided = await Promise.all([api(review, admin.token, approve), api(review, admin.token, approve)]);
  assert.deepEqual(decided.map(r => r.status).sort(), [200, 409]);
  assert.equal((await api(path, owner.token)).data.status, 'verified');
  assert.equal((await api(path, owner.token)).data.code, undefined);
  const result = await api('platforms/search?ids=' + item.id + '&verificationStatus=verified');
  assert.equal(result.data[0].verification_status, 'verified');
  const notices = (await api('notifications', owner.token)).data;
  assert.equal(notices.filter(n => n.type === 'platform_ownership').length, 1);
});

test('manual proof expires, rejects self-review and supports rejection with feedback and retry', async () => {
  const item = await makeDraft(admin);
  const path = 'platforms/' + item.id + '/verify';
  const proof = (await api(path, admin.token, { method: 'manual' })).data;
  const check = { challenge_id: proof.challenge_id };
  await api(path + '/check', admin.token, check);
  const review = 'platforms/verification/' + item.id;
  assert.equal((await api(review, admin.token, { ...check, code: proof.code, decision: 'approved' })).status, 403);
  await database.run("UPDATE platform_verification SET proof_expires_at = now() - interval '1 minute' WHERE platform_id = $1", [item.id]);
  assert.equal((await api(path, admin.token)).data.status, 'expired');
  assert.equal((await api(path + '/check', admin.token, check)).status, 409);
  const second = (await api(path, admin.token, { method: 'manual' })).data;
  assert.notEqual(proof.code, second.code);

  const owner = await member('Another');
  const site = await makeDraft(owner);
  const start = 'platforms/' + site.id + '/verify';
  const fresh = (await api(start, owner.token, { method: 'manual' })).data;
  const reject = { challenge_id: fresh.challenge_id, decision: 'rejected' };
  await api(start + '/check', owner.token, { challenge_id: fresh.challenge_id });
  const decide = 'platforms/verification/' + site.id;
  assert.equal((await api(decide, admin.token, reject)).status, 400);
  assert.equal((await api(decide, admin.token, { ...reject, notes: 'Code missing' })).status, 200);
  assert.equal((await api(start, owner.token)).data.note, 'Code missing');
  assert.notEqual((await api(start, owner.token, { method: 'manual' })).data.code, fresh.code);
});

test('DNS requires an exact TXT entry for the hostname and an address change invalidates ownership', async t => {
  const owner = await member('Site');
  const item = await makeDraft(owner);
  const path = 'platforms/' + item.id + '/verify';
  const proof = (await api(path, owner.token, { method: 'dns_record' })).data;
  const expected = '_adnexus.' + new URL(item.url).hostname;
  assert.equal(proof.record, expected);
  let txt = [[proof.code + '-extra']];
  t.mock.method(Resolver.prototype, 'resolveTxt', async name => {
    assert.equal(name, expected + '.');
    return txt;
  });
  const check = () => api(path + '/check', owner.token, { challenge_id: proof.challenge_id, code: proof.code });
  assert.equal((await check()).status, 400);
  assert.equal((await check()).status, 429);
  assert.equal((await api(path, owner.token)).data.status, 'pending');
  await database.run('UPDATE platform_verification SET dns_checked_at = NULL WHERE platform_id = $1', [item.id]);
  txt = [['unrelated'], [proof.code.slice(0, 10), proof.code.slice(10)]];
  assert.equal((await check()).data.status, 'verified');
  assert.equal((await api('platforms', owner.token)).data[0].is_verified, true);
  const update = await api('platforms/' + item.id, owner.token, { url: 'https://example.org/' + item.name }, 'PUT');
  assert.equal(update.status, 200);
  assert.equal((await api(path, owner.token)).data.status, 'unverified');
  assert.equal((await check()).status, 409);
});

test('a late DNS response cannot verify a replaced or deleted platform', async t => {
  const owner = await member('Site');
  const item = await makeDraft(owner);
  const path = 'platforms/' + item.id + '/verify';
  const proof = (await api(path, owner.token, { method: 'dns_record' })).data;
  t.mock.method(Resolver.prototype, 'resolveTxt', async () => {
    await database.run("UPDATE platforms SET type = 'podcast' WHERE id = $1", [item.id]);
    return [[proof.code]];
  });
  assert.equal((await api(path + '/check', owner.token, { challenge_id: proof.challenge_id })).status, 409);
  assert.equal((await api(path, owner.token)).data.status, 'unverified');
  assert.equal((await api(path, owner.token, { method: 'dns_record' })).status, 400);
  assert.equal((await api(path, owner.token, { method: 'manual' })).status, 200);
  await database.run('UPDATE platforms SET deleted_at = now() WHERE id = $1', [item.id]);
  assert.equal((await api(path, owner.token)).status, 404);
});

test('notification read state is private, persisted, paginated and limited to in-app messages', async () => {
  const owner = await member('Owner');
  const other = await member('Reader');
  await publish(owner, {}, false);
  assert.equal((await api('notifications')).status, 401);
  const inbox = await api('notifications', owner.token);
  assert.equal(inbox.unread, 1);
  assert.equal(inbox.data[0].type, 'platform_moderation');
  const mark = 'notifications/' + inbox.data[0].id + '/read';
  assert.equal((await api(mark, other.token, {})).status, 404);
  assert.equal((await api(mark, owner.token, {})).unread, 0);
  assert.equal((await api('notifications', owner.token)).data[0].read, true);
  await database.run(`INSERT INTO notifications(user_id,type,title,message,channel)
    SELECT $1,'test','Check','Body',CASE WHEN i = 12 THEN 'email' ELSE 'in_app' END FROM generate_series(1,12) i`, [owner.id]);
  assert.equal((await api('notifications/count', owner.token)).unread, 11);
  assert.equal((await api('notifications?page=2', owner.token)).data.length, 2);
  assert.equal((await api('notifications/read-all', other.token, {})).unread, 0);
  assert.equal((await api('notifications/count', owner.token)).unread, 11);
  assert.equal((await api('notifications/read-all', owner.token, {})).unread, 0);
  assert.equal((await database.get("SELECT status FROM notifications WHERE user_id = $1 AND channel = 'email'", [owner.id])).status, 'pending');
});

test('legacy flags and expired ownership do not grant the catalog badge', async () => {
  const owner = await member('Site');
  const item = await publish(owner, {}, false);
  const search = () => api('platforms/search?ids=' + item.id + '&verificationStatus=verified');
  await database.run(`UPDATE platform_verification SET verification_status = 'verified',
    ownership_verified = true, verification_level = 1 WHERE platform_id = $1`, [item.id]);
  assert.equal((await search()).data.length, 0);
  await database.run(`UPDATE platform_verification SET ownership_method = 'manual',
    expires_at = (now() AT TIME ZONE 'UTC') - interval '1 day' WHERE platform_id = $1`, [item.id]);
  assert.equal((await search()).data.length, 0);
  const path = 'platforms/' + item.id + '/verify';
  assert.equal((await api(path, owner.token)).data.status, 'expired');
  assert.equal((await api(path, owner.token, { method: 'manual' })).data.status, 'pending');
});

for (const stage of ['listing','proof']) {
  test('revocation while waiting on a platform prevents approving its '+stage,async () => {
    const owner = await member('Owner');
    const site = await makeDraft(owner);
    const reviewer = await member('Reviewer');
    await database.run('UPDATE users SET is_moderator=1 WHERE id=$1',[reviewer.id]);
    const token = (await api('users/login',null,{usernameOrEmail:reviewer.username,password})).accessToken;
    const platform = 'platforms/'+site.id;
    const fields = {decision:'approved'};
    let url = 'platforms/moderation/'+site.id;
    if (stage==='listing') {
      assert.equal((await api(platform+'/submit-moderation',owner.token,{})).status,200);
    } else {
      const {challenge_id,code} = (await api(platform+'/verify',owner.token,{method:'manual'})).data;
      assert.equal((await api(platform+'/verify/check',owner.token,{challenge_id})).status,200);
      Object.assign(fields,{challenge_id,code});
      url = 'platforms/verification/'+site.id;
    }
    const result = await whileBlocked(database,
      client=>client.query('SELECT id FROM platforms WHERE id=$1 FOR UPDATE',[site.id]),
      ()=>api(url,token,fields),
      client=>client.query('UPDATE users SET is_moderator=0 WHERE id=$1',[reviewer.id]));
    assert.equal(result.status,403);
    assert.equal((await api(url,admin.token,fields)).status,200);
  });
}
