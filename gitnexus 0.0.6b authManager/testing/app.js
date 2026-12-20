// One PostgreSQL database per Node test process or Playwright worker.
// Override application credentials before loading any backend module.
const mailbox = require('./mailbox');
const crypto = require('node:crypto');
const { Client } = require('pg');
const name = 'adnexus_test_' + crypto.randomBytes(10).toString('hex');
Object.assign(process.env, {
  NODE_ENV: 'test',
  DB_NAME: name,
  SECRET_KEY: crypto.randomBytes(32).toString('hex'),
  JWT_REFRESH_SECRET: crypto.randomBytes(32).toString('hex'),
  ADMIN_USERNAME: 'DemoAdmin',
  ADMIN_EMAIL: 'admin@example.com',
  ADMIN_PASSWORD: 'Temporary7!'
});

const { database } = require('../backend/config/database');
const { startServer } = require('../backend/server');
const maintenance = new Client({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 5432),
  database: 'postgres',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD,
  ssl: process.env.DB_SSL === 'true'
});

let created = false;
let server;

async function start() {
  await maintenance.connect();
  await maintenance.query('CREATE DATABASE ' + name);
  created = true;
  await mailbox.start();
  server = await startServer(0, '127.0.0.1');
  process.env.APP_URL = 'http://127.0.0.1:' + server.address().port;
  return process.env.APP_URL;
}

async function stop() {
  if (server) await new Promise(resolve => server.close(resolve));
  if (server) await mailbox.stop();
  await database.close();
  try {
    if (created) await maintenance.query('DROP DATABASE ' + name);
  } finally {
    await maintenance.end();
  }
}

module.exports = { start, stop, database };
