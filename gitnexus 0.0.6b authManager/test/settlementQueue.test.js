const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, database } = require('../testing/app');
const { marketplace, day, password } = require('../testing/marketplace');
const { sweep } = require('../backend/services/campaign/settlement');

after(stop);

// Generate non-overlapping placements in one private database. The only reviewer
// has ruled on the first 100 and cannot hear their appeals.
async function overduePlacements(buyer, owner, site) {
  const bookings = await database.all(`WITH drafts AS (
      INSERT INTO campaigns(user_id,title,objective,budget_total,currency,start_date,end_date,visibility,planning_only,status)
      SELECT $1,'Queue ' || i, 'traffic',100,'EUR',$4::date,$4::date + 110,'private',true,'active'
      FROM generate_series(1,101) i RETURNING id
    ), requests AS (
      INSERT INTO placement_requests(campaign_id, platform_id, recipient_id, ad_format, pricing_model,
        unit_price,currency,status,decided_at)
      SELECT id,$3,$2,'native','cpm',10,'EUR','accepted',now() FROM drafts RETURNING id,campaign_id
    ), terms AS (
      INSERT INTO placement_proposals(request_id,author_id,start_date,end_date,volume,calculated_total,agreed_price)
      SELECT id,$1,d,d,1000,10,10 FROM (
        SELECT id, $4::date + row_number() OVER (ORDER BY id)::int AS d FROM requests
      ) slots RETURNING id,request_id,start_date
    )
    INSERT INTO campaign_platforms(placement_request_id,proposal_id,campaign_id,platform_id,status,
      start_date,end_date,agreed_price,pricing_model,currency,ad_format,created_by)
    SELECT r.id,t.id,r.campaign_id,$3,'approved',t.start_date,t.start_date,10,'cpm','EUR','native',$1
    FROM terms t JOIN requests r ON r.id=t.request_id RETURNING id`,[buyer,owner,site,day(-120)]);
  assert.equal(bookings.length,101);
  return bookings.map(b=>b.id).sort((a,b) => a-b);
}

async function backlog(ids, reviewer) {
  const last = ids.pop();
  await database.run(`INSERT INTO booking_disputes(booking_id,round,reason,evidence,due_on,assigned_to,
      ruled_at,outcome,accepted_amount,fault,explanation,appeal_until)
    SELECT id,1,'Original','{}',$2,$3,now(),'fulfilled',10,'none','Reviewed',$4 FROM unnest($1::int[]) id`,
  [ids,day(-4),reviewer,day(3)]);
  await database.run(`INSERT INTO booking_disputes(booking_id,round,reason,evidence,due_on)
    SELECT id,2,'Appeal','{}'::jsonb,$2::date FROM unnest($1::int[]) id
    UNION ALL SELECT $3::int,1,'New case','{}',$4::date`,[ids,day(-2),last,day(-1)]);
  return last;
}

test('100 appeals without an independent reviewer cannot block the next eligible dispute', async () => {
  const market = marketplace(await start());
  const buyer = await market.member('Buyer');
  const owner = await market.member('Owner');
  const site = await market.publish(owner);
  const admin = await database.get("SELECT id FROM users WHERE username='DemoAdmin'");
  const ids = await overduePlacements(buyer.id,owner.id,site.id);
  const execution = require('../backend/services/campaign/execution');
  await execution.sweep();
  const missed = await database.get(`SELECT count(DISTINCT booking_id)::int AS total FROM booking_execution_events
    WHERE booking_id=ANY($1::int[]) AND kind='material_late'`,[ids]);
  assert.equal(missed.total,101);
  const last = await backlog(ids,admin.id);
  const status = () => database.get('SELECT assigned_to, overdue_notified_at FROM booking_disputes WHERE booking_id=$1',[last]);
  await sweep();
  assert.equal((await status()).assigned_to,admin.id);
  assert.ok((await status()).overdue_notified_at);
  const pending = () => database.get(`SELECT count(*)::int AS total FROM booking_disputes
    WHERE round=2 AND assigned_to IS NULL AND ruled_at IS NULL`);
  assert.equal((await pending()).total,100);

  const token = (await market.api('users/login',null,{usernameOrEmail:'DemoAdmin',password})).accessToken;
  const attention = query => market.api('campaigns/settlement/attention?' + query,token);
  const page = await attention('page=11');
  assert.deepEqual(page.counts,{total:101,unassigned:100,overdue:101});
  assert.equal(page.pagination.totalPages,11);
  assert.deepEqual(page.data.map(r=>r.booking_id),[last]);
  const filtered = await attention('filter=unassigned&page=11');
  assert.equal(filtered.pagination.totalPages,10);
  assert.equal(filtered.pagination.total,100);
  assert.deepEqual(filtered.data,[]);
  assert.deepEqual(filtered.counts,page.counts);

  // Nothing can be assigned yet. A retry must neither settle nor warn twice.
  await sweep();
  const reserved = await database.get(`SELECT count(*)::int AS total FROM booking_settlement
    WHERE state IN ('disputed','appeal') AND accepted_amount IS NULL`);
  assert.equal(reserved.total,101);
  const other = await market.member('Reviewer');
  await database.run('UPDATE users SET is_moderator=1 WHERE id=$1',[other.id]);
  await Promise.all([sweep(),sweep()]);
  assert.equal((await pending()).total,0);
  const allLate = await attention('filter=overdue');
  assert.deepEqual(allLate.counts,{total:101,unassigned:0,overdue:101});
  assert.equal(allLate.data.length,10);
  assert.equal(allLate.pagination.total,101);
  const appeals = await database.get(`SELECT count(*)::int AS total FROM booking_disputes
    WHERE round=2 AND assigned_to=$1 AND ruled_at IS NULL AND accepted_amount IS NULL`,[other.id]);
  assert.equal(appeals.total,100);
  const notices = await database.get(`SELECT count(*)::int AS total FROM notifications
    WHERE user_id=$1 AND title LIKE 'Review overdue%'`,[buyer.id]);
  assert.equal(notices.total,101);
  const assignments = await database.get(`SELECT count(*)::int AS total FROM notifications
    WHERE user_id=$1 AND title='Placement dispute assigned'`,[other.id]);
  assert.equal(assignments.total,100);
});
