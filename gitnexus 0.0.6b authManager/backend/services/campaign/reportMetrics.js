const metrics = { cpm: 'impressions', cpc: 'clicks', cpa: 'conversions' };
const percent = (actual, base) => base ? Math.round(actual * 10000 / base) / 100 : null;

function plan(model, metric, volume) {
  const field = metrics[model === 'hybrid' ? metric : model];
  return field && volume ? { field, target: volume } : null;
}

function rates({ impressions, clicks, conversions }) {
  return { ctr: percent(clicks, impressions), conversion_rate: percent(conversions, clicks) };
}

function compare(entry, goal) {
  const actual = goal && entry[goal.field];
  return { ...entry, ...rates(entry), comparison: goal && {
    actual, difference: actual - goal.target, completion: percent(actual, goal.target)
  } };
}

module.exports = { plan, rates, compare };
