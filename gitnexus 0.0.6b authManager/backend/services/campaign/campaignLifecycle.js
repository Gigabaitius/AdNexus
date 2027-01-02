const { database } = require('../../config/database');
const { NotFoundError } = require('../../utils/errors');
const { conflict, today } = require('./bookingScope');

// Dates are inclusive in UTC. The same cutoff applies between worker runs.
const phase = `CASE WHEN status IN ('active','paused') AND end_date<${today}
  THEN 'closing' ELSE status END`;
const recruiting = `status IN ('draft','active') AND settled_at IS NULL AND end_date>=${today}`;
const blockers = `coalesce((SELECT json_agg(json_build_object(
    'request_id',a.request_id,'booking_id',a.booking_id,'name',p.name,
    'reason',a.reason,'due_on',a.due_on)
    ORDER BY a.due_on,a.request_id)
  FROM campaign_commitments a LEFT JOIN platforms p ON p.id=a.platform_id
  WHERE a.campaign_id=campaigns.id),'[]')`;

async function transition(user,id,{action,draft_version}) {
  return database.withTransaction(async () => {
    // All placement writes take this lock first. Read commitments in a second
    // statement so a concurrent send or booking cannot slip past the guard.
    const row = await database.get(`SELECT status, draft_version, archived_at
      FROM campaigns WHERE id=$1 AND user_id=$2 AND planning_only AND deleted_at IS NULL
      FOR UPDATE`,[id,user]);
    if (!row) throw new NotFoundError('Campaign not found');
    if (draft_version !== undefined && draft_version !== row.draft_version) {
      throw conflict('Campaign changed. Refresh before continuing.');
    }
    const changes = {
      pause: { from:['active'], to:'paused' },
      resume: { from:['paused'], to:'active' },
      finish: { from:['active','paused'], to:'closing' },
      close: { from:['active','paused','closing'], to:'completed' },
      cancel: { from:['draft'], to:'cancelled' },
      archive: { from:['completed','cancelled'], to:row.status },
      restore: { from:['completed','cancelled'], to:row.status }
    };
    const next = changes[action];
    if (!next?.from.includes(row.status) || Boolean(row.archived_at) !== (action==='restore')) {
      throw conflict('Campaign state changed. Refresh before continuing.');
    }
    const terminal = action==='close' || action==='cancel';
    if (terminal) {
      const open = await database.get(`SELECT EXISTS (SELECT FROM placement_requests WHERE campaign_id=$1) AS sent,
        EXISTS (SELECT FROM campaign_commitments WHERE campaign_id=$1) AS outstanding`,[id]);
      if (open.outstanding || open.sent !== (action==='close')) {
        throw conflict('Resolve requests, negotiations, bookings and appeals before closing.');
      }
    }
    const result = await database.get(`UPDATE campaigns SET status=$2, draft_version=draft_version+1,
        settled_at=CASE WHEN $3 THEN clock_timestamp() ELSE settled_at END,
        archived_at=CASE WHEN $4 THEN clock_timestamp() END
      WHERE id=$1 AND ($5 OR end_date>=(clock_timestamp() AT TIME ZONE 'UTC')::date)
      RETURNING id,status,draft_version,settled_at,archived_at`,
    [id,next.to,terminal,action==='archive',terminal || ['archive','restore','finish'].includes(action)]);
    if (!result) throw conflict('Campaign dates have passed. Finish outstanding placements.');
    if (terminal) await database.run('DELETE FROM campaign_selections WHERE campaign_id=$1',[id]);
    return result;
  });
}

// Never auto-close. Even after the last date, reservations, appeals and
// reporting can remain outstanding. The advertiser confirms the final close.
function expire() {
  return database.run(`UPDATE campaigns SET status='closing',draft_version=draft_version+1
    WHERE planning_only AND deleted_at IS NULL AND status IN ('active','paused') AND end_date<${today}`);
}

module.exports = { phase, recruiting, blockers, transition, expire };
