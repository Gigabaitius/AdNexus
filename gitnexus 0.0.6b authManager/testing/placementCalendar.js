const { day } = require('./marketplace');
const { reserve } = require('./reservations');

// Allow enough time to book on either side even when today is the end of a month.
function boundary() {
  const first = new Date(day(0));
  first.setUTCDate(1);
  first.setUTCMonth(first.getUTCMonth() + 2);
  return (first.getTime() - Date.parse(day(0))) / 86400000;
}

async function sampleCalendar(market) {
  const user = await market.member('Member');
  const partner = await market.member('Partner');
  const site = await market.publish(partner, { name: 'Metro Daily' });
  const own = await market.publish(user, { name: 'City Journal' });
  const start = boundary();
  const outgoing = await reserve(market.api, user, partner, site, start - 2, 4);
  const incoming = await reserve(market.api, partner, user, own, start, 1);
  return { user, partner, site, own, outgoing, incoming, start };
}

module.exports = { sampleCalendar, boundary };
