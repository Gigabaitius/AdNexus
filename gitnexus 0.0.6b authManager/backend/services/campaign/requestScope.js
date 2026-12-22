const offer = require('../../models/platform/publicOffer');
const { today } = require('./bookingScope');

// Pending requests cannot be accepted after the offer disappears or the campaign ends.
const current = `r.closed_at IS NULL AND w.last_day >= ${today} AND c.deleted_at IS NULL AND c.end_date >= ${today}
  AND p.user_id = r.recipient_id`;
// Unpublishing stops acceptance, but the sender still controls a pending request.
const withdrawable = current;
const available = `${current} AND EXISTS (SELECT 1 FROM campaign_ad_objects obj
    WHERE obj.campaign_id = c.id AND obj.version = r.object_version AND obj.status = 'approved')
  AND EXISTS (SELECT 1 FROM users buyer WHERE buyer.id = c.user_id AND buyer.email_verified AND buyer.status = 'active')
  AND ${offer.tradable}`;
const requestTables = `FROM placement_requests r
  JOIN negotiation_windows w ON w.request_id = r.id
  JOIN campaigns c ON c.id = r.campaign_id
  JOIN platforms p ON p.id = r.platform_id
  JOIN platform_moderation pm ON pm.platform_id = p.id`;

module.exports = { available, withdrawable, requestTables };
