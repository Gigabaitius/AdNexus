const { randomBytes, randomUUID } = require('node:crypto');
const { Resolver } = require('node:dns/promises');
const { database } = require('../../config/database');
const { requireVerified } = require('../user/accountAccess');
const { AppError, NotFoundError, BusinessError } = require('../../utils/errors');
const { conflict } = require('./bookingScope');

const prefix = '_adnexus-ad.';

// Destination validation has already restricted the URL to a public domain.
// A hosted channel cannot prove control through its provider's shared host.
function target(item) {
  const host = new URL(item.destination).hostname;
  const manual = item.kind === 'channel' || /(^|\.)(t\.me|telegram\.me|telegram\.dog)$/.test(host)
    || prefix.length + host.length > 253;
  return { host, manual };
}

// Fetch current proofs for a queue page in one query. Compare parsed URLs,
// never expose the list of unrelated sites, challenges or other accounts.
async function forReview(items) {
  if (!items.length) return [];
  const proofs = await database.all(`SELECT owner_id,campaign_id,version,host,
      'advertiser_dns' AS source, NULL AS url, verified_at, valid_until
    FROM ad_domain_proofs WHERE owner_id=ANY($1::int[]) AND campaign_id=ANY($2::int[])
      AND valid_until > clock_timestamp()
    UNION ALL
    SELECT p.user_id,NULL,NULL,NULL,'platform_dns',p.url,
      v.last_verification_at AT TIME ZONE 'UTC', v.expires_at AT TIME ZONE 'UTC'
    FROM platforms p JOIN platform_verification v ON v.platform_id=p.id
    JOIN current_platform_verification cv ON cv.platform_id=p.id
    WHERE p.user_id=ANY($1::int[]) AND p.deleted_at IS NULL AND NOT p.access_lost AND p.type='website'
      AND cv.ownership_verified AND cv.ownership_method='dns_record'
      AND v.expires_at > (clock_timestamp() AT TIME ZONE 'UTC')
    ORDER BY valid_until DESC`, [items.map(i => i.owner_id), items.map(i => i.campaign_id)]);
  return items.map(item => {
    const { host, manual } = target(item);
    const match = !manual && proofs.find(proof => {
      if (proof.owner_id !== item.owner_id) return false;
      if (proof.source === 'advertiser_dns') {
        return proof.campaign_id === item.campaign_id && proof.version === item.version && proof.host === host;
      }
      try { return new URL(proof.url).hostname.replace(/\.$/, '') === host; }
      catch { return false; }
    });
    return { host, verified: !!match, source: match?.source ?? null,
      verified_at: match?.verified_at ?? null, valid_until: match?.valid_until ?? null };
  });
}

async function current(owner, item) {
  const [proof] = await forReview([{ ...item, owner_id: owner }]);
  return proof;
}

// Lock the campaign first, as in submission and review. Use a fresh statement
// after any wait so a replacement at exactly the same URL is still detected.
async function read(owner, id, version) {
  const draft = await database.get(`SELECT id FROM campaigns WHERE id=$1 AND user_id=$2
    AND planning_only AND deleted_at IS NULL AND settled_at IS NULL AND status IN ('draft','active','paused') AND end_date>=(now() AT TIME ZONE 'UTC')::date FOR UPDATE`, [id, owner]);
  if (!draft) throw new NotFoundError('Campaign not found');
  await requireVerified(owner);
  const item = await database.get(`SELECT campaign_id, version, kind, destination FROM campaign_ad_objects
    WHERE campaign_id=$1 ORDER BY version DESC LIMIT 1`, [id]);
  if (item?.version !== version) throw conflict('Object changed. Refresh the campaign.');
  const { host, manual } = target(item);
  const proof = await current(owner, item);
  const pending = manual ? null : await database.get(`SELECT challenge_id, code, challenge_until, result, retry_at,
      retry_at > clock_timestamp() AS cooling
    FROM ad_domain_proofs WHERE campaign_id=$1 AND version=$2 AND owner_id=$3 AND host=$4
      AND challenge_until > clock_timestamp()`, [id, version, owner, host]);
  const renewal = proof.verified && proof.valid_until.getTime() <= Date.now() + 30 * 86400000;
  return { ...proof, can_start: !manual && (!proof.verified || renewal),
    pending: pending ? { ...pending, record: prefix + host } : null };
}

function status(owner, id, version) {
  return database.withTransaction(() => read(owner, id, version));
}

function issue(owner, id, version) {
  return database.withTransaction(async () => {
    const state = await read(owner, id, version);
    if (state.pending) return state;
    if (!state.can_start) throw conflict('No DNS challenge available. Use independent review or check the current proof.');
    await database.run(`INSERT INTO ad_domain_proofs AS d
      (campaign_id,version,owner_id,host,challenge_id,code,challenge_until)
      VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '72 hours')
      ON CONFLICT (campaign_id,version) DO UPDATE SET owner_id=excluded.owner_id, host=excluded.host,
        challenge_id=excluded.challenge_id, code=excluded.code, challenge_until=excluded.challenge_until,
        retry_at=NULL, result=NULL,
        verified_at=CASE WHEN (d.owner_id,d.host)=(excluded.owner_id,excluded.host) THEN d.verified_at END,
        valid_until=CASE WHEN (d.owner_id,d.host)=(excluded.owner_id,excluded.host) THEN d.valid_until END`,
    [id, version, owner, state.host, randomUUID(), 'adnexus-ad-' + randomBytes(16).toString('hex')]);
    return read(owner, id, version);
  });
}

async function check(owner, id, { version, challenge_id }) {
  const key = [id, version, owner, challenge_id];
  const pending = await database.withTransaction(async () => {
    const state = await read(owner, id, version);
    if (state.pending?.challenge_id !== challenge_id) throw conflict('DNS code expired or changed.');
    if (state.pending.cooling) throw new AppError('Wait until the next DNS check.', 429);
    await database.run(`UPDATE ad_domain_proofs SET retry_at=clock_timestamp()+interval '30 seconds', result='checking'
      WHERE campaign_id=$1 AND version=$2 AND owner_id=$3 AND challenge_id=$4`, key);
    return state.pending;
  });

  // No transaction spans DNS I/O. Only TXT at the exact derived name is read.
  let result;
  try {
    const records = await new Resolver({timeout:3000, tries:1}).resolveTxt(pending.record + '.');
    result = records.some(parts => parts.join('') === pending.code) ? null : 'missing';
  } catch (error) {
    result = ['ENOTFOUND','ENODATA'].includes(error.code) ? 'missing' : 'unavailable';
  }
  const state = await database.withTransaction(async () => {
    const now = await read(owner, id, version);
    if (now.pending?.challenge_id !== challenge_id) throw conflict('DNS code expired or changed.');
    const saved = await database.run(`UPDATE ad_domain_proofs SET
        result=$5, retry_at=CASE WHEN $5::text IS NOT NULL THEN clock_timestamp()+interval '30 seconds' END,
        verified_at=CASE WHEN $5 IS NULL THEN clock_timestamp() ELSE verified_at END,
        valid_until=CASE WHEN $5 IS NULL THEN clock_timestamp()+interval '365 days' ELSE valid_until END,
        challenge_id=CASE WHEN $5 IS NOT NULL THEN challenge_id END,
        code=CASE WHEN $5 IS NOT NULL THEN code END,
        challenge_until=CASE WHEN $5 IS NOT NULL THEN challenge_until END
      WHERE campaign_id=$1 AND version=$2 AND owner_id=$3 AND challenge_id=$4
        AND challenge_until > clock_timestamp()`, [...key, result]);
    if (!saved.changes) throw conflict('DNS code expired or changed.');
    return read(owner, id, version);
  });
  if (result === 'unavailable') throw new AppError('DNS unavailable. Retry later or use independent review.', 503);
  if (result === 'missing') throw new BusinessError('Matching TXT record not found. Allow time for DNS changes.');
  return state;
}

module.exports = { current, forReview, status, issue, check };
