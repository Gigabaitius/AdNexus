const assert = require('node:assert/strict');
const { approvedBooking, setWindow } = require('./publications');

async function confirmedPlacement(database, market, buyer, publisher, options = {}) {
  const item = await approvedBooking(market, buyer, publisher, false, options);
  await setWindow(database, item);
  const path = 'campaigns/bookings/' + item.id + '/publication';
  const sent = await market.api(path, publisher.token, { previous_id: null, creative_version: 1,
    publication_url: 'https://example.com/post/' + item.id });
  assert.equal(sent.status, 201, sent.message);
  const decision = await market.api(path + '/review', buyer.token,
    { submission_id: sent.data.id, decision: 'confirmed' });
  assert.equal(decision.status, 200);
  await setWindow(database, item, -1);
  return { ...item, publicationId: sent.data.id };
}

function priceApproval(amount = 40.25, event_id = null) {
  return { acceptance: { amount, event_id, reviewed: true },
    comment: 'Verified the placement and agreed to the price despite the shortfall' };
}

module.exports = { confirmedPlacement, priceApproval };
