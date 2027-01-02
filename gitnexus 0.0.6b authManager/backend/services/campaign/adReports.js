const { database } = require('../../config/database');
const { NotFoundError } = require('../../utils/errors');
const { requireVerified } = require('../user/accountAccess');
const notifications = require('../notification/notificationService');
const { lockCampaign } = require('./requestScope');
const { conflict } = require('./bookingScope');
const { canInvestigate, checkReviewer, canReport } = require('./adReviewScope');

async function report(user, requestId, { version, reason }) {
  return database.withTransaction(async () => {
    const campaign = await lockCampaign(requestId, user);
    const platform = await database.get(`SELECT p.id FROM placement_requests r JOIN platforms p ON p.id=r.platform_id
      WHERE r.id=$2 AND r.recipient_id=$1 AND p.user_id=$1 FOR SHARE OF p`,[user, requestId]);
    if (!platform) throw new NotFoundError('Request not found');
    await requireVerified(user);
    // Re-read after the lock, including any report or settlement just committed.
    const row = await database.get(`INSERT INTO ad_object_reports(campaign_id,version,request_id,reporter_id,reason)
      SELECT r.campaign_id,r.object_version,r.id,$1,$4 FROM placement_requests r
      JOIN campaigns c ON c.id=r.campaign_id JOIN platforms p ON p.id=r.platform_id
      JOIN campaign_ad_objects o ON o.campaign_id=c.id AND o.version=r.object_version
      LEFT JOIN campaign_platforms b ON b.placement_request_id=r.id
      WHERE r.id=$2 AND o.version=$3 AND o.status='approved' AND ${canReport}
      ON CONFLICT DO NOTHING RETURNING state`, [user, requestId, version, reason]);
    if (!row) throw conflict('This version cannot be reported again from this request. Refresh to check its status.');
    await require('./settlement').pageChanged(campaign.id,version,row.state);
    await notifications.send(campaign.user_id, 'ad_page_report', 'Advertising page under review',
      campaign.title + ' · Version ' + version + ' · New placements paused.', 'requests-sent/' + requestId);
    return row;
  });
}

async function queue(user, page) {
  const limit = 10;
  const source = `FROM ad_object_reports d JOIN campaigns c ON c.id=d.campaign_id
    JOIN campaign_ad_objects o ON o.campaign_id=c.id AND o.version=d.version
    WHERE d.state='pending' AND ${canInvestigate}`;
  const { total } = await database.get(`SELECT count(*)::int AS total ${source}`,[user]);
  const data = await database.all(`SELECT d.id,d.reason,d.created_at,c.title,o.version,o.kind,
    o.name,o.offer,o.destination,o.principal,o.represented_by,o.reviewed_at
    ${source} ORDER BY d.id LIMIT $2 OFFSET $3`,[user,limit,(page-1)*limit]);
  return { data, pagination: { total, page, limit, totalPages: Math.ceil(total/limit) } };
}

async function resolve(user, id, { decision }) {
  return database.withTransaction(async () => {
    const campaign = await database.get(`SELECT c.id,c.title,c.user_id,c.settled_at
      FROM campaigns c JOIN ad_object_reports d ON d.campaign_id=c.id
      WHERE d.id=$1 AND c.planning_only AND c.deleted_at IS NULL FOR UPDATE OF c`,[id]);
    if (!campaign) throw new NotFoundError('Report not found');
    await checkReviewer(user, campaign.id);
    const row = await database.get(`UPDATE ad_object_reports SET state=$3,reviewer_id=$2,decided_at=clock_timestamp()
      WHERE id=$1 AND state='pending' RETURNING request_id,reporter_id,version,state`,[id,user,decision]);
    if (!row) throw conflict('Report already reviewed. Refresh the queue.');
    // A final campaign keeps its page investigation, without reopening settled money.
    if (!campaign.settled_at) await require('./settlement').pageChanged(campaign.id,row.version,row.state);
    const title = decision === 'cleared' ? 'Advertising page cleared' : 'Advertising page change confirmed';
    const message = campaign.title + ' · Version ' + row.version;
    await notifications.send(campaign.user_id,'ad_page_review',title,message,'requests-sent/'+row.request_id);
    await notifications.send(row.reporter_id,'ad_page_review',title,message,'requests/'+row.request_id);
    return { state: row.state };
  });
}

module.exports = { report, queue, resolve };
