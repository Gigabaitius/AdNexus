const replacements = require('./replacementScope');
const selection = require('./campaignSelection');
const calendar = require('../platform/calendarService');
const negotiation = require('./negotiation');
const objects = require('./adObject');
const { canReport, requestHold } = require('./adReviewScope');
const { requireVerified } = require('../user/accountAccess');
const { database } = require('../../config/database');
const { rates } = require('./reportMetrics');
const { cents } = require('../../../frontend/js/placementPrice.mjs');
const notifications = require('../notification/notificationService');
const offer = require('../../models/platform/publicOffer');
const { AppError, NotFoundError, ValidationError } = require('../../utils/errors');

const { today, failed } = require('./bookingScope');
const { lockCampaign, sameListing, discussable, available, declinable, withdrawable, requestTables } = require('./requestScope');
const { phase, blockers } = require('./campaignLifecycle');
const draftFields = `id, draft_version, title, description, objective, budget_total, currency, ${phase} AS status,
  to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date`;
const listedDraft = 'user_id = $1 AND planning_only AND deleted_at IS NULL';
const ownDraft = listedDraft + ' AND settled_at IS NULL';

async function createDraft(userId, draft) {
  if (!draft.selection) return insertDraft(userId,draft);
  return database.withTransaction(async () => {
    const created = await insertDraft(userId,draft);
    created.selection = await selection.change(userId,created.id,{revision:0,add:draft.selection});
    return created;
  });
}

async function insertDraft(userId, draft) {
  // The baseline trigger creates all five dependent records in this statement.
  return database.get(`INSERT INTO campaigns
    (user_id, title, description, objective, budget_total, currency, start_date, end_date, visibility, planning_only)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'private', true)
    RETURNING ${draftFields}`,
  [userId, draft.title, draft.description, draft.objective, draft.budget_total,
    draft.currency, draft.start_date, draft.end_date]);
}

async function listDrafts(userId, archived=false) {
  const drafts = await database.all(`SELECT ${draftFields}, ${selection.snapshot} AS selection, ${objects.latest} AS ad_object, booked_total, accepted_total, reserved_total, budget_remaining, settled_at,
    archived_at, EXISTS (SELECT FROM ad_object_reports i WHERE i.campaign_id=campaigns.id
      AND i.state='pending') AS page_investigation, ${blockers} AS blockers, ${replacements.history} AS replacements,
    coalesce((SELECT json_agg(json_build_object('id',s.booking_id,'name',p.name,'state',s.state,
      'amount',s.accepted_amount,'price',s.agreed_price,'currency',s.currency) ORDER BY s.booking_id)
      FROM booking_settlement s JOIN campaign_platforms b ON b.id=s.booking_id
      JOIN platforms p ON p.id=b.platform_id WHERE s.campaign_id=campaigns.id),'[]') AS placements, end_date < ${today} AS expired,
    (SELECT json_build_object('count', count(*), 'impressions', sum(rep.impressions),
        'clicks', sum(rep.clicks), 'conversions', sum(rep.conversions))
      FROM campaign_platforms b JOIN booking_reports rep ON rep.booking_id = b.id
      WHERE b.campaign_id = campaigns.id AND rep.status = 'confirmed'
      HAVING count(*) > 0) AS results,
    ARRAY(SELECT platform_id FROM placement_requests WHERE campaign_id = campaigns.id) AS requested
    FROM campaigns JOIN campaign_budget_summary totals ON totals.campaign_id = campaigns.id
    WHERE ${listedDraft} AND (archived_at IS NOT NULL)=$2 ORDER BY id DESC`, [userId,archived]);
  for (const draft of drafts) {
    draft.can_close = !draft.settled_at && draft.requested.length>0 && draft.blockers.length===0;
    if (draft.results) Object.assign(draft.results, rates(draft.results));
  }
  return drafts;
}

function conflict(message) {
  return new AppError(message, 409);
}

async function editDraft(userId, draftId, draft) {
  return database.withTransaction(async () => {
    // Lock the same row as send(), then check for requests in a fresh statement.
    const current = await database.get(`SELECT draft_version FROM campaigns
      WHERE ${ownDraft} AND id = $2 FOR UPDATE`, [userId, draftId]);
    if (!current) throw new NotFoundError('Campaign not found');
    if (await database.get('SELECT 1 FROM placement_requests WHERE campaign_id = $1 LIMIT 1', [draftId])) {
      throw conflict('A campaign cannot be edited after the first request');
    }
    if (current.draft_version !== draft.draft_version) throw conflict('Campaign changed. Reload before editing.');
    return database.get(`UPDATE campaigns SET title = $2, description = $3, objective = $4,
      budget_total = $5, currency = $6, start_date = $7, end_date = $8,
      draft_version = draft_version + 1, updated_at = now() WHERE id = $1 RETURNING ${draftFields}`,
    [draftId, draft.title, draft.description, draft.objective, draft.budget_total,
      draft.currency, draft.start_date, draft.end_date]);
  });
}

// All values are PostgreSQL decimals with at most two fractional digits.
function budgetStatus(draft, minimum) {
  // Even a listing without a minimum must eventually have a positive booking price.
  const required = cents(minimum) || 1n;
  if (required > cents(draft.budget_total) - cents(draft.accepted_total)) return 'insufficient';
  return required > cents(draft.budget_remaining) ? 'reserved' : 'available';
}

function matchesTerms(row, pricing) {
  return row.pricing_model === pricing.model && row.currency === pricing.currency &&
    Number(row.minimum_budget) === (pricing.minimum_budget ?? 0) && Number(row.rate) === pricing.rate &&
    row.price_period === (pricing.period ?? null) && row.metric === (pricing.metric ?? null) &&
    Number(row.metric_rate) === (pricing.metricRate ?? 0);
}

async function preview(userId, draftId, { platforms, draft_version }) {
  const draft = await database.get(`SELECT draft_version, ${phase} AS phase, budget_total, accepted_total, budget_remaining, to_char(start_date,'YYYY-MM-DD') AS start_date,
      to_char(end_date,'YYYY-MM-DD') AS end_date
    FROM campaigns JOIN campaign_budget_summary ON campaign_id=campaigns.id WHERE ${ownDraft} AND id=$2`, [userId, draftId]);
  if (!draft) throw new NotFoundError('Campaign not found');
  if (['paused','closing'].includes(draft.phase)) throw conflict('Campaign is not accepting new placements.');
  if (draft_version && draft_version !== draft.draft_version) throw conflict('Campaign changed. Reload before sending.');
  const options = await calendar.suggestions(platforms.map(platform_id => ({...draft, platform_id})));
  return options.map((item, i) => ({id: platforms[i], ...item,
    budget_status: item.currency ? budgetStatus(draft, item.minimum_budget) : null}));
}

async function send(userId, { campaignId, draft_version, selection_revision, object_version, platforms, message }) {
  return database.withTransaction(async () => {
    const draft = await database.get(`SELECT status, title, draft_version, currency, budget_total, end_date < ${today} AS expired,
        to_char(start_date,'YYYY-MM-DD') AS first, to_char(end_date,'YYYY-MM-DD') AS last
      FROM campaigns WHERE ${ownDraft} AND id = $2 FOR UPDATE`, [userId, campaignId]);
    if (!draft) throw new NotFoundError('Campaign not found');
    if (draft.draft_version !== draft_version) throw conflict('Campaign changed. Reload before sending.');
    if (draft.expired) throw conflict('Campaign dates have passed');
    if (!['draft','active'].includes(draft.status)) throw conflict('Campaign is not accepting new placements.');

    await requireVerified(userId);
    await objects.approved(campaignId, object_version);
    const saved = await selection.read(campaignId,userId,selection_revision ?? 0);
    // Re-read after locking the campaign. Confirmation may have completed
    // between the preview and this request, or while waiting for the lock.
    const totals = await database.get(`SELECT accepted_total, budget_remaining
      FROM campaign_budget_summary WHERE campaign_id=$1`, [campaignId]);
    const selected = new Map(platforms.map(item => [item.id, item]));
    const rows = await database.all(`SELECT p.id, p.user_id, p.name, p.url, p.reputation_version, ${offer.formatList} AS formats,
        pp.pricing_model, pp.currency, pp.minimum_budget, ${offer.rate} AS rate,
        ${replacements.alreadyRequested('$2')} AS requested,
        ${offer.period} AS price_period, ${offer.metric} AS metric, ${offer.metricRate} AS metric_rate
      ${offer.joins} JOIN platform_availability av ON av.platform_id=p.id WHERE ${offer.tradable} AND p.id = ANY($1::int[])
      ORDER BY p.id FOR SHARE OF p, pm, pp, af, av`, [[...selected.keys()],campaignId]);
    if (rows.length !== platforms.length) throw conflict('A selected platform is no longer available');
    await offer.lockEligible([...selected.keys()]);

    // Read occupancy after the platform locks. A concurrent block or booking
    // may have completed while this transaction was waiting.
    const options = await calendar.suggestions(rows.map(row => ({platform_id: row.id,
      start_date: draft.first, end_date: draft.last, price_period: row.price_period})));
    const requests = [];
    for (const [i, row] of rows.entries()) {
      const expected = selected.get(row.id);
      const snapshot = saved.items.find(item => item.id === row.id);
      if (row.requested) throw conflict('A request already exists for ' + row.name + '. Start a new campaign.');
      if (expected.platform_version !== row.reputation_version) {
        throw conflict('Platform changed. Reload the selection and check the address before sending. No requests sent.');
      }
      if (row.user_id === userId) throw new ValidationError('You cannot request your own platform');
      // Older clients omitted the minimum. Use the saved value if present,
      // otherwise only a listing with no minimum is safe to send.
      const terms = expected.minimum_budget === undefined && snapshot
        ? { ...expected, minimum_budget: snapshot.pricing.minimum_budget } : expected;
      if (!row.formats.includes(expected.format) || !matchesTerms(row, terms) ||
          (snapshot && (snapshot.platform_version !== row.reputation_version || snapshot.url !== row.url ||
            snapshot.format !== expected.format || !matchesTerms(row, snapshot.pricing)))) {
        throw conflict('Terms changed for ' + row.name + '. Review the current listing. No requests sent.');
      }
      if (row.currency !== draft.currency || Number(draft.budget_total) < Number(row.minimum_budget)) {
        throw new ValidationError('Check the currency and minimum budget for ' + row.name);
      }
      if (budgetStatus({ ...draft, ...totals }, row.minimum_budget) === 'insufficient') {
        if (!Number(row.minimum_budget)) throw conflict('The full campaign budget has been accepted. No requests sent.');
        throw conflict('The minimum for ' + row.name + ' exceeds the budget left after final acceptance. No requests sent.');
      }
      if (!options[i].slot) {
        const { required_days, reason } = options[i];
        if (reason === 'unavailable') throw conflict('Platform unavailable. Refresh your selection.');
        throw conflict('No period of ' + required_days + ' consecutive days is available for ' + row.name +
          '. Check dates or remove this platform. No requests sent.');
      }
      const result = await database.get(`INSERT INTO placement_requests
        (campaign_id, platform_id, recipient_id, ad_format, pricing_model, unit_price, currency, message,
         price_period, metric, metric_rate, object_version, platform_version, requested_url)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
        ON CONFLICT (campaign_id, platform_id) DO NOTHING
        RETURNING id, platform_id, status`,
      [campaignId, row.id, row.user_id, expected.format, row.pricing_model, row.rate, row.currency, message,
        row.price_period, row.metric, row.metric_rate, object_version, row.reputation_version, row.url]);
      if (!result) throw conflict('A request already exists for ' + row.name);
      await notifications.send(row.user_id, 'placement_requested', 'New placement request',
        draft.title + ' · ' + row.name, 'requests');
      requests.push(result);
    }
    if (draft.status==='draft') {
      await database.run("UPDATE campaigns SET status='active' WHERE id=$1",[campaignId]);
    }
    // The last recipient in a batch can also invalidate an earlier recheck.
    await database.run('SELECT flag_conflicted_orders($1)',[campaignId]);
    await selection.sent(campaignId,userId,saved,selected);
    return requests;
  });
}

async function list(userId, { box, page, id, material_days }) {
  await negotiation.expire(userId);
  const limit = 10;
  const participant = box === 'incoming' ? 'r.recipient_id = $1 AND p.user_id = $1' : 'c.user_id = $1';
  const filter = participant + (id ? ' AND r.id = $2' : '');
  const values = id ? [userId, id] : [userId];
  const { total } = await database.get(`SELECT count(*)::int AS total ${requestTables} WHERE ${filter}`, values);
  const data = await database.all(`SELECT r.id, r.platform_id, r.requested_url, r.platform_version AS requested_version,
    p.reputation_version AS platform_version, p.name AS platform_name, ${objects.snapshot} AS ad_object,
    (${canReport}) IS TRUE AS can_report_page,
    c.id AS campaign_id, c.title, c.description, c.objective, u.username AS advertiser,
    ${box === 'incoming' ? 'c.user_id AS reputation_user_id,' : ''}
    to_char(c.start_date, 'YYYY-MM-DD') AS start_date, to_char(c.end_date, 'YYYY-MM-DD') AS end_date,
    r.ad_format, r.pricing_model, r.unit_price, r.currency, r.message, r.created_at, r.decided_at,
    r.price_period, r.metric, r.metric_rate, b.id AS booking_id,
    to_char(b.start_date, 'YYYY-MM-DD') AS booking_start, to_char(b.end_date, 'YYYY-MM-DD') AS booking_end,
    r.close_reason, to_char(w.last_day, 'YYYY-MM-DD') AS negotiate_until,
    r.closed_at IS NULL AND b.id IS NULL AND w.last_day >= ${today} AND r.status IN ('accepted','pending') AND (${discussable}) AS discuss,
    r.closed_at IS NULL AND b.id IS NULL AND w.last_day >= ${today} AND r.status = 'accepted' AS can_close,
    (SELECT count(*)::int FROM placement_messages m WHERE m.request_id = r.id) AS message_count,
    CASE WHEN b.status = 'cancelled' THEN 'cancelled'
      WHEN b.id IS NOT NULL AND ${failed} THEN 'failed'
      WHEN b.id IS NOT NULL THEN 'booked'
      WHEN r.closed_at IS NOT NULL THEN 'closed'
      WHEN r.status IN ('accepted','pending') AND (${available}) IS NOT TRUE THEN 'unavailable'
      ELSE r.status END AS status,
    r.status = 'pending' AND (${withdrawable}) AS can_withdraw,
    r.status = 'pending' AND c.status IN ('paused','closing') AND (${declinable}) AS can_decline,
    CASE WHEN r.closed_at IS NOT NULL THEN NULL
      WHEN b.id IS NULL AND r.status IN ('accepted','pending') AND c.status='paused'
      THEN 'Campaign paused. No new agreements until the advertiser resumes. Existing deadlines still apply.'
      WHEN b.id IS NULL AND r.status IN ('accepted','pending') AND c.status='closing'
      THEN 'Campaign is finishing. Withdraw or decline the request, or close negotiations.'
      WHEN b.id IS NULL AND r.status IN ('accepted','pending') AND p.user_id <> r.recipient_id
      THEN 'Platform owner changed. Withdraw the request or close negotiations. Use a new campaign for this owner.'
      WHEN b.id IS NULL AND r.status = 'pending' AND NOT (${sameListing})
      THEN 'Platform changed. The advertiser can withdraw this request and use a new campaign after verification.'
      WHEN b.id IS NULL AND r.status IN ('accepted','pending') AND ${requestHold} IS NOT NULL
      THEN 'New placements paused for this advertising page. Check the review status above.'
      WHEN b.id IS NULL AND r.status IN ('accepted','pending') AND q.status='changes_requested'
      THEN 'Independent review requested changes. Withdraw or close this request and use a new campaign.'
      WHEN b.id IS NULL AND r.status IN ('accepted','pending') AND q.status IN ('pending','unavailable')
      THEN 'Waiting for an independent second review of the advertising object before booking.'
      WHEN b.id IS NULL AND r.status IN ('accepted','pending') AND r.object_version IS NULL
      THEN 'Legacy request without a reviewed object. Start a new campaign to proceed.'
      WHEN b.id IS NULL AND r.status IN ('accepted','pending') AND (u.status <> 'active' OR NOT u.email_verified)
      THEN 'Advertiser must restore account access and verify email.'
      WHEN b.id IS NULL AND r.status IN ('accepted','pending') AND (${withdrawable}) AND (${offer.published}) IS NOT TRUE
      THEN 'Listing no longer published.'
      WHEN b.id IS NULL AND r.status IN ('accepted','pending') AND (${withdrawable}) AND NOT ${offer.tradable}
      THEN CASE WHEN p.access_lost THEN 'Access lost. Independent review required.'
        WHEN p.orders_paused THEN 'New orders paused. Wait for the owner to resume.'
        WHEN EXISTS (SELECT 1 FROM current_platform_verification v WHERE v.platform_id = p.id
          AND v.verification_status = 'expired') THEN 'Ownership expired. The owner must renew verification.'
        ELSE 'Orders unavailable. The owner must check account and ownership verification.' END
      END AS unavailable_reason,
    (SELECT json_build_object('id', t.id, 'mine', t.author_id = $1, 'start_date', t.start_date,
        'end_date', t.end_date, 'volume', t.volume, 'calculated_total', t.calculated_total,
        'agreed_price', t.agreed_price, 'acceptance_basis', t.acceptance_basis, 'measurement_source', t.measurement_source,
        'fixed_total', t.fixed_total, 'metric', coalesce(r.metric,r.pricing_model), 'currency', r.currency,
        'position_name', t.position_name, 'material_days', t.material_days,
        'platform_url', t.platform_url, 'platform_version', t.platform_version, 'response_days',t.response_days,
        'correction_days',t.correction_days,'dispute_days',t.dispute_days,'allow_reference', t.allow_reference, 'proof_method', t.proof_method, 'acceptance', t.acceptance,
        'material_due', coalesce(b.start_date, t.start_date) - coalesce(t.material_days, 1),
        'valid_until', w.offer_until, 'expired', w.offer_until < ${today})
      FROM placement_proposals t WHERE t.request_id = r.id ORDER BY t.id DESC LIMIT 1) AS proposal
    ${requestTables} JOIN users u ON u.id = c.user_id
    LEFT JOIN campaign_platforms b ON b.placement_request_id = r.id
    LEFT JOIN current_order_rechecks q ON q.request_id=r.id
    WHERE ${filter} ORDER BY r.id DESC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
  [...values, limit, (page - 1) * limit]);
  const open = data.filter(row => row.status === 'accepted');
  const options = await calendar.suggestions(open, material_days);
  open.forEach((row, i) => { row.availability = options[i]; });
  if (box === 'incoming') await require('./reputation').attachAdvertisers(data);
  return { data, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

async function decide(ownerId, requestId, status) {
  return database.withTransaction(async () => {
    await lockCampaign(requestId, ownerId);
    const request = await database.get(`SELECT r.status, p.id AS platform_id, c.user_id, c.title, p.name, (${status==='declined' ? declinable : available}) AS available
      ${requestTables} WHERE r.id = $1 AND r.recipient_id = $2 AND p.user_id = $2
      FOR UPDATE OF r FOR SHARE OF p, pm`, [requestId, ownerId]);
    if (!request) throw new NotFoundError('Request not found');
    if (request.status !== 'pending' || !request.available) throw conflict('Request is no longer pending');
    await offer.lockEligible([request.platform_id]);
    const result = await finish(requestId, status);
    await notifications.send(request.user_id, 'placement_' + status, 'Request ' + status,
      request.title + ' · ' + request.name, 'requests-sent');
    return result;
  });
}

async function finish(requestId, status) {
  return database.get(`UPDATE placement_requests SET status = $2, decided_at = now()
    WHERE id = $1 RETURNING id, status, decided_at`, [requestId, status]);
}

async function withdraw(userId, requestId) {
  return database.withTransaction(async () => {
    await lockCampaign(requestId, userId);
    const row = await database.get(`SELECT r.status, r.recipient_id, c.title, p.name, (${withdrawable}) AS available
      ${requestTables} WHERE r.id = $1 AND c.user_id = $2 FOR UPDATE OF r FOR SHARE OF p, pm`,
    [requestId, userId]);
    if (!row) throw new NotFoundError('Request not found');
    if (row.status !== 'pending' || !row.available) throw conflict('Request is no longer pending');
    const result = await finish(requestId, 'withdrawn');
    await notifications.send(row.recipient_id, 'placement_withdrawn', 'Request withdrawn',
      row.title + ' · ' + row.name, 'requests');
    return result;
  });
}

module.exports = { preview, createDraft, editDraft, listDrafts, send, list, decide, withdraw };
