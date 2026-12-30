const assert = require('node:assert/strict');

// Wait for PostgreSQL to confirm the request is blocked before changing the facts.
async function whileBlocked(database, acquire, request, update) {
  const client = await database.pool.connect();
  let result;
  try {
    await client.query('BEGIN');
    await acquire(client);
    result = request();
    for (let i=0; i<200; i++) {
      const row = await database.get(`SELECT EXISTS (SELECT FROM pg_stat_activity
        WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))) AS blocked`,[client.processID]);
      if (row.blocked) {
        if (update) await update(client);
        await client.query('COMMIT');
        return await result;
      }
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.fail('Expected a request waiting on the test transaction');
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await result;
  }
}

module.exports = whileBlocked;
