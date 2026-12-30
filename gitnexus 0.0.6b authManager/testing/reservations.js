const { approveObject } = require('./adObjects');
const assert = require('node:assert/strict');
const { day, unique } = require('./marketplace');

// Create a marketplace booking through the same HTTP flow as a browser.
async function prepareReservation(api, buyer, publisher, platform, start = 5, length = 3, format = 'native', options = {}) {
  let { campaignId, title } = options;
  if (!campaignId) {
    title = unique('Travel');
    const draft = await api('campaigns/drafts', buyer.token, { title, currency: 'EUR', budget_total: options.budget ?? 100,
      objective: 'traffic', start_date: day(1), end_date: day(120) });
    assert.equal(draft.status, 201, draft.error);
    campaignId = draft.data.id;
    await approveObject(api, buyer.token, campaignId, options.destination);
  }
  const { pricing: offer, platform_version } = (await api('platforms/search?ids=' + platform.id)).data[0];
  const sent = await api('campaigns/requests', buyer.token, { campaignId, object_version: 1, platforms: [
    { id: platform.id, format, platform_version, ...offer }
  ] });
  assert.equal(sent.status, 201, sent.message);
  const requestId = sent.data[0].id;
  const path = 'campaigns/requests/' + requestId;
  assert.equal((await api(path, publisher.token, { status: 'accepted' })).status, 200);
  const params = { platform_version, acceptance_basis: options.basis, measurement_source: options.source,
    allow_reference: options.allowReference, material_days: options.materialDays,
    response_days: options.responseDays,
    correction_days: options.correctionDays, dispute_days: options.disputeDays,
    start_date: day(start), end_date: day(start + length - 1), volume: offer.model === 'flat_rate' ? undefined : options.volume ?? 4500 };
  const proposal = await api(path + '/proposals', buyer.token, { ...params, previous_id: null });
  assert.equal(proposal.status, 201, proposal.message);
  const revised = await api(path + '/proposals', publisher.token,
    { ...params, previous_id: proposal.data.id, agreed_price: 40.25 });
  assert.equal(revised.status, 201, revised.message);
  return {campaignId,requestId,title,confirm: () => api(path + '/book', buyer.token, {proposal_id:revised.data.id})};
}

async function reserve(...args) {
  const {campaignId,requestId,title,confirm} = await prepareReservation(...args);
  const booked = await confirm();
  assert.equal(booked.status, 201, booked.message);
  return { id: booked.data.id, campaignId, requestId, title };
}

module.exports = { reserve, prepareReservation };
