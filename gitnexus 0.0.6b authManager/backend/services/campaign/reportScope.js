const publication = require('./publicationScope');
const { settlementLocked } = require('./bookingScope');

const join = `JOIN booking_settlement s ON s.booking_id=b.id LEFT JOIN LATERAL (
    SELECT id, version, status, proposed_amount, impressions, clicks, conversions FROM booking_reports WHERE booking_id = b.id ORDER BY version DESC LIMIT 1
  ) report ON true`;

const state = `CASE
    WHEN ${settlementLocked} THEN 'disputed'
    WHEN (${publication.state}) IN ('closed', 'unavailable') THEN 'unavailable'
    WHEN proof.status IS DISTINCT FROM 'confirmed' THEN 'awaiting_publication'
    WHEN s.today <= b.end_date AND report.status IS DISTINCT FROM 'confirmed' THEN 'awaiting_end'
    ELSE coalesce(report.status, 'ready') END`;

module.exports = { join, state };
