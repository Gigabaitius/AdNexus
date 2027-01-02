const { database } = require('../../config/database');
const { AuthorizationError } = require('../../utils/errors');
const { today } = require('./bookingScope');

// Queue reads and decisions use the same eligibility rules. The session may
// have been checked before waiting on a campaign lock.
const role = "actor.status='active' AND (actor.is_moderator=1 OR actor.is_admin=1)";
const independent = 'campaign_outsider(c.id,$1)';
const orderCleared = `NOT EXISTS (SELECT FROM current_order_rechecks check_order
  WHERE check_order.request_id=r.id AND check_order.status<>'approved')`;
const canInvestigate = `c.planning_only AND c.deleted_at IS NULL
  AND ${independent} AND EXISTS (SELECT FROM users actor WHERE actor.id=$1 AND ${role})`;
const eligible = `${canInvestigate} AND c.settled_at IS NULL`;

async function checkReviewer(user, campaign) {
  const allowed = await database.get(`SELECT 1 FROM campaigns c JOIN users actor ON actor.id=$1
    WHERE c.id=$2 AND ${independent} AND ${role} FOR SHARE OF actor`, [user, campaign]);
  if (!allowed) throw new AuthorizationError('An independent moderator must check the object');
}

const hold = (campaign, version) => `(SELECT incident.state FROM ad_object_reports incident
  WHERE incident.campaign_id=${campaign} AND incident.version=${version}
  AND incident.state IN ('pending','changed_offer','redirect'))`;
const requestHold = hold('r.campaign_id','r.object_version');

// The publisher must still be a participant in an open negotiation or
// unsettled booking. One report per publisher, even across several listings.
const canReport = `r.recipient_id=$1 AND p.user_id=$1 AND c.user_id<>$1
  AND c.planning_only AND c.deleted_at IS NULL AND c.settled_at IS NULL
  AND r.closed_at IS NULL AND r.status IN ('accepted','pending')
  AND EXISTS (SELECT FROM campaign_ad_objects original WHERE original.campaign_id=c.id
    AND original.version=r.object_version AND original.status='approved')
  AND ((b.id IS NULL AND EXISTS (SELECT FROM negotiation_windows nw
    LEFT JOIN placement_proposals latest ON latest.id=nw.proposal_id
    WHERE nw.request_id=r.id AND nw.last_day >= ${today}
      AND coalesce(latest.platform_version,r.platform_version)=p.reputation_version))
    OR (b.status='approved' AND EXISTS (SELECT FROM booking_settlement bs
      WHERE bs.booking_id=b.id AND bs.accepted_amount IS NULL)))
  AND ${requestHold} IS NULL AND NOT EXISTS (SELECT FROM ad_object_reports prior
    WHERE prior.campaign_id=r.campaign_id AND prior.version=r.object_version AND prior.reporter_id=$1)`;

module.exports = { eligible, canInvestigate, checkReviewer, orderCleared, hold, requestHold, canReport };
