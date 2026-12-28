const { database } = require('../../config/database');
const { requireVerified } = require('../user/accountAccess');
const { NotFoundError, AuthorizationError } = require('../../utils/errors');
const { conflict } = require('./bookingScope');
const notifications = require('../notification/notificationService');

// Explicit allowlist for both participants. Evidence and moderator comments stay private.
const snapshot = `(SELECT json_build_object('version', a.version, 'kind', a.kind, 'name', a.name,
  'offer', a.offer, 'destination', a.destination, 'represented_by', a.represented_by,
  'principal', a.principal, 'reviewed_at', a.reviewed_at)
  FROM campaign_ad_objects a WHERE a.campaign_id = r.campaign_id
  AND a.version = r.object_version AND a.status = 'approved')`;

const latest = `(SELECT to_jsonb(o) - 'evidence' - 'reviewed_by' - 'review_round' FROM campaign_ad_objects o
  WHERE o.campaign_id = campaigns.id ORDER BY o.version DESC LIMIT 1)`;

async function submit(user, id, input) {
  return database.withTransaction(async () => {
    const draft = await database.get(`SELECT id, settled_at FROM campaigns WHERE id = $1 AND user_id = $2
      AND planning_only AND deleted_at IS NULL AND status = 'draft' FOR UPDATE`, [id, user]);
    if (!draft) throw new NotFoundError('Campaign not found');
    if (draft.settled_at) throw conflict('Campaign is closed');
    await requireVerified(user);
    const previous = await database.get(`SELECT version, status FROM campaign_ad_objects
      WHERE campaign_id = $1 ORDER BY version DESC LIMIT 1`, [id]);
    if (previous?.status === 'pending' || (previous?.version ?? 0) !== input.previous_version) {
      throw conflict('Object changed or already pending. Refresh the campaign.');
    }
    const { kind, name, offer, destination, represented_by, principal, evidence } = input;
    return database.get(`INSERT INTO campaign_ad_objects
      (campaign_id, version, kind, name, offer, destination, represented_by, principal, evidence)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      RETURNING campaign_id, version, kind, name, offer, destination, represented_by, principal, status, submitted_at`,
    [id, input.previous_version + 1, kind, name, offer, destination, represented_by, principal, evidence]);
  });
}

// Call under the same campaign lock as submit(), before any request is written.
async function approved(id, version) {
  const row = await database.get(`SELECT version, status FROM campaign_ad_objects
    WHERE campaign_id = $1 ORDER BY version DESC LIMIT 1`, [id]);
  if (row?.status !== 'approved' || row.version !== version) {
    throw conflict('Select the latest approved advertising object before sending.');
  }
}

// The publisher of a previous request for this campaign must not review
// the advertiser's next version or see its private evidence.
const independent = `NOT EXISTS (SELECT FROM placement_requests r
  WHERE r.campaign_id = c.id AND r.recipient_id = $1)`;

const due = `(o.status = 'pending' OR (o.status = 'unavailable' AND o.retry_at <= now()))
  AND NOT EXISTS (SELECT 1 FROM campaign_ad_objects newer
    WHERE newer.campaign_id = o.campaign_id AND newer.version > o.version)`;

async function queue(user, page) {
  const limit = 10;
  const source = `FROM campaign_ad_objects o JOIN campaigns c ON c.id = o.campaign_id
    JOIN users u ON u.id = c.user_id WHERE c.user_id <> $1 AND ${independent} AND c.deleted_at IS NULL AND c.settled_at IS NULL AND ${due}`;
  const { total } = await database.get(`SELECT count(*)::int AS total ${source}`, [user]);
  const data = await database.all(`SELECT o.*, c.title, u.username,
    ARRAY(SELECT p.url FROM platforms p JOIN current_platform_verification cv ON cv.platform_id = p.id
      WHERE p.user_id = c.user_id AND p.deleted_at IS NULL AND NOT p.access_lost AND p.type = 'website'
        AND cv.ownership_verified AND cv.ownership_method = 'dns_record') AS verified_sites
    ${source} ORDER BY coalesce(o.retry_at, o.submitted_at), o.campaign_id LIMIT $2 OFFSET $3`,
  [user, limit, (page - 1) * limit]);
  for (const item of data) {
    item.domain_verified = item.verified_sites.some(address => {
      try { return new URL(address).hostname === new URL(item.destination).hostname; }
      catch { return false; }
    });
    delete item.verified_sites;
  }
  return { data, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } };
}

async function decide(user, id, { version, review_round, decision, comment }) {
  return database.withTransaction(async () => {
    const draft = await database.get(`SELECT user_id, title, settled_at FROM campaigns WHERE id = $1
      AND planning_only AND deleted_at IS NULL FOR UPDATE`, [id]);
    if (!draft) throw new NotFoundError('Campaign not found');
    if (draft.settled_at) throw conflict('Campaign is closed');
    // Recheck after locking the campaign, also used by request submission.
    const allowed = await database.get(`SELECT 1 FROM campaigns c WHERE c.id = $2 AND ${independent}`, [user, id]);
    if (draft.user_id === user || !allowed) throw new AuthorizationError('An independent moderator must check the object');
    const result = await database.get(`UPDATE campaign_ad_objects o SET status = $3, reviewed_by = $4,
      reviewed_at = now(), comment = $5, review_round = review_round + 1,
      retry_at = CASE WHEN $3 = 'unavailable' THEN now() + interval '1 hour' END
      WHERE campaign_id = $1 AND version = $2 AND review_round = $6 AND ${due}
      RETURNING version, status, reviewed_at, retry_at`, [id, version, decision, user, comment, review_round]);
    if (!result) throw conflict('Review changed. Refresh the queue before deciding.');
    await notifications.send(draft.user_id, 'ad_object_review', 'Advertising object ' + decision.replaceAll('_', ' '),
      'Version ' + version + ' · ' + draft.title, 'campaigns');
    return result;
  });
}

module.exports = { snapshot, latest, submit, approved, queue, decide };
