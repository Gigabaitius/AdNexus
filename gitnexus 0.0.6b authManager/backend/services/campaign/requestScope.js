const { database } = require('../../config/database');
const { NotFoundError } = require('../../utils/errors');
const offer = require('../../models/platform/publicOffer');
const { requestHold, orderCleared } = require('./adReviewScope');
const { today } = require('./bookingScope');

// Even if publication or ownership changes, the advertiser can withdraw an open request.
const withdrawable = `r.closed_at IS NULL AND w.last_day >= ${today} AND c.deleted_at IS NULL AND c.end_date >= ${today}`;

// A pending request cannot follow a replacement listing. An accepted one
// can continue only through a fresh, versioned offer after re-verification.
const sameListing = 'r.platform_version IS NOT DISTINCT FROM p.reputation_version';
const discussable = `p.user_id = r.recipient_id AND (r.status = 'accepted' OR (${sameListing}))`;
const declinable = `${withdrawable} AND ${discussable} AND ${orderCleared} AND ${requestHold} IS NULL AND EXISTS (SELECT 1 FROM campaign_ad_objects obj
    WHERE obj.campaign_id = c.id AND obj.version = r.object_version AND obj.status = 'approved')
  AND EXISTS (SELECT 1 FROM users buyer WHERE buyer.id = c.user_id AND buyer.email_verified AND buyer.status = 'active')
  AND ${offer.tradable}`;
const available = `c.status='active' AND c.settled_at IS NULL AND ${declinable}`;
const requestTables = `FROM placement_requests r
  JOIN negotiation_windows w ON w.request_id = r.id
  JOIN campaigns c ON c.id = r.campaign_id
  JOIN platforms p ON p.id = r.platform_id
  JOIN platform_moderation pm ON pm.platform_id = p.id`;

// Lock the campaign in its own statement before locking a request or its
// platform. Reports reference the request, so taking those locks in reverse
// order can deadlock. Subsequent reads see any report committed while waiting.
async function lockCampaign(requestId, user) {
  const row = await database.get(`SELECT c.id,c.title,c.user_id FROM campaigns c
    JOIN placement_requests r ON r.campaign_id=c.id
    WHERE r.id=$1 AND c.planning_only AND $2 IN (r.recipient_id,c.user_id)
    FOR UPDATE OF c`,[requestId,user]);
  if (!row) throw new NotFoundError('Request not found');
  return row;
}

module.exports = { lockCampaign, sameListing, discussable, available, declinable, withdrawable, requestTables };
