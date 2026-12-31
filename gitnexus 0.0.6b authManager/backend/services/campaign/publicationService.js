const { database } = require('../../config/database');
const notifications = require('../notification/notificationService');
const { NotFoundError, ValidationError } = require('../../utils/errors');
const { tables, visible, conflict, lockParticipant, settlementTiming } = require('./bookingScope');
const { joins, state } = require('./publicationScope');

const approvedVersion = "CASE WHEN ad.status = 'approved' THEN ad.version END";
const bookedUrl = 'coalesce((SELECT platform_url FROM placement_proposals WHERE id=b.proposal_id), p.url)';
const scope = `${tables} ${joins} JOIN booking_settlement s ON s.booking_id=b.id WHERE ${visible} AND b.id = $2`;

async function list(userId, bookingId, page) {
  const limit = 10;
  // Read eligibility and the journal in one snapshot, including on an empty page.
  const row = await database.get(`SELECT ${state} AS publication_status, ${settlementTiming}, ${approvedVersion} AS creative_version,
      CASE WHEN c.user_id = $1 THEN 'advertiser' ELSE 'publisher' END AS role,
      ${bookedUrl} AS platform_url, platform_resource(${bookedUrl}) AS resource,
      (SELECT allow_reference FROM placement_proposals WHERE id=b.proposal_id) AS allow_reference, to_char(b.start_date, 'YYYY-MM-DD') AS start_date,
      to_char(b.end_date, 'YYYY-MM-DD') AS end_date,
      (SELECT count(*)::int FROM booking_publications WHERE booking_id = b.id) AS total,
      COALESCE((SELECT json_agg(entry ORDER BY id DESC) FROM (
        SELECT bp.id, bp.creative_version, bp.publication_url, bp.platform_url, bp.evidence_reference,
          bp.note, bp.submitted_at, bp.status, bp.comment, bp.reviewed_at, ruling.published_at, ruling.publication_source
        FROM booking_publications bp
        LEFT JOIN booking_disputes ruling ON ruling.id=s.case_id AND ruling.booking_id=bp.booking_id
          AND ruling.publication_id=bp.id AND s.state IN ('fulfilled','partial','failed')
        WHERE bp.booking_id = b.id ORDER BY bp.id DESC LIMIT $3 OFFSET $4
      ) entry), '[]') AS data
    ${scope}`, [userId, bookingId, limit, (page - 1) * limit]);
  if (!row) throw new NotFoundError('Booking not found');
  const { total, resource, ...result } = row;
  return { ...result, public_channel: publicChannel(resource),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

async function lock(userId, bookingId, role) {
  const row = await lockParticipant(userId, bookingId, role);
  const values = [userId, bookingId];
  // A concurrent submission or review may have committed while we waited.
  const latest = await database.get(`SELECT ${state} AS status, ${approvedVersion} AS creative_version,
      proof.id AS latest_id, s.due_on < s.today AS overdue,
      ${bookedUrl} AS platform_url,
      (SELECT allow_reference FROM placement_proposals WHERE id=b.proposal_id) AS allow_reference ${scope}`, values);
  if (!latest) throw new NotFoundError('Booking not found');
  if (latest.overdue) throw conflict('Deadline passed. Independent review is required.');
  return { ...row, ...latest };
}

async function notify(row, recipient, status, title) {
  await notifications.send(recipient, 'publication_' + status, title,
    'Booking #' + row.id + ' · ' + row.title + ' · ' + row.name + ' · Ad version ' + row.creative_version,
    'bookings/' + row.id);
}

// platform_resource is also the ownership key. Private invites and service
// links do not identify a public channel, so they still need manual review.
function publicChannel(resource) {
  const name = /^t\.me\/([a-z][a-z0-9_]{3,})$/.exec(resource)?.[1];
  return name && !['joinchat','share','proxy','socks','addstickers','login'].includes(name) ? name : null;
}

async function checkChannel(platform, link) {
  const { booked, submitted } = await database.get(
    'SELECT platform_resource($1) AS booked, platform_resource($2) AS submitted', [platform, link]);
  if (!publicChannel(booked)) return;
  const post = new URL(link);
  if (submitted !== booked || post.port ||
      !/^\/(?:s\/)?[a-z0-9_]+\/[1-9]\d*\/?$/i.test(post.pathname)) {
    throw new ValidationError('Use a post from the booked Telegram channel');
  }
}

async function submit(userId, bookingId, { previous_id, creative_version, publication_url, evidence_reference, note }) {
  return database.withTransaction(async () => {
    const row = await lock(userId, bookingId, 'publisher');
    if (!['ready', 'changes_requested'].includes(row.status)) {
      throw conflict('This booking is not accepting a publication link. Refresh bookings to check its status.');
    }
    if (previous_id !== row.latest_id || creative_version !== row.creative_version) {
      throw conflict('The submission or ad changed. Refresh bookings before sending.');
    }
    if (evidence_reference && !row.allow_reference) throw conflict('A public link was agreed for this booking');
    if (publication_url) await checkChannel(row.platform_url, publication_url);
    const result = await database.get(`INSERT INTO booking_publications
        (booking_id, creative_version, submitted_by, publication_url, note, evidence_reference, platform_url, submitted_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,clock_timestamp()) RETURNING id, status`,
    [bookingId, row.creative_version, userId, publication_url, note, evidence_reference, row.platform_url]);
    await notify(row, row.advertiser, result.status, 'Publication ready for review');
    return result;
  });
}

async function review(userId, bookingId, { submission_id, decision, comment }) {
  return database.withTransaction(async () => {
    const row = await lock(userId, bookingId, 'advertiser');
    if (row.status !== 'submitted' || row.latest_id !== submission_id) {
      throw conflict('This submission is no longer awaiting review. Refresh bookings.');
    }
    const result = await database.get(`UPDATE booking_publications
      SET status = $3, reviewed_by = $4, reviewed_at = clock_timestamp(), comment = $5
      WHERE booking_id = $1 AND id = $2 AND status = 'submitted' AND creative_version = $6
      RETURNING id, status`, [bookingId, submission_id, decision, userId, comment, row.creative_version]);
    if (!result) throw conflict('This submission cannot be reviewed');
    await notify(row, row.publisher, decision,
      decision === 'confirmed' ? 'Publication confirmed' : 'Publication corrections requested');
    return result;
  });
}

module.exports = { list, submit, review, checkChannel };
