const { database } = require('../../config/database');
const { reminders } = require('./accountTasks');
const { expire } = require('./negotiation');
const mail = require('../user/accountMail');
const logger = require('../../utils/logger');

const subjects = {
  request_review: 'Review a placement request before negotiations close',
  terms_propose: 'Propose terms before negotiations close',
  terms_review: 'Review the current offer before it expires',
  terms_revise: 'Revise expired terms before negotiations close',
  change_cancel: 'Respond to a cancellation before the booking starts',
  change_reschedule: 'Respond to a date change before the booking starts',
  creative_prepare: 'Prepare the ad for review',
  creative_finish: 'Finish the ad for review',
  creative_revise: 'Submit the revised ad',
  creative_review: 'Review the ad before the booking starts',
  publication_check: 'Recheck the placement against the approved ad',
  publication_review: 'Review publication evidence',
  publication_revise: 'Correct publication evidence',
  report_submit: 'Submit the final placement report',
  report_review: 'Review the final report and accepted amount',
  report_revise: 'Revise the placement report',
  publication_submit: 'Submit the publication link before the booking ends'
};

// Claim one current task per email. Never hold a transaction open across SMTP.
// A failed or interrupted delivery is eligible for retry after the lease expires.
async function claim() {
  return database.get(`WITH next AS (
    SELECT d.* FROM (${reminders}) d
    LEFT JOIN placement_reminders m USING (request_id, user_id, action, revision, due_on)
    WHERE m.sent_at IS NULL AND (m.retry_at IS NULL OR m.retry_at <= now())
    ORDER BY d.due_on, d.request_id, d.user_id LIMIT 1
  ), claimed AS (
    INSERT INTO placement_reminders AS m (request_id, user_id, action, revision, due_on, retry_at)
      SELECT request_id, user_id, action, revision, due_on, now() + interval '5 minutes' FROM next
    ON CONFLICT (request_id, user_id, action, revision, due_on) DO UPDATE SET retry_at = excluded.retry_at
      WHERE m.sent_at IS NULL AND m.retry_at <= now()
    RETURNING request_id
  ) SELECT next.*, to_char(due_on, 'YYYY-MM-DD') AS due FROM next JOIN claimed USING (request_id)`);
}

async function run() {
  await expire();
  await require('./execution').sweep();
  await require('./settlement').sweep();
  if (!['smtp', 'file'].includes(process.env.MAIL_MODE)) return;
  for (let count = 0; count < 50; count++) {
    const row = await claim();
    if (!row) return;
    const link = row.booking_id ? 'bookings/' + row.booking_id :
      (row.role === 'advertiser' ? 'requests-sent/' : 'requests/') + row.request_id;
    try {
      await mail.deadline(row.email, subjects[row.action], row.due, link);
    } catch {
      logger.warn('Placement deadline email unavailable', { requestId: row.request_id });
      continue;
    }
    await database.run(`UPDATE placement_reminders SET sent_at = now()
      WHERE request_id = $1 AND user_id = $2 AND action = $3 AND revision = $4 AND due_on = $5`,
    [row.request_id, row.user_id, row.action, row.revision, row.due]);
  }
}

function start(server) {
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try { await run(); }
    catch (error) { logger.warn('Placement deadline check failed', { code: error.code }); }
    finally { running = false; }
  }
  const timer = setInterval(tick, 60000);
  timer.unref();
  server.once('close', () => clearInterval(timer));
  tick();
}

module.exports = { start, run };
