const offer = require('../../models/platform/publicOffer');
const { today } = require('./bookingScope');

// Pending requests cannot be accepted after the offer disappears or the campaign ends.
const current = `c.deleted_at IS NULL AND c.end_date >= ${today}
  AND p.user_id = r.recipient_id`;
const withdrawable = `${current} AND ${offer.published}`;
const available = `${current} AND r.object_version IS NOT NULL AND ${offer.tradable}`;
const requestTables = `FROM placement_requests r
  JOIN campaigns c ON c.id = r.campaign_id
  JOIN platforms p ON p.id = r.platform_id
  JOIN platform_moderation pm ON pm.platform_id = p.id`;

module.exports = { available, withdrawable, requestTables };
