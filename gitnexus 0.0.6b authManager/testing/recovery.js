// Run separately from npm test. Requires pg_dump and pg_restore on PATH.
// The source and destination are disposable databases created by this check.
const assert = require('node:assert/strict');
const { execFileSync, fork } = require('node:child_process');
const { once } = require('node:events');
const { Client } = require('pg');
const { marketplace, password } = require('./marketplace');

const upgrades = [
  '015_email_change.sql', '016_dispute_assignments.sql', '017_platform_access_interruptions.sql',
  '018_placement_verification.sql', '019_ad_object_reviews.sql', '020_publication_timing.sql',
  '021_platform_capacity.sql', '022_delivery_evidence.sql', '023_review_order.sql', '024_budget_acceptance.sql',
  '025_advertiser_verification.sql', '026_campaign_selections.sql', '027_campaign_replacements.sql',
  '028_reliability_history.sql', '029_platform_revisions_email.sql', '030_dispute_media.sql',
  '031_handoff_reliability.sql','032_independent_reviews.sql','033_campaign_lifecycle.sql'
];
const pathFor = id => 'campaigns/bookings/'+id+'/creative';
async function attachment(origin,id,token) {
  const {api} = marketplace(origin);
  const ad = (await api(pathFor(id),token)).data[0];
  const response = await fetch(origin+'/api/'+pathFor(id)+'/files/'+ad.files[0].id,
    {headers:{Authorization:'Bearer '+token}});
  assert.equal(response.status,200);
  return Buffer.from(await response.arrayBuffer()).toString('base64');
}

async function prepare(origin,db) {
  const { reserve } = require('./reservations');
  const { setWindow } = require('./publications');
  const market = marketplace(origin);
  const buyer = await market.member('Brand');
  const host = await market.member('Publisher');
  const site = await market.publish(host);
  const active = await reserve(market.api,buyer,host,site,10,3);
  const late = await reserve(market.api,buyer,host,site,20,3);
  const buffer = await require('sharp')({create:{width:120,height:60,channels:3,background:'#274e81'}}).png().toBuffer();
  const body = new FormData();
  const ad = {revision:0,action:'submit',headline:'Travel',body:'City walks',cta:'Join',
    landing_url:'https://example.com/guide',media:'replace'};
  for (const [key,value] of Object.entries(ad)) body.append(key,value);
  body.append('files',new Blob([buffer],{type:'image/png'}),'poster.png');
  const saved = await fetch(origin+'/api/'+pathFor(active.id),{
    method:'PUT',body,headers:{Authorization:'Bearer '+buyer.token}
  });
  assert.equal(saved.status,200);
  await setWindow(db,late,-11,-10);
  return {buyer:buyer.username,host:host.username,active,late,bytes:await attachment(origin,active.id,buyer.token)};
}

// A new Node process opens only the restored database. No original pool or in-memory state.
async function resume({buyer,host,active,late,bytes}) {
  assert.equal(process.env.NODE_ENV,'test');
  assert.match(process.env.DB_NAME,/^adnexus_test_[0-9a-f]{20}_restored$/);
  const {database} = require('../backend/config/database');
  const {startServer} = require('../backend/server');
  const deadlines = require('../backend/services/campaign/deadlines');
  let server;
  try {
    server = await startServer(0,'127.0.0.1');
    const { runMigrations } = require('../backend/migrations/migrationRunner');
    await runMigrations();
    const migrations = await database.all(`SELECT filename FROM migrations
      WHERE filename = ANY($1::text[]) ORDER BY filename`,[upgrades]);
    assert.deepEqual(migrations.map(row=>row.filename),upgrades);
    await database.get('SELECT final_at FROM reputation_outcomes LIMIT 0');
    const recovered = await database.all(`SELECT r.platform_version AS requested, t.platform_version AS offered, t.acceptance_basis,
      r.requested_url = t.platform_url AS same_url FROM campaign_platforms b
      JOIN placement_requests r ON r.id = b.placement_request_id JOIN placement_proposals t ON t.id = b.proposal_id
      WHERE b.id IN ($1, $2)`, [active.id, late.id]);
    assert.deepEqual(recovered, [active, late].map(() => ({requested:1, offered:1, acceptance_basis:null, same_url:true})));
    assert.deepEqual(await database.all('SELECT id FROM ad_object_reports'),[]);
    assert.deepEqual(await database.all('SELECT reviewer_id FROM ad_evidence_views'),[]);
    assert.deepEqual(await database.all('SELECT campaign_id FROM ad_domain_proofs'),[]);
    assert.deepEqual(await database.all('SELECT campaign_id FROM campaign_selections'),[]);
    assert.deepEqual(await database.all('SELECT source_id FROM campaign_replacements'),[]);
    assert.deepEqual(await database.all('SELECT campaign_id FROM campaign_ad_objects WHERE review_checks IS NOT NULL OR evidence_removed_at IS NOT NULL'),[]);
    assert.equal((await database.all('SELECT id FROM dispute_assignments')).length,0);
    assert.deepEqual(await database.all('SELECT on_time_material,material_result,proof_result,response_events FROM placement_facts'),[]);
    const origin = 'http://127.0.0.1:'+server.address().port;
    const {api} = marketplace(origin);
    await deadlines.run();
    await deadlines.run();
    const login = async usernameOrEmail => (await api('users/login',null,{usernameOrEmail,password})).accessToken;
    const owner = await login(host);
    const advertiser = await login(buyer);
    assert.equal(await attachment(origin,active.id,owner),bytes);
    const answer = () => api(pathFor(active.id)+'/review',owner,{revision:1,decision:'approved'});
    assert.equal((await answer()).status,200);
    assert.equal((await answer()).status,409);
    const states = await api('campaigns/bookings?id='+active.id,advertiser);
    assert.equal(states.data[0].creative_status,'approved');
    const record = (await api('campaigns/settlement/'+late.id,advertiser)).data;
    assert.equal(record.state,'disputed');
    assert.equal(record.cases.length,1);
    assert.equal(record.cases[0].opened_by,'system');
    const notices = await database.all("SELECT user_id FROM notifications WHERE type='booking_dispute'");
    assert.equal(notices.length,2);
    assert.equal(new Set(notices.map(row=>row.user_id)).size,2);
    const campaigns = (await api('campaigns/drafts',advertiser)).data;
    assert.equal(campaigns.length,2);
    for (const item of campaigns) {
      assert.equal(item.status,'active');
      assert.equal(item.blockers.length,1);
      assert.equal(item.can_close,false);
      assert.deepEqual([item.accepted_total,item.reserved_total,item.budget_remaining],['0.00','40.25','59.75']);
    }
    console.log('Verified attachment bytes, logins, continued approval, budgets, one dispute and two notices after restart.');
  } finally {
    if (server) await new Promise(resolve=>server.close(resolve));
    await database.close();
  }
}

async function check() {
  const app = require('./app');
  const source = process.env.DB_NAME;
  assert.match(source,/^adnexus_test_[0-9a-f]{20}$/);
  const target = source+'_restored';
  const options = app.database.pool.options;
  const admin = new Client({host:options.host,port:options.port,user:options.user,
    password:options.password,database:'postgres',ssl:options.ssl});
  const env = {...process.env,PGHOST:options.host,PGPORT:String(options.port),PGUSER:options.user,
    PGPASSWORD:options.password||'',PGSSLMODE:options.ssl?'require':'disable'};
  let created = false;
  await admin.connect();
  try {
    const fixture = await prepare(await app.start(),app.database);
    // Reproduce the 014 verification constraint in the disposable source only.
    // Keep the two live fixtures and their actual attachments through the upgrade.
    await app.database.withTransaction(async () => {
      const current = await app.database.get('SELECT current_database() AS name');
      assert.equal(current.name,source);
      await app.database.run(`ALTER TABLE user_verification_tokens
        DROP CONSTRAINT user_verification_tokens_type_check,
        ADD CONSTRAINT user_verification_tokens_type_check
          CHECK (type IN ('email','phone','password_reset','api_activation'))`);
      await app.database.run('DROP VIEW campaign_commitments');
      await app.database.run('DROP INDEX planning_expiry, planning_advertiser_list');
      await app.database.run('ALTER TABLE campaigns DROP CONSTRAINT planning_campaign_state, DROP COLUMN archived_at');
      await app.database.run("UPDATE campaigns SET status='draft', launched_at=NULL WHERE planning_only");
      await app.database.run(`ALTER TABLE campaigns ADD CONSTRAINT planning_campaign_stays_draft
        CHECK (NOT planning_only OR (status IS NOT DISTINCT FROM 'draft' AND visibility IS NOT DISTINCT FROM 'private'))`);
      await app.database.run('DROP FUNCTION dispute_context(integer), dispute_page_history(integer,integer)');
      await app.database.run('ALTER TABLE booking_disputes DROP COLUMN evidence_revision, DROP COLUMN unassigned_notified_at');
      await app.database.run('DROP FUNCTION flag_conflicted_orders(integer)');
      await app.database.run('DROP VIEW current_order_rechecks');
      await app.database.run('DROP TABLE ad_order_rechecks');
      await app.database.run('DROP FUNCTION independent_reviewer(integer,integer,integer), campaign_outsider(integer,integer)');
      await app.database.run('DROP INDEX placement_campaign_recipient');
      await app.database.run('DROP FUNCTION approved_ad_files(integer,integer)');
      await app.database.run('DROP INDEX users_email_key_unique');
      await app.database.run('DROP FUNCTION account_email_key(text)');
      await app.database.run('ALTER TABLE platform_moderation DROP COLUMN review_round');
      await app.database.run('ALTER TABLE platform_pricing DROP COLUMN pricing_revision');
      await app.database.run('DROP TABLE campaign_replacements');
      await app.database.run('DROP INDEX placement_request_campaign_id');
      await app.database.run('ALTER TABLE placement_requests DROP COLUMN platform_version, DROP COLUMN requested_url');
      await app.database.run('ALTER TABLE placement_proposals DROP COLUMN platform_version, DROP COLUMN acceptance_basis, DROP COLUMN measurement_source, DROP COLUMN fixed_total');
      await app.database.run('ALTER TABLE booking_reports DROP COLUMN acceptance_event_id, DROP COLUMN acceptance_checked');
      await app.database.run(`ALTER TABLE booking_execution_events DROP CONSTRAINT observed_publication_event,
        DROP COLUMN observation, DROP COLUMN replacement_url`);
      await app.database.run('ALTER TABLE booking_disputes DROP COLUMN delivery_basis');
      await app.database.run('ALTER TABLE booking_disputes DROP COLUMN publication_id, DROP COLUMN published_at, DROP COLUMN publication_source');
      await app.database.run('ALTER TABLE campaign_ad_objects DROP COLUMN review_round, DROP COLUMN review_checks, DROP COLUMN evidence_removed_at, ALTER COLUMN evidence SET NOT NULL');
      const removed = await app.database.run(`DELETE FROM migrations
        WHERE filename = ANY($1::text[])`,[upgrades]);
      assert.equal(removed.changes,upgrades.length);
    });
    // Omit the new journals, their sequences and the dependent view rebuilt by the migrations.
    const dump = execFileSync('pg_dump',['-w','-Fc','--exclude-table=public.dispute_assignments*',
      '--exclude-table=public.campaign_selections','--exclude-table=public.ad_domain_proofs','--exclude-table=public.ad_evidence_views','--exclude-table=public.ad_object_reports*',
      '--exclude-table=public.platform_access_interruptions*','--exclude-table=public.placement_facts','--exclude-table=public.campaign_budget_summary',
      '-d',source],{env,maxBuffer:32*1024*1024});
    await admin.query('CREATE DATABASE '+target+' TEMPLATE template0');
    created = true;
    execFileSync('pg_restore',['-w','--no-owner','--no-acl','--single-transaction','-d',target],{env,input:dump});
    const child = fork(__filename,[],{env:{...process.env,DB_NAME:target}});
    const exit = once(child,'exit');
    child.send(fixture);
    const [code] = await exit;
    assert.equal(code,0,'Recovery check failed');
  } finally {
    try {
      if (created) await admin.query('DROP DATABASE '+target);
    } finally {
      await admin.end();
      await app.stop();
    }
  }
}

function fail(error) {
  console.error(error.message);
  process.exitCode = 1;
}
if (process.send) process.once('message',fixture=>resume(fixture).catch(fail));
else check().catch(fail);
