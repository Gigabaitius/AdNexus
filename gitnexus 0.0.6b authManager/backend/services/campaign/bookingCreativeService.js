const { database } = require('../../config/database');
const notifications = require('../notification/notificationService');
const { NotFoundError, AuthorizationError, ValidationError } = require('../../utils/errors');
const { tables, visible, creativeOpen, conflict } = require('./bookingScope');
const objects = require('./adObject');
const media = require('./creativeMedia');

async function context(userId, id, action) {
  // Lock the same booking as a move or cancellation. Recheck after multipart parsing.
  const row = await database.get(`SELECT b.id, b.ad_format, ${objects.snapshot} AS ad_object, c.title, p.name, c.user_id AS advertiser,
      r.recipient_id AS publisher, p.access_lost, (${creativeOpen}) AS open
    ${tables} WHERE ${visible} AND b.id = $2
    ${action ? 'FOR UPDATE OF c, p, b' : ''}`, [userId, id]);
  if (!row) throw new NotFoundError('Booking not found');
  row.role = row.advertiser === userId ? 'advertiser' : 'publisher';
  if (action && action !== row.role) throw new AuthorizationError('This action belongs to the other party');
  if (action) await require('./bookingScope').ensureUndisputed(id);
  const change = await database.get(`SELECT 1 FROM booking_changes WHERE booking_id = $1 AND status = 'pending'`, [id]);
  row.locked = row.access_lost ? 'The publisher reported lost access. Ad work is paused until independent verification.'
    : !row.open ? 'Creative editing is closed for this booking.'
    : change ? 'Resolve the pending booking change before editing or reviewing the ad.' : null;
  if (action && row.locked) throw conflict(row.locked);
  return row;
}

async function list(userId, id, page) {
  const row = await context(userId, id);
  const limit = 10;
  const versions = await database.all(`SELECT v.version, v.revision, v.status, v.headline, v.body, v.cta, v.landing_url,
      v.updated_at, v.submitted_at, v.reviewed_at, v.review_comment, count(*) OVER ()::int AS total,
      COALESCE((SELECT json_agg(json_build_object('id', f.id, 'mime', f.mime) ORDER BY m.position)
        FROM booking_creative_media m JOIN booking_creative_files f ON f.id = m.file_id
        WHERE m.booking_id = v.booking_id AND m.version = v.version), '[]') AS files
    ${tables} JOIN booking_creatives v ON v.booking_id = b.id
    WHERE ${visible} AND b.id = $2 AND (v.status <> 'draft' OR c.user_id = $1)
    ORDER BY v.version DESC LIMIT $3 OFFSET $4`, [userId, id, limit, (page - 1) * limit]);
  const total = versions[0]?.total || 0;
  return { data: versions.map(({ total, ...version }) => version), role: row.role, destination: row.ad_object?.destination, format: row.ad_format,
    spec: media.specs[row.ad_format], locked: row.locked,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

async function current(id, expected, review = false) {
  const latest = await database.get(`SELECT version, revision, status, landing_url FROM booking_creatives
    WHERE booking_id = $1 ORDER BY version DESC LIMIT 1`, [id]);
  if (review && latest?.status !== 'submitted') throw conflict('There is no ad awaiting review');
  if ((latest?.revision ?? 0) !== expected) throw conflict('Creative changed. Refresh to see the latest version.');
  return latest;
}

async function notify(row, userId, status, title, version) {
  await notifications.send(userId, 'creative_' + status, title,
    row.title + ' · ' + row.name + ' · Version ' + version, 'bookings/' + row.id);
}

async function save(userId, id, input, uploads, format) {
  const { action, revision, headline, body, cta, landing_url, media: mode } = input;
  if ((mode === 'replace') !== Boolean(uploads.length)) throw new ValidationError('Check the attached files');
  const spec = media.specs[format];
  const files = uploads.length ? await media.prepare(uploads, spec) : [];
  return database.withTransaction(async () => {
    const row = await context(userId, id, 'advertiser');
    if (row.ad_format !== format) throw conflict('Booking format changed');
    if (row.ad_object && landing_url && landing_url !== row.ad_object.destination) {
      throw conflict('Use the exact destination approved for this placement.');
    }
    const previous = await current(id, revision);
    if (previous && !['draft', 'changes_requested'].includes(previous.status)) {
      throw conflict('This version has already been submitted');
    }
    const edit = previous?.status === 'draft';
    const version = edit ? previous.version : (previous?.version ?? 0) + 1;
    const submit = action === 'submit';
    if (submit) await require('./execution').record(id);
    const saved = await database.get(`INSERT INTO booking_creatives
        (booking_id, version, revision, author_id, headline, body, cta, landing_url, status, submitted_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,CASE WHEN $9 = 'submitted' THEN now() END)
      ON CONFLICT (booking_id, version) DO UPDATE SET revision = EXCLUDED.revision,
        headline = EXCLUDED.headline, body = EXCLUDED.body, cta = EXCLUDED.cta,
        landing_url = EXCLUDED.landing_url, status = EXCLUDED.status,
        submitted_at = EXCLUDED.submitted_at, updated_at = now()
      WHERE booking_creatives.status = 'draft'
      RETURNING version, revision, status`,
    [id, version, revision + 1, userId, headline, body, cta, landing_url, submit ? 'submitted' : 'draft']);
    if (!saved) throw conflict('This version cannot be edited');
    await media.attach(id, version, previous, mode, files, spec, submit);
    if (submit) await notify(row, row.publisher, 'submitted', 'Ad ready for review', version);
    return saved;
  });
}

async function review(userId, id, { revision, decision, comment }) {
  return database.withTransaction(async () => {
    const row = await context(userId, id, 'publisher');
    const latest = await current(id, revision, true);
    if (decision === 'approved' && row.ad_object && latest.landing_url !== row.ad_object.destination) {
      throw conflict('Destination differs from the reviewed object. Request changes.');
    }
    const result = await database.get(`UPDATE booking_creatives SET status = $3, revision = revision + 1,
        reviewer_id = $4, review_comment = $5, reviewed_at = now(), updated_at = now()
      WHERE booking_id = $1 AND version = $2 AND status = 'submitted'
      RETURNING version, revision, status`, [id, latest.version, decision, userId, comment]);
    const approved = decision === 'approved';
    await notify(row, row.advertiser, decision, approved ? 'Ad approved' : 'Ad changes requested', latest.version);
    return result;
  });
}

module.exports = { context, list, save, review };
