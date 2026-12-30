const { today, canChange, settlementLocked } = require('./bookingScope');
const offer = require('../../models/platform/publicOffer');

// The list, filters and write checks use the same visible ad and latest decisions.
const joins = `LEFT JOIN LATERAL (
    SELECT status, version FROM booking_creatives WHERE booking_id = b.id AND (c.user_id = $1 OR status <> 'draft')
    ORDER BY version DESC LIMIT 1
  ) ad ON true
  LEFT JOIN LATERAL (
    SELECT * FROM booking_changes WHERE booking_id = b.id ORDER BY id DESC LIMIT 1
  ) ch ON true
  LEFT JOIN LATERAL (
    SELECT id, status FROM booking_publications WHERE booking_id = b.id ORDER BY id DESC LIMIT 1
  ) proof ON true`;

// The first link must arrive during the booking. Timely submissions can still
// be reviewed and corrected afterwards, including for single-day placements.
const state = `CASE
    WHEN b.status IS DISTINCT FROM 'approved' OR c.deleted_at IS NOT NULL OR p.deleted_at IS NOT NULL THEN 'unavailable'
    WHEN ${settlementLocked} THEN 'unavailable'
    WHEN ch.status = 'pending' AND (${canChange}) THEN 'paused'
    WHEN proof.status IN ('confirmed', 'submitted') THEN proof.status
    WHEN proof.id IS NULL AND (b.end_date < ${today}
      OR (b.start_date <= ${today} AND ad.status IS DISTINCT FROM 'approved')) THEN 'closed'
    WHEN p.access_lost OR (${offer.published}) IS NOT TRUE THEN 'unavailable'
    WHEN ad.status IS DISTINCT FROM 'approved' THEN 'awaiting_ad'
    WHEN b.start_date > ${today} THEN 'scheduled'
    WHEN proof.status = 'changes_requested' THEN 'changes_requested'
    ELSE 'ready' END`;

module.exports = { joins, state };
