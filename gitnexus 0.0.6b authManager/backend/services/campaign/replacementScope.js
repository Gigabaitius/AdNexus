// The same eligibility rule is used for the advertiser's history, preview
// and decision. A ruling still open to appeal is not final in booking_settlement.
const outcomes = `SELECT r.id AS source_id,r.campaign_id,r.ad_format AS format,
    coalesce(t.platform_url,r.requested_url) AS original_url,
    b.id AS booking_id,to_char(b.start_date,'YYYY-MM-DD') AS original_start,
    to_char(b.end_date,'YYYY-MM-DD') AS original_end,
    CASE WHEN b.id IS NULL THEN 'declined' ELSE s.state END AS outcome
  FROM placement_requests r
  LEFT JOIN campaign_platforms b ON b.placement_request_id=r.id AND b.campaign_id=r.campaign_id
  LEFT JOIN placement_proposals t ON t.id=b.proposal_id
  LEFT JOIN booking_settlement s ON s.booking_id=b.id
  WHERE (r.status='declined' AND b.id IS NULL)
    OR (s.state='cancelled' AND EXISTS (SELECT FROM booking_changes ch
      WHERE ch.booking_id=b.id AND ch.kind='cancel' AND ch.status='approved'))
    OR (s.state='failed' AND s.accepted_amount=0)`;

const history = `(SELECT coalesce(json_agg(json_build_object(
    'source_id',o.source_id,'outcome',o.outcome,'format',o.format,'original_url',o.original_url,
    'booking_id',o.booking_id,'original_start',o.original_start,'original_end',o.original_end,
    'decision',CASE WHEN link.replacement_id IS NOT NULL THEN 'send'
                    WHEN link.source_id IS NOT NULL THEN 'finish' END,
    'replacement_id',link.replacement_id,'replacement_url',next.requested_url,'decided_at',link.decided_at
  ) ORDER BY o.source_id DESC),'[]')
  FROM (${outcomes}) o
  LEFT JOIN campaign_replacements link ON link.source_id=o.source_id AND link.advertiser_id=campaigns.user_id
  LEFT JOIN placement_requests next ON next.id=link.replacement_id
  WHERE o.campaign_id=campaigns.id)`;

// The caller binds the campaign ID and joins the candidate platform as p.
// Preserve the one-request rule even after deletion and relisting.
function alreadyRequested(campaign) {
  return `EXISTS (SELECT FROM placement_requests previous
    WHERE previous.campaign_id=${campaign} AND (previous.platform_id=p.id
      OR platform_resource(previous.requested_url)=platform_resource(p.url)
      OR EXISTS (SELECT FROM placement_proposals former WHERE former.request_id=previous.id
        AND platform_resource(former.platform_url)=platform_resource(p.url))))`;
}

module.exports = { outcomes, history, alreadyRequested };
