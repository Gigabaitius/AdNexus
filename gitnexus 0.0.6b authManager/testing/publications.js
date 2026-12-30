const assert = require('node:assert/strict');
const { day } = require('./marketplace');
const { reserve } = require('./reservations');

async function approvedBooking(market, buyer, publisher, revise = false, options = {}) {
  const { api, publish } = market;
  const site = options.site ?? await publish(publisher, options.platform);
  const item = await reserve(api, buyer, publisher, site, 5, options.length ?? 1, 'native', options);
  const creative = 'campaigns/bookings/' + item.id + '/creative';
  const ad = { action: 'submit', headline: 'City guide', body: 'Walk the old town',
    cta: 'Visit', landing_url: 'https://example.com/guide' };
  const submit = revision => api(creative, buyer.token, { ...ad, revision }, 'PUT');
  const review = (revision, decision) => api(creative + '/review', publisher.token,
    { revision, decision, comment: 'Check the title' });
  assert.equal((await submit(0)).status, 200);
  if (revise) {
    assert.equal((await review(1, 'changes_requested')).status, 200);
    ad.headline = 'Old town guide';
    assert.equal((await submit(2)).status, 200);
  }
  assert.equal((await review(revise ? 3 : 1, 'approved')).status, 200);
  return { ...item, siteId: site.id };
}

// Advance only the test booking and its campaign, without changing the server clock.
async function setWindow(database, item, start = 0, end = start) {
  await database.run('UPDATE campaigns SET start_date=$2 WHERE id=$1', [item.campaignId, day(start - 1)]);
  await database.run('UPDATE campaign_platforms SET start_date=$2, end_date=$3 WHERE id=$1',
    [item.id, day(start), day(end)]);
}

module.exports = { approvedBooking, setWindow };
