const publication = require('./publicationScope');

const join = `LEFT JOIN LATERAL (
    SELECT id, version, status FROM booking_reports WHERE booking_id = b.id ORDER BY version DESC LIMIT 1
  ) report ON true`;

const state = `CASE
    WHEN (${publication.state}) IN ('closed', 'unavailable') THEN 'unavailable'
    WHEN proof.status IS DISTINCT FROM 'confirmed' THEN 'awaiting_publication'
    ELSE coalesce(report.status, 'ready') END`;

module.exports = { join, state };
