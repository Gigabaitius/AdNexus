const { database } = require('../../config/database');
const { lockCampaign } = require('./requestScope');
const { hold } = require('./adReviewScope');
const { today } = require('./bookingScope');
const calendar = require('../platform/calendarService');
const notifications = require('../notification/notificationService');
const offer = require('../../models/platform/publicOffer');
const { AppError, NotFoundError, ValidationError } = require('../../utils/errors');

const conflict = message => new AppError(message, 409);
const cents = price => BigInt(Math.round(Number(price) * 100));

function calculate(request, days, volume) {
  let total = 0n;
  if (request.price_period) {
    const length = offer.periodDays[request.price_period];
    if (days % length) throw new ValidationError('Choose a multiple of ' + length + ' days');
    total += cents(request.unit_price) * BigInt(days / length);
  }
  const fixed = Number(total) / 100;
  if (request.pricing_model === 'flat_rate') {
    if (volume != null) throw new ValidationError('Fixed pricing does not use a volume');
  } else {
    if (!volume) throw new ValidationError('Specify the planned volume');
    const variable = cents(request.metric_rate ?? request.unit_price) * BigInt(volume);
    total += (request.metric ?? request.pricing_model) === 'cpm' ? (variable + 500n) / 1000n : variable;
  }
  if (total <= 0n || total > 9999999999n) throw new ValidationError('Calculated total is out of range');
  return { calculated: Number(total) / 100, fixed };
}

async function current(userId, requestId, revision) {
  // Lock the campaign before the platform, as in request submission. Re-read totals
  // and inventory in subsequent statements after any concurrent writer commits.
  await lockCampaign(requestId, userId);
  const row = await database.get(`SELECT r.*, c.user_id AS advertiser, c.title, p.name, p.url AS platform_url, p.reputation_version,
      to_char(c.start_date, 'YYYY-MM-DD') AS first, to_char(c.end_date, 'YYYY-MM-DD') AS last,
      (${offer.tradable} AND r.closed_at IS NULL AND r.object_version IS NOT NULL AND c.deleted_at IS NULL AND c.settled_at IS NULL AND c.planning_only) AS available
    FROM placement_requests r JOIN campaigns c ON c.id = r.campaign_id
    JOIN platforms p ON p.id = r.platform_id JOIN platform_moderation pm ON pm.platform_id = p.id
    WHERE r.id = $1 AND r.recipient_id = p.user_id AND $2 IN (r.recipient_id, c.user_id)
    FOR UPDATE OF p, r FOR SHARE OF pm`, [requestId, userId]);
  if (!row) throw new NotFoundError('Request not found');
  if (row.status !== 'accepted' || !row.available) throw conflict('Request is unavailable for booking');
  await offer.lockEligible([row.platform_id]);
  const authorized = await database.get(`SELECT 1 FROM users buyer
    JOIN campaign_ad_objects obj ON obj.campaign_id = $2 AND obj.version = $3
      AND ${hold('obj.campaign_id','obj.version')} IS NULL
    WHERE buyer.id = $1 AND buyer.email_verified AND buyer.status = 'active' AND obj.status = 'approved'
    FOR SHARE OF buyer, obj`, [row.advertiser, row.campaign_id, row.object_version]);
  if (!authorized) throw conflict('Check advertiser access and object approval');
  if (await database.get('SELECT id FROM campaign_platforms WHERE placement_request_id = $1', [requestId])) {
    throw conflict('This request has already been booked');
  }
  const latest = await database.get(`SELECT id, author_id, volume, calculated_total, agreed_price, platform_url, platform_version,
      (SELECT least(offer_until, last_day) < (clock_timestamp() AT TIME ZONE 'UTC')::date FROM negotiation_windows WHERE request_id = $1) AS expired,
      to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date
    FROM placement_proposals WHERE request_id = $1 ORDER BY id DESC LIMIT 1`, [requestId]);
  if ((latest?.id ?? null) !== revision) throw conflict('Terms changed. Refresh requests to review them.');
  return { row, latest };
}

async function validateTerms(row, terms, checkBudget, booking = false) {
  if (terms.start_date < row.first || terms.end_date > row.last) {
    throw new ValidationError('Dates must be within the campaign');
  }
  const { count, minimum, currency } = await calendar.check(row.platform_id, terms.start_date, terms.end_date);
  const { calculated, fixed } = calculate(row, count, terms.volume);
  if (terms.acceptance_basis === 'volume' && !terms.volume) throw new ValidationError('A volume target is required');
  const price = terms.agreed_price ?? calculated;
  if (minimum > 0 && currency !== row.currency) {
    throw conflict('The platform minimum is in another currency. Ask the owner to review it or start a new campaign.');
  }
  if (Number(price) < minimum) throw new ValidationError('Price is below the platform minimum of ' + minimum + ' ' + currency + '. Revise the total.');
  if (checkBudget) {
    const { fits } = await database.get(`SELECT $2::numeric <= budget_remaining +
        CASE WHEN $3 THEN 0 ELSE reserved_total END AS fits
      FROM campaign_budget_summary WHERE campaign_id = $1`, [row.campaign_id, price, booking]);
    if (!fits) throw conflict('This booking would exceed the campaign budget');
  }
  return { calculated, price, fixed };
}

async function propose(userId, requestId, terms) {
  return database.withTransaction(async () => {
    const { row } = await current(userId, requestId, terms.previous_id);
    if (terms.platform_version !== row.reputation_version) {
      throw conflict('Platform changed. Refresh requests and check the address before making an offer.');
    }
    if (terms.acceptance_basis === 'volume' && terms.measurement_source.toLowerCase() === 'publisher declaration') {
      throw new ValidationError('Name the source of figures for the committed volume');
    }
    const buyer = row.advertiser === userId;
    const { calculated, price, fixed } = await validateTerms(row, terms, buyer);
    const timing = await database.get(`SELECT to_char($2::date - greatest(advance_booking_days, $3::int),
        'YYYY-MM-DD') AS last_day, to_char(${today}, 'YYYY-MM-DD') AS today
      FROM platform_availability WHERE platform_id = $1 FOR SHARE`,
    [row.platform_id, terms.start_date, terms.material_days]);
    const until = terms.valid_until ?? timing.last_day;
    if (until < timing.today || until > timing.last_day) {
      throw new ValidationError('The offer must expire between today and ' + timing.last_day + ' UTC. Check material and booking lead times.');
    }
    const result = await database.get(`INSERT INTO placement_proposals
        (request_id, author_id, start_date, end_date, volume, calculated_total, agreed_price,
         position_name, material_days, proof_method, acceptance, valid_until, allow_reference, platform_url, response_days, correction_days, dispute_days, platform_version,
         acceptance_basis, measurement_source, fixed_total)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
      RETURNING id, calculated_total, agreed_price, to_char(valid_until, 'YYYY-MM-DD') AS valid_until`,
    [requestId, userId, terms.start_date, terms.end_date, terms.volume, calculated, price,
      terms.position_name, terms.material_days, terms.proof_method, terms.acceptance, until, terms.allow_reference, row.platform_url,
      terms.response_days, terms.correction_days, terms.dispute_days, row.reputation_version,
      terms.acceptance_basis, terms.measurement_source, fixed]);
    await notifications.send(buyer ? row.recipient_id : row.advertiser, 'placement_proposed',
      'New placement terms', row.title + ' · ' + row.name, (buyer ? 'requests/' : 'requests-sent/') + requestId);
    return result;
  });
}

async function book(userId, requestId, proposalId) {
  try {
    return await database.withTransaction(async () => {
      const { row, latest } = await current(userId, requestId, proposalId);
      if (latest.platform_version !== row.reputation_version || latest.platform_url !== row.platform_url) {
        throw conflict('Platform changed. Review a new offer before confirming.');
      }
      if (latest.expired) throw conflict('Offer expired. Propose new dates or terms.');
      if (latest.author_id === userId) throw conflict('The other party must confirm your offer');
      await validateTerms(row, latest, true, true);
      await calendar.releaseFailed(row.platform_id,latest.start_date,latest.end_date);
      const details = JSON.stringify({ unit_price: row.unit_price, period: row.price_period, metric: row.metric,
        metric_rate: row.metric_rate, volume: latest.volume, calculated_total: latest.calculated_total });
      const result = await database.get(`INSERT INTO campaign_platforms
          (placement_request_id, proposal_id, campaign_id, platform_id, status, start_date, end_date,
           agreed_price, pricing_model, pricing_details, currency, ad_format, platform_approved,
           platform_approved_at, platform_approved_by, created_by)
        VALUES ($1,$2,$3,$4,'approved',$5,$6,$7,$8,$9,$10,$11,true,now(),$12,$13)
        RETURNING id, agreed_price, payment_status`,
      [requestId, proposalId, row.campaign_id, row.platform_id, latest.start_date, latest.end_date,
        latest.agreed_price, row.pricing_model, details, row.currency, row.ad_format, row.recipient_id, userId]);
      // The baseline trigger has already notified the owner. Point it at the booking list.
      await database.run(`UPDATE notifications SET action_url = '/pages/account.html#bookings/' || $4::text,
        title = 'Placement booked', message = $3, status = 'delivered', sent_at = now()
        WHERE user_id = $1 AND type = 'platform_booked' AND action_url = $2`,
      [row.recipient_id, '/bookings/' + result.id, row.title + ' · ' + row.name, result.id]);
      await notifications.send(row.advertiser, 'placement_booked', 'Placement booked',
        row.title + ' · ' + row.name, 'bookings/' + result.id);
      return result;
    });
  } catch (error) {
    if (['23P01', '23505'].includes(error.code)) throw conflict('Placement already booked');
    throw error;
  }
}

module.exports = { propose, book };
