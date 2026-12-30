const { cleanup } = require('../services/campaign/adRetention');
const { database } = require('../config/database');

async function main(args) {
  const [evidence, access, mode] = args;
  if (args.length > 3 || (mode !== undefined && mode !== '--apply') ||
      ![evidence, access].every(n => /^[1-9]\d{0,4}$/.test(n))) {
    throw new Error('Usage: npm run evidence:cleanup -- EVIDENCE_DAYS ACCESS_DAYS [--apply]');
  }
  console.log(await cleanup({ evidenceDays: Number(evidence), accessDays: Number(access), apply: mode === '--apply' }));
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => database.close());
