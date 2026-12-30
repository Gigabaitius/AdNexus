const assert = require('node:assert/strict');
const { confirmedPlacement } = require('./reports');
const { setWindow } = require('./publications');

async function addResult(db, market, buyer, publisher, counts, options = {}) {
  const item = await confirmedPlacement(db, market, buyer, publisher, options);
  const url = 'campaigns/bookings/' + item.id + '/report';
  const sent = await market.api(url, publisher.token, { previous_id: null, publication_id: item.publicationId,
    ...counts, note: 'Private publisher note' });
  assert.equal(sent.status, 201, sent.message);
  if (!options.pending) {
    const confirmed = await market.api(url + '/review', buyer.token,
      { submission_id: sent.data.id, decision: 'confirmed', comment: 'Private review comment',
        acceptance: { amount: 40.25, event_id: null, reviewed: true } });
    assert.equal(confirmed.status, 200);
  }
  return { ...item, submission: sent.data.id };
}

async function sampleCampaign(db, market, buyer, publisher) {
  const first = await addResult(db, market, buyer, publisher,
    { impressions: 5400, clicks: 162, conversions: 27 }, { platform: { name: 'City Journal' }, budget: 1000 });
  const second = await addResult(db, market, buyer, publisher,
    { impressions: 600, clicks: 180, conversions: 9 }, {
      campaignId: first.campaignId,
      platform: { name: 'Metro Daily', pricing_model: 'flat_rate', pricing: { flat_daily: 40 } }
    });
  await setWindow(db, first, -8, -6);
  await setWindow(db, second, -3, -2);
  return { first, second };
}

module.exports = { addResult, sampleCampaign };
