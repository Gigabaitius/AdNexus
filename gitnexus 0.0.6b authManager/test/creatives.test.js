const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { start, stop, database } = require('../testing/app');
const { marketplace, day } = require('../testing/marketplace');
const { reserve } = require('../testing/reservations');

let origin, api, buyer, owner, other, site, png;
before(async () => {
  origin = await start();
  const market = marketplace(origin);
  api = market.api;
  buyer = await market.member('Brand');
  owner = await market.member('Publisher');
  other = await market.member('Other');
  site = await market.publish(owner, { ad_formats: {
    supports_native: true, supports_banner: true, supports_carousel: true,
    supports_video: true, supports_audio: true, supports_stories: true
  } });
  png = await sharp({ create: { width: 20, height: 12, channels: 3, background: '#674bd8' } }).png().toBuffer();
});
after(stop);

const bookings = 'campaigns/bookings';
const create = (offset, format) => reserve(api, buyer, owner, site, offset, 1, format, { destination: 'https://example.com/travel?offer=1' });
const path = item => bookings + '/' + item.id + '/creative';
const read = (item, user = buyer) => api(path(item), user.token);
const ad = { revision: 0, action: 'submit', headline: 'Visit the lakes', body: 'Weekend sailing',
  cta: 'Explore', landing_url: 'https://example.com/travel?offer=1' };
const save = (item, overrides = {}, user = buyer) => api(path(item), user.token, { ...ad, ...overrides }, 'PUT');
const review = (item, revision, overrides = {}, user = owner) => api(path(item) + '/review', user.token,
  { revision, decision: 'approved', ...overrides });
const download = (item, id, user = buyer) => fetch(origin + '/api/' + path(item) + '/files/' + id,
  { headers: { Authorization: 'Bearer ' + user.token } });
async function upload(item, files, overrides = {}, user = buyer) {
  const body = new FormData();
  for (const [key, value] of Object.entries({ ...ad, media: 'replace', ...overrides })) body.append(key, value);
  for (const bytes of files) body.append('files', new Blob([bytes], { type: 'image/png' }), 'picture.png');
  const result = await fetch(origin + '/api/' + path(item),
    { headers: { Authorization: 'Bearer ' + user.token }, method: 'PUT', body });
  return { status: result.status, ...await result.json() };
}

test('draft copy, files and even the presence of a draft are private to the advertiser', async () => {
  const item = await create(3);
  assert.equal((await api(path(item))).status, 401);
  assert.equal((await read(item, other)).status, 404);
  assert.equal((await save(item, {}, owner)).status, 403);
  assert.equal((await save(item, {}, other)).status, 404);
  assert.equal((await upload(item, [png], {}, owner)).status, 403);
  const draft = await upload(item, [png], { action: 'draft', body: '', cta: '', landing_url: '' });
  assert.equal(draft.status, 200, draft.message);
  assert.deepEqual(draft.data, { version: 1, revision: 1, status: 'draft' });
  assert.deepEqual((await read(item, owner)).data, []);
  const filter = bookings + '?creative=draft&id=' + item.id;
  assert.equal((await api(filter, owner.token)).pagination.total, 0);
  assert.equal((await api(filter, buyer.token)).pagination.total, 1);
  const file = (await read(item)).data[0].files[0];
  assert.equal((await download(item, file.id, owner)).status, 404);
  assert.equal((await download(item, file.id, other)).status, 404);
  const response = await download(item, file.id);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/webp');
  assert.match(response.headers.get('cache-control'), /no-store/);
  const metadata = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
  assert.equal(metadata.width, 20);
  assert.equal((await review(item, 1)).status, 409);
  assert.equal((await save(item, { revision: 1, media: 'remove' })).status, 200);
  assert.equal((await download(item, file.id)).status, 404);
});

test('returning an ad requires feedback and preserves submitted copy and attachments through revision and approval', async () => {
  const item = await create(6);
  assert.equal((await upload(item, [png])).status, 200);
  const first = (await read(item, owner)).data[0];
  assert.equal(first.status, 'submitted');
  assert.equal((await review(item, 1, {}, buyer)).status, 403);
  assert.equal((await review(item, 1, {}, other)).status, 404);
  assert.equal((await save(item, { revision: 1 })).status, 409);
  assert.equal((await review(item, 1, { decision: 'changes_requested', comment: '  ' })).status, 400);
  const feedback = { decision: 'changes_requested', comment: 'Please use the summer dates.' };
  assert.equal((await review(item, 1, feedback)).status, 200);
  const next = await save(item, { revision: 2, action: 'draft', headline: 'Private draft' });
  assert.deepEqual(next.data, { version: 2, revision: 3, status: 'draft' });
  const visible = (await read(item, owner)).data;
  assert.equal(visible.length, 1);
  assert.equal(visible[0].headline, ad.headline);
  assert.equal(visible[0].review_comment, feedback.comment);
  const submitted = await save(item, { revision: 3, headline: 'Summer at the lakes' });
  assert.equal(submitted.data.version, 2);
  assert.equal((await review(item, 1)).status, 409);
  assert.equal((await review(item, 4, { comment: 'Ready.' })).status, 200);
  assert.equal((await save(item, { revision: 5 })).status, 409);
  assert.equal((await review(item, 5)).status, 409);
  const history = (await read(item)).data;
  assert.deepEqual(history.map(e => e.status), ['approved', 'changes_requested']);
  assert.deepEqual(history[0].files, first.files);
  assert.equal(history[0].review_comment, 'Ready.');
  assert.equal(history[1].headline, ad.headline);
  assert.equal((await download(item, first.files[0].id, owner)).status, 200);
  const notices = await database.all(`SELECT type, user_id FROM notifications
    WHERE action_url = $1 AND type LIKE 'creative_%' ORDER BY id`, ['/pages/account.html#bookings/' + item.id]);
  assert.deepEqual(notices.map(e => e.type), ['creative_submitted', 'creative_changes_requested',
    'creative_submitted', 'creative_approved']);
  assert.deepEqual(notices.map(e => e.user_id), [owner.id, buyer.id, owner.id, buyer.id]);
  const row = await database.get(`SELECT b.status, b.paid_amount, b.agreed_price, c.status AS campaign
    FROM campaign_platforms b JOIN campaigns c ON c.id = b.campaign_id WHERE b.id = $1`, [item.id]);
  assert.deepEqual(row, { status: 'approved', paid_amount: '0.00', agreed_price: '40.25', campaign: 'draft' });
});

test('incomplete submissions, malformed destinations, unsupported media and excess files are rejected', async () => {
  const item = await create(9, 'banner');
  for (const invalid of [{ headline: '' }, { headline: 'A'.repeat(121) }, { body: '' }, { cta: '' },
    { landing_url: 'file:///tmp' }, { landing_url: 'https://name:password@example.org' },
    { action: 'publish' }, { media: 'replace' }]) {
    assert.equal((await save(item, invalid)).status, 400);
  }
  assert.equal((await save(item)).status, 400);
  assert.equal((await upload(item, [Buffer.from('not a picture')])).status, 400);
  assert.equal((await upload(item, [png.subarray(0, 20)])).status, 400);
  assert.equal((await upload(item, [png, png])).status, 400);
  assert.equal((await upload(item, [Buffer.alloc(3 * 1024 * 1024 + 1)])).status, 413);
  assert.deepEqual((await read(item)).data, []);
  assert.equal((await upload(item, [png])).status, 200);
  const carousel = await create(10, 'carousel');
  assert.equal((await upload(carousel, [png])).status, 400);
  assert.equal((await upload(carousel, [png, png])).status, 200);
  const files = (await read(carousel, owner)).data[0].files;
  assert.equal(files.length, 2);
  assert.equal((await download(item, files[0].id)).status, 404);
  for (const [offset, format] of [[11, 'audio'], [12, 'video']]) {
    const media = await create(offset, format);
    assert.equal((await upload(media, [png])).status, 400);
  }
});

test('two tabs cannot overwrite a draft, submit twice or issue contradictory reviews', async () => {
  const item = await create(15);
  for (const [revision, action] of [[0, 'draft'], [1, 'draft'], [2, 'submit']]) {
    const writes = await Promise.all(['One', 'Two'].map(headline => save(item, { revision, action, headline })));
    assert.deepEqual(writes.map(r => r.status).sort(), [200, 409]);
    const latest = (await read(item)).data[0];
    assert.equal(latest.headline, writes[0].status === 200 ? 'One' : 'Two');
    assert.equal(latest.version, 1);
  }
  const decisions = await Promise.all([review(item, 3),
    review(item, 3, { decision: 'changes_requested', comment: 'Edit title' })]);
  assert.deepEqual(decisions.map(r => r.status).sort(), [200, 409]);
  assert.equal((await read(item)).data[0].status, decisions.find(r => r.status === 200).data.status);
  const { count } = await database.get(`SELECT count(*)::int AS count FROM notifications
    WHERE action_url = $1 AND type LIKE 'creative_%'`, ['/pages/account.html#bookings/' + item.id]);
  assert.equal(count, 2);
});

test('booking changes pause review, cancelled and started bookings retain read-only history', async () => {
  const item = await create(18);
  await save(item);
  const route = bookings + '/' + item.id;
  const change = await api(route + '/changes', owner.token, { kind: 'cancel', previous_id: null });
  assert.equal((await review(item, 1)).status, 409);
  await api(route + '/decision', buyer.token, { decision: 'approved', change_id: change.data.id });
  assert.equal((await review(item, 1)).status, 409);
  assert.equal((await read(item, owner)).data[0].status, 'submitted');
  const started = await create(20);
  await database.run('UPDATE campaign_platforms SET start_date=$2,end_date=$2 WHERE id=$1', [started.id, day(0)]);
  assert.equal((await save(started)).status, 409);
});

test('a failed notification restores the private draft and its original files before retry', async () => {
  const item = await create(22, 'stories');
  assert.equal((await upload(item, [png], { action: 'draft' })).status, 200);
  const original = (await read(item)).data[0];
  const send = () => upload(item, [png], { revision: 1, headline: 'New caption' });
  await database.run(`ALTER TABLE notifications ADD CONSTRAINT fail_creative_notice
    CHECK (type <> 'creative_submitted') NOT VALID`);
  try {
    assert.equal((await send()).status, 500);
    assert.deepEqual((await read(item)).data, [original]);
    assert.deepEqual((await read(item, owner)).data, []);
    assert.equal((await download(item, original.files[0].id)).status, 200);
    const files = await database.all('SELECT id FROM booking_creative_files WHERE booking_id = $1', [item.id]);
    assert.deepEqual(files, [{ id: original.files[0].id }]);
  } finally {
    await database.run('ALTER TABLE notifications DROP CONSTRAINT fail_creative_notice');
  }
  assert.equal((await send()).status, 200);
  assert.equal((await download(item, original.files[0].id)).status, 404);
  assert.equal((await read(item, owner)).data[0].headline, 'New caption');
});

test('history paginates newest first and a private revision does not affect the publisher page', async () => {
  const item = await create(23);
  for (let i = 0; i < 10; i++) {
    assert.equal((await save(item, { revision: i * 2, headline: 'Variation ' + (i + 1) })).status, 200);
    const result = await review(item, i * 2 + 1, { decision: 'changes_requested', comment: 'Please adjust.' });
    assert.equal(result.status, 200);
  }
  assert.equal((await save(item, { revision: 20, action: 'draft' })).status, 200);
  const first = await read(item);
  assert.equal(first.data.length, 10);
  assert.equal(first.data[0].version, 11);
  assert.equal(first.pagination.totalPages, 2);
  const second = await api(path(item) + '?page=2', buyer.token);
  assert.deepEqual(second.data.map(row => row.headline), ['Variation 1']);
  const publisher = await read(item, owner);
  assert.equal(publisher.pagination.totalPages, 1);
  assert.equal(publisher.data[0].version, 10);
  assert.equal(publisher.data[9].version, 1);
});

test('WAV file at the audio size limit is served unchanged using the detected format', async () => {
  const item = await create(24, 'audio');
  // One silent PCM channel, 8 bits per sample, 8 kHz. No external encoder needed.
  const wav = Buffer.alloc(8 * 1024 * 1024, 128);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  // The upload helper labels every part image/png. The bytes determine its type.
  const result = await upload(item, [wav]);
  assert.equal(result.status, 200, result.message);
  const [file] = (await read(item, owner)).data[0].files;
  const response = await download(item, file.id, owner);
  assert.equal(response.headers.get('content-type'), 'audio/wav');
  assert.ok(wav.equals(Buffer.from(await response.arrayBuffer())));
});

test('only the assigned reviewer sees approved carousel files during the active round', async t => {
  const { login, check } = require('../testing/pilotChecks');
  const admin = await login(api,'DemoAdmin');
  const root = 'campaigns/settlement/';
  const item = await create(26,'carousel');
  const reviewPath = root+'reviews/'+item.id;
  const open = (action='open',case_id=null) => check(api(root+item.id,buyer.token,
    { action,case_id,note:'Check the approved carousel order' }),201);
  const decide = (case_id,token,revision) => check(api(reviewPath,token,
    {case_id,revision,outcome:'failed',amount:0,fault:'publisher',note:'Different creative'}));
  const preview = (token,round,file) => fetch(origin+'/api/'+reviewPath+'/'+round+'/files/'+file,
    {headers:{ Authorization:'Bearer '+token }});
  await check(upload(item,[png,png]));
  const old = (await read(item)).data[0].files[0].id;
  await check(review(item,1,{ decision:'changes_requested',comment:'Adjust order' }));
  await check(upload(item,[png,png],{revision:2}));
  await check(review(item,3));
  const approved = (await read(item,owner)).data[0];
  const manifest = approved.files.map((file,i)=>({...file,position:i+1}));
  const {id} = await open();
  const initial = await check(api(reviewPath,admin));
  assert.equal(initial.evidence.ads[0].files,undefined);
  assert.equal(initial.evidence.ads[1].version,2);
  assert.deepEqual(initial.evidence.ads[1].files,manifest);
  assert.equal((await preview(admin,id,old)).status,404);
  const file = manifest[0].id;
  const bytes = await preview(admin,id,file);
  assert.equal(bytes.status,200);
  assert.match(bytes.headers.get('cache-control'),/no-store/);
  assert.deepEqual(await bytes.arrayBuffer(),await (await download(item,file)).arrayBuffer());
  assert.equal((await preview(owner.token,id,file)).status,403);
  await database.run('UPDATE users SET is_moderator=1 WHERE id=$1',[other.id]);
  t.after(()=>database.run('UPDATE users SET is_moderator=0 WHERE id=$1',[other.id]));
  assert.equal((await preview(other.token,id,file)).status,404);
  await database.run('UPDATE booking_disputes SET due_on=$2 WHERE id=$1',[id,day(-1)]);
  await check(api(root+'attention/'+item.id,admin,{case_id:id,revision:0}));
  assert.equal((await preview(admin,id,file)).status,404);
  assert.equal((await preview(other.token,id,file)).status,200);
  const moved = await check(api(reviewPath,other.token));
  await decide(id,other.token,moved.revision);
  assert.equal((await preview(other.token,id,file)).status,404);
  const appeal = await open('appeal',id);
  assert.equal((await preview(admin,id,file)).status,404);
  assert.equal((await preview(admin,appeal.id,file)).status,200);
  assert.equal((await preview(other.token,appeal.id,file)).status,404);
  // Simulate storage expiry. The manifest stays intact without a second copy of the bytes.
  await database.run('DELETE FROM booking_creative_files WHERE booking_id=$1 AND id=$2',[item.id,file]);
  const latest = await check(api(reviewPath,admin));
  assert.deepEqual(latest.evidence.ads[1].files,manifest);
  assert.equal((await preview(admin,appeal.id,file)).status,404);
  assert.equal((await preview(admin,appeal.id,manifest[1].id)).status,200);
  await decide(appeal.id,admin,latest.revision);
  assert.equal((await preview(admin,appeal.id,manifest[1].id)).status,404);
});

test('a dispute never snapshots or grants access to a private draft', async () => {
  const { login, check } = require('../testing/pilotChecks');
  const item = await create(27,'banner');
  await check(upload(item,[png],{action:'draft'}));
  const file = (await read(item)).data[0].files[0].id;
  const admin = await login(api,'DemoAdmin');
  const root = 'campaigns/settlement/';
  const path = root+'reviews/'+item.id;
  const { id } = await check(api(root+item.id,owner.token,{action:'open',case_id:null,note:'No delivered ad'}),201);
  const data = await check(api(path,admin));
  assert.equal(data.evidence.ads,null);
  assert.equal((await api(path+'/'+id+'/files/'+file,admin)).status,404);
});
