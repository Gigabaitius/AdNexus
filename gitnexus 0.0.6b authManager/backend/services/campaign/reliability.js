const { database } = require('../../config/database');
const { today } = require('./bookingScope');
const { published, since } = require('./reputation');
const { plan } = require('./reportMetrics');

// A historical booking always belongs to the two identities recorded on
// confirmation. The current platform owner may be a different person.
function exclusion(row) {
  if (row.role==='publisher' && !row.same_listing) return 'previous_listing';
  if (row.state==='failed' && !row.has_facts) return 'unassigned';
  if (!row.has_facts) return row.state;
  if (row.final_day<row.since || row.final_day>row.until) return 'outside_period';
  return null;
}

function obligations(row) {
  if (!row.has_facts) return [];
  if (row.role==='advertiser') return [
    {metric:'material',due:row.material_due,actual:row.material_sent,result:row.material_result},
    ...(row.response_events || [])
  ];
  let price = row.fulfilled ? 'full' : 'not_full';
  if (row.fulfilled === null) {
    price = row.fault==='advertiser' ? 'counterparty' :
      ['fulfilled','partial'].includes(row.state) ? 'unconfirmed' : 'not_due';
  }
  return [
    {metric:'proof',due:row.start_date,actual:row.proof_sent,result:row.proof_result},
    {metric:'completed',result:price}
  ];
}

const counted = new Set(['on_time','late','missing','full','not_full']);
function explain(row) {
  const excluded = exclusion(row);
  const target = plan(row.pricing_model,row.metric,row.volume);
  // Only confirmed reports count as observations. A ruling about the
  // amount does not certify the figures in a disputed submission.
  return {
    id:row.booking_id,role:row.role,platform_id:row.platform_id,url:row.platform_url,
    same_listing:row.same_listing,state:row.state,final_day:row.final_day,
    archived_feedback:!row.same_listing && Boolean(row.reviewable),
    appealed:row.round===2,excluded,
    failure:!excluded && Boolean(row.failure),
    events:obligations(row).map(event=>({...event,counted:!excluded && counted.has(event.result)})),
    agreed:row.agreed_price,accepted:row.accepted_amount,currency:row.currency,
    volume:target && {...target,actual:row[target.field]},
    rating:row.score===null ? null : {score:row.score,owner_score:row.owner_score,
      included:row.role==='advertiser' || row.same_listing}
  };
}

async function history(user,{role,id,before}) {
  const limit=5;
  // Limit the identity set before joining the evidence. No message,
  // moderation text or trace of an unreleased review belongs in this response.
  const rows=await database.all(`WITH mine AS MATERIALIZED (
      SELECT i.*, CASE WHEN advertiser=$1 THEN 'advertiser' ELSE 'publisher' END AS role
      FROM placement_identities i
      WHERE $1 IN (advertiser,publisher) AND ($2::int IS NULL OR booking_id=$2)
        AND ($3::int IS NULL OR booking_id<$3)
        AND ($4::text IS NULL OR ($4='advertiser' AND advertiser=$1) OR ($4='publisher' AND publisher=$1))
      ORDER BY booking_id DESC LIMIT $5
    )
    SELECT i.booking_id,i.platform_id,i.role,t.platform_url,
      p.reputation_version=i.platform_version AND p.user_id=i.publisher AS same_listing,
      to_char(${since},'YYYY-MM-DD') AS since,to_char(${today},'YYYY-MM-DD') AS until,
      o.reviewable,s.state,s.round,s.fault,s.agreed_price,s.accepted_amount::numeric(12,2) AS accepted_amount,s.currency,
      to_char(o.final_day,'YYYY-MM-DD') AS final_day,
      to_char(b.start_date,'YYYY-MM-DD') AS start_date,
      to_char(b.start_date-coalesce(t.material_days,1),'YYYY-MM-DD') AS material_due,
      f.booking_id IS NOT NULL AS has_facts, f.fulfilled, f.proof_result, f.material_result,
      to_char(f.proof_sent,'YYYY-MM-DD') AS proof_sent,to_char(f.material_sent,'YYYY-MM-DD') AS material_sent,
      f.response_events, CASE WHEN i.publisher=$1 THEN f.publisher_failure ELSE f.advertiser_failure END AS failure,
      r.pricing_model,r.metric,t.volume,rep.impressions,rep.clicks,rep.conversions,v.score,v.owner_score
    FROM mine i
    JOIN campaign_platforms b ON b.id=i.booking_id
    JOIN placement_requests r ON r.id=b.placement_request_id
    JOIN placement_proposals t ON t.id=b.proposal_id
    JOIN platforms p ON p.id=i.platform_id
    JOIN booking_settlement s ON s.booking_id=i.booking_id
    LEFT JOIN reputation_outcomes o ON o.booking_id=i.booking_id
    LEFT JOIN placement_facts f ON f.booking_id=i.booking_id
    LEFT JOIN booking_reports rep ON rep.booking_id=i.booking_id AND rep.status='confirmed'
    LEFT JOIN feedback_visibility v ON v.booking_id=i.booking_id AND (${published})
      AND v.author_id=CASE WHEN i.publisher=$1 THEN i.advertiser ELSE i.publisher END
    ORDER BY i.booking_id DESC`,[user,id,before,role,limit+1]);
  const more=rows.length>limit;
  if (more) rows.pop();
  return {data:rows.map(explain),since:rows[0]?.since,until:rows[0]?.until,
    next_before:more ? rows.at(-1).booking_id : null};
}

module.exports = { history };
