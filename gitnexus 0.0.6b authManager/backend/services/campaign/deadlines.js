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
  change_cancel: 'Respond to the cancellation request',
  change_reschedule: 'Review the proposed dates before the move deadline',
  change_recover: 'Agree on new dates or cancellation before independent review',
  change_cancel_only: 'Review cancellation options before independent review',
  change_access: 'Review the booking after loss of platform access',
  change_decline: 'Review a date change that cannot be approved',
  change_withdraw: 'Review your blocked date change',
  publication_access: 'Review the placement after loss of platform access',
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
  publication_submit: 'Submit publication evidence before the booking ends',
  settlement_appeal: 'Review the placement decision'
};

// Take only task keys, never a batch of potentially stale addresses. The
// dashboard can change while another participant's mail is in flight.
async function sendReminders() {
  const size = 50;
  const { last } = await database.get('SELECT max(id) AS last FROM placement_requests');
  if (!last) return;
  let cursor = ['-infinity', 0, 0];
  for (;;) {
    const rows = await database.all(`SELECT d.request_id, d.user_id, d.action, d.revision,
        to_char(d.due_on, 'YYYY-MM-DD') AS due
      FROM (${reminders}) d
      LEFT JOIN placement_reminders m USING (request_id, user_id, action, revision, due_on)
      WHERE m.sent_at IS NULL AND (m.retry_at IS NULL OR m.retry_at <= now())
        AND (d.due_on, d.request_id, d.user_id) > ($1::date, $2::int, $3::int)
        AND d.request_id <= $4
      ORDER BY d.due_on, d.request_id, d.user_id LIMIT $5`, [...cursor, last, size]);
    for (const task of rows) await sendReminder(task);
    if (rows.length < size) return;
    const tail = rows.at(-1);
    cursor = [tail.due, tail.request_id, tail.user_id];
  }
}

// Re-read the current action and verified address as part of the claim. Two
// workers can see the same page, but only one can acquire each five-minute lease.
async function sendReminder(task) {
  const key = [task.request_id, task.user_id, task.action, task.revision, task.due];
  const row = await database.get(`WITH next AS (
    SELECT d.* FROM (${reminders}) d
    WHERE d.request_id=$1 AND d.user_id=$2 AND d.action=$3 AND d.revision=$4 AND d.due_on=$5
  ), claimed AS (
    INSERT INTO placement_reminders AS m (request_id, user_id, action, revision, due_on, retry_at)
      SELECT request_id, user_id, action, revision, due_on, now() + interval '5 minutes' FROM next
    ON CONFLICT (request_id, user_id, action, revision, due_on) DO UPDATE SET retry_at = excluded.retry_at
      WHERE m.sent_at IS NULL AND m.retry_at <= now()
    RETURNING retry_at::text AS lease
  ) SELECT next.email, next.booking_id, next.role, next.proof_window, claimed.lease FROM next CROSS JOIN claimed`, key);
  if (!row) return;
  let link = row.booking_id ? 'bookings/' + row.booking_id :
    (row.role === 'advertiser' ? 'requests-sent/' : 'requests/') + task.request_id;
  let timing;
  if (task.action === 'settlement_appeal') {
    link += '/settlement';
    timing = 'An appeal is optional. Last day to appeal: ' + task.due + ' UTC.';
  } else if (row.proof_window) {
    link += '/publication';
    const { on_time_by, submit_until } = row.proof_window;
    if (task.due === on_time_by) {
      timing = 'For the on-time measure, submit evidence by the end of ' + on_time_by + ' UTC. Only the accepted version counts.';
      if (submit_until !== on_time_by) timing += ' Last day to submit: ' + submit_until + ' UTC.';
    }
  }
  try {
    await mail.deadline(row.email, subjects[task.action], task.due, link, key, timing);
  } catch {
    logger.warn('Placement deadline email unavailable', { requestId: task.request_id });
    return;
  }

  // SMTP accepted the message. Retry just the receipt on a lost DB connection.
  // Keep the full timestamp precision so a late worker cannot overwrite a newer lease.
  const record = () => database.run(`UPDATE placement_reminders SET sent_at = now()
    WHERE request_id=$1 AND user_id=$2 AND action=$3 AND revision=$4 AND due_on=$5
      AND retry_at=$6 AND sent_at IS NULL`, [...key, row.lease]);
  try { await record(); }
  catch (error) {
    logger.warn('Retrying deadline receipt', { requestId: task.request_id, code: error.code });
    await record();
  }
}

// A slow SMTP relay must not hold up the next minute's decisions. Each server
// has one sweep and one delivery loop at most. Other servers share the DB leases.
async function run(state = {}) {
  if (state.checking) return;
  state.checking = true;
  try {
    await require('./campaignLifecycle').expire();
    await expire();
    await require('./execution').sweep();
    await require('./settlement').sweep();
  } finally {
    state.checking = false;
  }
  if (state.sending || !['smtp', 'file'].includes(process.env.MAIL_MODE)) return;
  state.sending = true;
  try { await sendReminders(); }
  finally { state.sending = false; }
}

function start(server) {
  const state = {};
  async function tick() {
    try { await run(state); }
    catch (error) { logger.warn('Placement deadline check failed', { code: error.code }); }
  }
  const timer = setInterval(tick, 60000);
  timer.unref();
  server.once('close', () => clearInterval(timer));
  tick();
}

module.exports = { start, run };
