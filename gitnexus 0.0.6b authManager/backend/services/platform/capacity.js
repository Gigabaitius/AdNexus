// One pilot limit applies to every account, including unpublished drafts.
const limit = 3;

function summary(used) {
  return { platforms_limit: limit, platforms_used: used, platforms_remaining: Math.max(0, limit - used) };
}

function fromStats(stats) {
  return summary(Object.values(stats).reduce((sum, count) => sum + count, 0));
}

module.exports = { limit, summary, fromStats };
