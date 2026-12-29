const { approveObject } = require('./adObjects');
const assert = require('node:assert/strict');
const { day, unique } = require('./marketplace');

async function requestPlacement(market, buyer, site, end = 30) {
  const title = unique('Travel');
  const draft = await market.api('campaigns/drafts', buyer.token, { title, currency: 'EUR', budget_total: 250,
    description: 'Private brief', objective: 'traffic', start_date: day(0), end_date: day(end) });
  assert.equal(draft.status, 201, draft.error);
  await approveObject(market.api, buyer.token, draft.data.id);
  const { pricing, platform_version } = (await market.api('platforms/search?ids=' + site.id)).data[0];
  const sent = await market.api('campaigns/requests', buyer.token, { object_version: 1, campaignId: draft.data.id,
    message: 'Private message', platforms: [{ id: site.id, format: 'native', platform_version, ...pricing }] });
  assert.equal(sent.status, 201, sent.message);
  return { id: sent.data[0].id, title, campaignId: draft.data.id };
}

module.exports = { requestPlacement };
