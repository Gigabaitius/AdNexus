const { database } = require('../../config/database');

// Explicit operator action only. Keep both records through any active case,
// including the appeal window and an unresolved complaint about the page.
const eligible = `c.planning_only AND c.settled_at <= now() - $1::int * interval '1 day'
  AND NOT EXISTS (SELECT FROM booking_settlement s WHERE s.campaign_id=c.id AND s.accepted_amount IS NULL)
  AND NOT EXISTS (SELECT FROM ad_object_reports r WHERE r.campaign_id=c.id AND r.state='pending')
  AND NOT EXISTS (SELECT FROM campaign_platforms b JOIN placement_feedback f ON f.booking_id=b.id
    WHERE b.campaign_id=c.id AND f.moderation IN ('held','reported','appeal'))`;

async function cleanup({ evidenceDays, accessDays, apply = false }) {
  if (![evidenceDays, accessDays].every(n => Number.isInteger(n) && n >= 1 && n <= 36500)
      || accessDays < evidenceDays || typeof apply !== 'boolean') {
    throw new RangeError('Specify evidence and access retention in days (1–36500). Keep the log at least as long as evidence.');
  }
  return database.withTransaction(async () => {
    // Take locks in campaign order and recheck eligibility after waiting.
    const rows = await database.all(`SELECT c.id FROM campaigns c WHERE ${eligible}
      ORDER BY c.id FOR UPDATE`, [evidenceDays]);
    const ids = rows.map(row => row.id);
    async function count(table, action, days, condition) {
      const where = `t.campaign_id=c.id AND c.id=ANY($2::int[]) AND ${eligible} AND ${condition}`;
      const params = [days, ids];
      if (apply) return (await database.run(`${action} campaigns c WHERE ${where}`, params)).changes;
      return (await database.get(`SELECT count(*)::int AS n FROM ${table} t, campaigns c WHERE ${where}`, params)).n;
    }
    const evidence = await count('campaign_ad_objects',
      'UPDATE campaign_ad_objects t SET evidence=NULL, evidence_removed_at=clock_timestamp() FROM',
      evidenceDays, `length(t.evidence)>0 AND t.submitted_at <= now()-$1::int*interval '1 day'`);
    const access = await count('ad_evidence_views', 'DELETE FROM ad_evidence_views t USING',
      accessDays, `t.opened_at <= now()-$1::int*interval '1 day'`);
    const domains = await count('ad_domain_proofs', 'DELETE FROM ad_domain_proofs t USING',
      evidenceDays, 'TRUE');
    return { apply, evidence, access, domains };
  });
}

module.exports = { cleanup };
