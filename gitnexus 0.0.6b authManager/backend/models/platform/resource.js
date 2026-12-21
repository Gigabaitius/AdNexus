const { database } = require('../../config/database');
const { ValidationError, AppError } = require('../../utils/errors');

const openBooking = `b.status NOT IN ('cancelled', 'rejected', 'completed') AND
  ((b.placement_request_id IS NULL AND b.end_date >= (now() AT TIME ZONE 'UTC')::date) OR
   (b.placement_request_id IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM booking_settlement s WHERE s.booking_id = b.id AND s.accepted_amount IS NOT NULL)))`;

const competing = `other.deleted_at IS NULL AND other.id <> p.id
  AND platform_resource(other.url) = platform_resource(p.url)`;

// Serialize creation and final verification, including different aliases for the same channel.
async function lock(url) {
  await database.get('SELECT pg_advisory_xact_lock(hashtextextended(platform_resource($1), 0))', [url]);
}

async function checkAddress(address, owner, id = null, claim = false) {
  let parsed;
  try { parsed = new URL(address); } catch { throw new ValidationError('Invalid platform URL'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new ValidationError('Use a public HTTP or HTTPS address without credentials');
  }
  await lock(parsed.href);
  const match = await database.get(`SELECT bool_or(user_id = $2) AS mine FROM platforms
    WHERE deleted_at IS NULL AND id IS DISTINCT FROM $3 AND platform_resource(url) = platform_resource($1)`,
  [parsed.href, owner, id]);
  if (match.mine) throw new ValidationError('You already listed this resource');
  if (match.mine === false && !claim) throw new ValidationError('Resource already listed. Request independent ownership review.');
  return parsed.href;
}

async function checkApproval(row, moderator) {
  await lock(row.url);
  const conflict = await database.get(`SELECT other.id FROM platforms p JOIN platforms other ON ${competing}
    LEFT JOIN current_platform_verification cv ON cv.platform_id = other.id
    WHERE p.id = $1 AND (cv.ownership_verified OR EXISTS
      (SELECT 1 FROM campaign_platforms b WHERE b.platform_id = other.id AND ${openBooking})
      OR ($2::int IS NULL AND other.id < p.id)) LIMIT 1`, [row.id, moderator]);
  if (conflict) throw new AppError('Another listing has verified ownership or open orders. Resolve conflicting claims with an independent moderator.', 409);
}

module.exports = { checkAddress, checkApproval, competing, openBooking };
