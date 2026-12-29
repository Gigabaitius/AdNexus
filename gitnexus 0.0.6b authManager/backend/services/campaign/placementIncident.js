// Called only inside the participant/reviewer booking scope (b, c, r).
// The latest discussion has a bounded sequence. Older issues remain in the
// paginated journal. Routine checks never clear an earlier problem.
function incidentFor(publicationId) {
  return `(SELECT json_build_object('count',problems.total, 'event_id',max(e.id),
      'events',json_agg(json_build_object('id',e.id,'kind',e.kind,'note',e.note,
        'observation',e.observation,'replacement_url',e.replacement_url,'at',e.created_at,
        'role',CASE WHEN e.actor_id=c.user_id THEN 'advertiser'
          WHEN e.actor_id=r.recipient_id THEN 'publisher' ELSE 'reviewer' END) ORDER BY e.id))
    FROM (SELECT max(i.id) AS last_issue, count(*) AS total FROM booking_execution_events i
      WHERE i.booking_id=b.id AND i.publication_id=${publicationId} AND i.kind='issue') problems
    JOIN booking_execution_events e ON e.booking_id=b.id AND e.publication_id=${publicationId}
      AND e.id>=problems.last_issue
      AND (e.kind IN ('issue','reply','escalated','assessment','resolved') OR e.observation='live_again')
    GROUP BY problems.total)`;
}

module.exports = incidentFor;
