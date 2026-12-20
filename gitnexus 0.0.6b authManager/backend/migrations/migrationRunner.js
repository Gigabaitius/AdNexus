const fs = require('node:fs/promises');
const path = require('node:path');
const { database } = require('../config/database');

// Use only the schema section of the original pg_dump. The database, locale,
// connection, public schema and object owners belong to the local installation.
async function installBaseline(client) {
  const dump = await fs.readFile(path.join(__dirname, '../db/PG_adnexus_dump.sql'), 'utf8');
  const start = dump.indexOf('CREATE SCHEMA public;');
  const end = dump.lastIndexOf('\\unrestrict');
  if (start < 0 || end <= start) throw new Error('Unrecognized AdNexus baseline');
  const schema = dump.slice(start, end)
    .replace('CREATE SCHEMA public;', '')
    .replace(/^ALTER .* OWNER TO .*;\r?$/gm, '');
  await client.query('SET LOCAL check_function_bodies = off');
  await client.query(schema);
}

async function runMigrations() {
  const client = await database.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('adnexus.schema'))");
    await client.query('SET LOCAL search_path = public');
    const { rows } = await client.query(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public'"
    );
    if (!rows.length) await installBaseline(client);
    else if (!rows.some(row => row.tablename === 'users')) {
      throw new Error('Expected an empty database or an existing AdNexus schema');
    }

    await client.query(`CREATE TABLE IF NOT EXISTS public.migrations (
      id serial PRIMARY KEY, filename text NOT NULL UNIQUE, executed_at timestamptz DEFAULT now()
    )`);
    const files = (await fs.readdir(__dirname)).filter(f => /^\d{3}_.*\.sql$/.test(f)).sort();
    for (const file of files) {
      const applied = await client.query('SELECT 1 FROM migrations WHERE filename = $1', [file]);
      if (applied.rowCount) continue;
      await client.query(await fs.readFile(path.join(__dirname, file), 'utf8'));
      await client.query('INSERT INTO migrations(filename) VALUES ($1)', [file]);
    }
    // Fail before accepting HTTP traffic when an older installation is incomplete.
    await client.query('SELECT id, username, email, password_hash, is_admin, is_moderator, status FROM users LIMIT 0');
    await client.query(`SELECT id, user_id, token, token_unique_id, expires_at, created_at,
      last_used_at, is_revoked, device_info, ip_address FROM user_refresh_tokens LIMIT 0`);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

if (require.main === module) {
  runMigrations()
    .then(() => console.log('PostgreSQL schema is up to date'))
    .catch(error => {
      console.error('Migration failed:', error.message);
      process.exitCode = 1;
    })
    .finally(() => database.close());
}

module.exports = { runMigrations };
