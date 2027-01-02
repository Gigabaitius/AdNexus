const { test, before, after } = require('node:test');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const worker = (...args) => execFile(process.execPath, [require.resolve('../testing/deadlineWorker'), ...args],
  { timeout: 30000 });
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, password } = require('../testing/marketplace');
const mailbox = require('../testing/mailbox');
const deadlines = require('../backend/services/campaign/deadlines');

let market, buyer, owner, site, reviewer;
before(async () => {
  market = marketplace(await start());
  buyer = await market.member('Buyer');
  owner = await market.member('Owner');
  site = await market.publish(owner);
  reviewer = (await database.get("SELECT id FROM users WHERE username='DemoAdmin'")).id;
});
after(stop);

// Separate campaigns on one platform, each with its own approved object.
async function pending(count, end = 2) {
  const rows = await database.all(`WITH drafts AS (
      INSERT INTO campaigns(user_id,title,objective,budget_total,currency,start_date,end_date,visibility,planning_only,status)
      SELECT $1,'Private campaign ' || i,'traffic',100,'EUR',$2,$3,'private',true,'active'
      FROM generate_series(1,$4::int) i RETURNING id
    ), objects AS (
      INSERT INTO campaign_ad_objects(campaign_id,version,kind,name,offer,destination,represented_by,
        principal,evidence,status,reviewed_by,reviewed_at)
      SELECT id,1,'service','Tour','Private brief','https://example.com','self','Agency','',
        'approved',$5,now() FROM drafts RETURNING campaign_id
    )
    INSERT INTO placement_requests(campaign_id,platform_id,recipient_id,ad_format,pricing_model,unit_price,currency,
      object_version,platform_version,requested_url)
    SELECT campaign_id,p.id,p.user_id,'native','cpm',10,'EUR',1,p.reputation_version,p.url
    FROM objects CROSS JOIN platforms p WHERE p.id=$6 RETURNING id`,
  [buyer.id,day(-5),day(end),count,reviewer,site.id]);
  assert.equal(rows.length,count);
  return rows.map(row => row.id).sort((a,b) => a-b);
}

// The test access token lasts one minute. Queue recovery may take longer
// on a busy runner. Authenticate for the withdrawal being tested.
async function buyerSession() {
  const login = await market.api('users/login', null, {usernameOrEmail:buyer.username, password});
  assert.equal(login.status,200);
  return login.accessToken;
}

const messages = id => mailbox.letters.filter(m => m.text.trim().endsWith('#requests/' + id));
const retry = id => database.run("UPDATE placement_reminders SET retry_at=now() WHERE request_id=$1", [id]);
const receipt = id => database.get(`SELECT sent_at, retry_at > now() AS waiting FROM placement_reminders
  WHERE request_id=$1 AND action='request_review'`,[id]);

test('one restart closes all 101 expired requests and two workers never repeat a decision', async () => {
  const ids = await pending(101,0);
  await deadlines.run();
  const closed = await database.get(`SELECT count(*)::int AS total FROM placement_requests
    WHERE id=ANY($1::int[]) AND closed_at IS NOT NULL AND closed_by IS NULL`,[ids]);
  assert.equal(closed.total,101);
  await Promise.all([deadlines.run(),deadlines.run()]);
  for (const user of [buyer,owner]) {
    const notices = await database.get(`SELECT count(*)::int AS total FROM notifications
      WHERE user_id=$1 AND title='Negotiation closed without booking'`,[user.id]);
    assert.equal(notices.total,101);
  }
  assert.equal(mailbox.letters.filter(m => m.text.includes('Due by')).length,0);
});

test('one pass delivers the 51st reminder and skips a request withdrawn during delivery', async t => {
  const ids = await pending(52);
  const cancelled = ids.splice(20,1)[0];
  const token = await buyerSession();
  const mail = require('../backend/services/user/accountMail');
  const deliver = mail.deadline;
  let changed = false;
  t.mock.method(mail,'deadline',async (...args) => {
    if (!changed) {
      changed = true;
      const response = await market.api('campaigns/requests/'+cancelled+'/withdraw',token,{});
      assert.equal(response.status,200);
    }
    return deliver(...args);
  });
  await deadlines.run();
  assert.equal(messages(cancelled).length,0);
  assert.equal(await receipt(cancelled),undefined);
  assert.equal(messages(ids.at(-1)).length,1);
  await Promise.all([deadlines.run(),deadlines.run()]);
  for (const id of ids) {
    assert.equal(messages(id).length,1);
    assert.ok((await receipt(id)).sent_at);
  }
});

test('a transient failure recording SMTP acceptance does not resend or stop later reminders', async t => {
  const [first,second] = await pending(2);
  const run = database.run.bind(database);
  let interrupted = false;
  t.mock.method(database,'run',async (sql,params) => {
    if (!interrupted && /UPDATE placement_reminders SET sent_at/.test(sql)) {
      interrupted = true;
      throw Object.assign(new Error('Connection interrupted'),{ code:'ECONNRESET' });
    }
    return run(sql,params);
  });
  await deadlines.run();
  assert.ok(interrupted);
  assert.ok((await receipt(first)).sent_at);
  assert.ok((await receipt(second)).sent_at);
  await retry(first);
  await deadlines.run();
  assert.equal(messages(first).length,1);
  assert.equal(messages(second).length,1);
});

test('a process exits after claiming, the next process respects the lease, then two workers recover once', async () => {
  const [id] = await pending(1);
  await assert.rejects(worker('stop-after-claim'), {code:85});
  assert.deepEqual(await receipt(id),{sent_at:null,waiting:true});
  await worker();
  assert.equal(messages(id).length,0);
  await retry(id);
  await Promise.all([worker(),worker()]);
  assert.equal(messages(id).length,1);
  assert.ok((await receipt(id)).sent_at);
});

test('connection lost during SMTP DATA retries the same message only after the lease expires', async t => {
  const [id,other] = await pending(2);
  mailbox.disconnectOnce = true;
  t.after(() => { mailbox.disconnectOnce = false; });
  await deadlines.run();
  assert.equal(messages(id).length,0);
  assert.deepEqual(await receipt(id),{sent_at:null,waiting:true});
  assert.equal(messages(other).length,1);
  await deadlines.run();
  assert.equal(messages(id).length,0);
  await retry(id);
  await worker();
  assert.equal(messages(id).length,1);
  const [sent] = messages(id);
  assert.match(sent.messageId,/^<[a-f0-9]{64}@127\.0\.0\.1>$/);
  assert.equal(sent.messageId,mailbox.interruptedId);
  assert.notEqual(sent.messageId,messages(other)[0].messageId);
  assert.equal(sent.to,owner.username+'@example.com');
  assert.ok(!sent.text.includes('Private'));
});

test('withdrawal while a process is down cancels delivery even after the lease expires', async () => {
  const [id] = await pending(1);
  await assert.rejects(worker('stop-after-claim'), {code:85});
  assert.equal((await market.api('campaigns/requests/'+id+'/withdraw',await buyerSession(),{})).status,200);
  await retry(id);
  await worker();
  assert.equal(messages(id).length,0);
  assert.equal((await receipt(id)).sent_at,null);
});

test('slow SMTP does not delay a negotiation deadline or start another delivery loop', async t => {
  const [id] = await pending(1);
  const mail = require('../backend/services/user/accountMail');
  const deliver = mail.deadline;
  const hold = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const state = {};
  t.mock.method(mail,'deadline',async (...args) => {
    entered.resolve();
    await hold.promise;
    return deliver(...args);
  });
  const slow = deadlines.run(state);
  try {
    await Promise.race([entered.promise,slow.then(() => assert.fail('Expected a pending delivery'))]);
    const [expired] = await pending(1,0);
    const [next] = await pending(1);
    await deadlines.run(state);
    const row = await database.get('SELECT closed_at FROM placement_requests WHERE id=$1',[expired]);
    assert.ok(row.closed_at);
    assert.equal(await receipt(next),undefined);
  } finally {
    hold.resolve();
    await slow;
  }
  await deadlines.run(state);
  assert.equal(messages(id).length,1);
});
