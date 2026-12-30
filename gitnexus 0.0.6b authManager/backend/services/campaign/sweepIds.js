const { database } = require('../../config/database');

// Bound the pass at startup. Decisions remove rows from the result, so OFFSET
// would skip work. A locked row can be picked up on the next scheduled pass.
async function sweepIds(lastQuery, page, visit) {
  const { last } = await database.get(lastQuery);
  const size = 100;
  let cursor = 0;
  while (cursor < last) {
    const rows = await page(cursor, last, size);
    for (const row of rows) await visit(row);
    if (rows.length < size) break;
    cursor = rows.at(-1).id;
  }
}

module.exports = sweepIds;
