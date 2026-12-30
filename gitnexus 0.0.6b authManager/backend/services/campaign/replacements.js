const { isDeepStrictEqual } = require('node:util');
const { database } = require('../../config/database');
const { NotFoundError } = require('../../utils/errors');
const { requireVerified } = require('../user/accountAccess');
const { conflict, today } = require('./bookingScope');
const { outcomes, alreadyRequested } = require('./replacementScope');
const { latest } = require('./adObject');
const placements = require('./placementService');
const calendar = require('../platform/calendarService');
const offer = require('../../models/platform/publicOffer');

async function context(user, id, source, lock) {
  // A separate statement after the campaign lock is essential: a concurrent
  // request, settlement, close or decision may have just committed.
  if (lock) {
    const row = await database.get(`SELECT id FROM campaigns WHERE id=$1 AND user_id=$2
      AND planning_only AND deleted_at IS NULL FOR UPDATE`,[id,user]);
    if (!row) throw new NotFoundError('Campaign not found');
  }
  const draft = await database.get(`SELECT id, draft_version,currency,settled_at,
      to_char(greatest(start_date,${today}+1),'YYYY-MM-DD') AS first,
      to_char(end_date,'YYYY-MM-DD') AS last,budget_remaining,reserved_total,
      coalesce((SELECT revision FROM campaign_selections WHERE campaign_id=campaigns.id
        AND owner_id=$2),0) AS selection_revision, ${latest} AS ad_object
    FROM campaigns JOIN campaign_budget_summary totals ON totals.campaign_id=campaigns.id
    WHERE id=$1 AND user_id=$2 AND planning_only AND deleted_at IS NULL AND status='draft'`,[id,user]);
  if (!draft) throw new NotFoundError('Campaign not found');
  if (draft.settled_at) throw conflict('Campaign closed.');
  const row = await database.get(`SELECT o.format FROM (${outcomes}) o
    WHERE o.campaign_id=$1 AND o.source_id=$2
      AND NOT EXISTS (SELECT FROM campaign_replacements link WHERE link.source_id=o.source_id)`,[id,source]);
  if (!row) throw conflict('This request has no open replacement decision. Refresh the campaign.');
  return {...draft,format:row.format,source_id:source};
}

function obstacle(draft) {
  if (draft.first>draft.last) return 'dates';
  if (!(Number(draft.budget_remaining)>0)) return 'budget';
  if (draft.ad_object?.status!=='approved' || draft.ad_object.page_review) return 'object';
  return null;
}

const cents = amount => Math.round(Number(amount)*100);

// A planning estimate at the advertised tariff for the first available
// period. Never promise inventory or use an unresolved reserve for this.
function estimate(pricing, dates, remaining) {
  const available = cents(remaining);
  const fixed = pricing.period ? cents(pricing.rate)*(dates.required_days/offer.periodDays[pricing.period]) : 0;
  let volume = null;
  if (pricing.model!=='flat_rate') {
    const scale = (pricing.metric || pricing.model)==='cpm' ? 1000 : 1;
    const rate = cents(pricing.metricRate ?? pricing.rate);
    volume = Math.min(2147483647,Math.max(0,Math.floor((available-fixed)*scale/rate)));
  }
  const blocked = !dates.slot ? 'dates' : cents(pricing.minimum_budget)>available ? 'minimum'
    : fixed>available || volume===0 ? 'rate' : null;
  return {fixed:fixed/100,volume,blocked};
}

async function options(user, draft, before, target) {
  const limit = 10;
  // A replacement may not revisit a former resource via another listing.
  const rows = await database.all(`SELECT p.id,p.name,p.url,p.reputation_version AS platform_version,
      json_build_object('model',pp.pricing_model,'rate',${offer.rate},'currency',pp.currency,
      'period',${offer.period},'metric',${offer.metric},'metricRate',${offer.metricRate},
      'minimum_budget',coalesce(pp.minimum_budget,0)) AS pricing
    ${offer.joins} JOIN platform_availability av ON av.platform_id=p.id
    WHERE ${offer.tradable} AND p.user_id<>$1 AND pp.currency=$2
      AND $3=ANY(${offer.formatList}) AND (${offer.rate})>0
      AND NOT ${alreadyRequested('$4')}
      AND ($5::int IS NULL OR p.id<$5) AND ($6::int IS NULL OR p.id=$6)
    ORDER BY p.id DESC LIMIT $7 ${target ? 'FOR SHARE OF p,pm,pp,af,av' : ''}`,
  [user,draft.currency,draft.format,draft.id,before ?? null,target ?? null,limit+1]);
  const more = rows.length>limit;
  if (more) rows.pop();
  if (target && rows.length) await offer.lockEligible([target]);
  const dates = await calendar.suggestions(rows.map(row=>({platform_id:row.id,
    platform_version:row.platform_version,requested_version:row.platform_version,
    start_date:draft.first,end_date:draft.last})));
  const choices = rows.map((row,index)=>{
    const option = dates[index];
    if (!option.slot && option.reason==='unavailable') return null;
    return {...row,source_id:draft.source_id,format:draft.format,dates:option,
      ...estimate(row.pricing,option,draft.budget_remaining),
      budget_remaining:draft.budget_remaining,object_version:draft.ad_object.version,
      object_name:draft.ad_object.name,object_destination:draft.ad_object.destination,
      selection_revision:draft.selection_revision,draft_version:draft.draft_version};
  }).filter(Boolean);
  return {options:choices,next_before:more ? rows.at(-1).id : null};
}

async function preview(user,id,source,before) {
  const draft = await context(user,id,source,false);
  const blocked = obstacle(draft);
  const {first,last,format,currency,budget_remaining,reserved_total}=draft;
  return {first,last,format,currency,budget_remaining,reserved_total,blocked,
    ...(blocked ? {options:[],next_before:null} : await options(user,draft,before))};
}

function decide(user,id,source,{action,choice}) {
  return database.withTransaction(async()=>{
    const draft = await context(user,id,source,true);
    await requireVerified(user);
    let next = null;
    if (action==='send') {
      if (obstacle(draft)) throw conflict('Check the current dates, available budget and object approval.');
      const [current] = (await options(user,draft,null,choice.id)).options;
      // Only server-derived values enter send(). Reuse its ownership, terms,
      // availability and notification checks in the same transaction.
      if (!current || current.blocked || !isDeepStrictEqual(current,choice)) {
        throw conflict('This option changed or no longer fits. Find a replacement again.');
      }
      const {id:platformId,format,platform_version,object_version,selection_revision,draft_version,pricing} = current;
      const [fresh] = await placements.send(user,{campaignId:id,object_version,draft_version,selection_revision,
        platforms:[{id:platformId,format,platform_version,...pricing}],message:''});
      next = fresh.id;
    }
    return database.get(`INSERT INTO campaign_replacements(campaign_id,advertiser_id,source_id,replacement_id)
      VALUES ($1,$2,$3,$4) RETURNING source_id,replacement_id,decided_at`,[id,user,source,next]);
  });
}

module.exports = { preview, decide };
