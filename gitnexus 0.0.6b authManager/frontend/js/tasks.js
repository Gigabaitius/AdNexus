import { proofWindow } from './proofWindow.js';
import auth from './authManager.js';
import { element, paginate } from './listing.js';

const byId = id => document.getElementById(id);
const labels = {
  request_review: 'Review placement request',
  terms_propose: 'Propose dates and price',
  terms_review: 'Review proposed terms',
  terms_revise: 'Suggest new dates',
  change_recover: 'Agree on new dates or cancellation',
  change_cancel_only: 'Review cancellation options',
  change_access: 'Review booking after loss of platform access',
  publication_access: 'Review placement after loss of platform access',
  change_decline: 'Review blocked date change',
  change_withdraw: 'Review your blocked date change',
  publication_check: 'Recheck live placement',
  publication_respond: 'Respond to placement problem',
  publication_missing: 'Review missing publication evidence',
  change_cancel: 'Review cancellation',
  change_reschedule: 'Review date change',
  creative_prepare: 'Prepare ad creative',
  creative_finish: 'Finish ad draft',
  creative_revise: 'Revise ad creative',
  creative_review: 'Review ad creative',
  publication_submit: 'Send publication link',
  publication_revise: 'Correct publication link',
  publication_review: 'Review publication',
  report_submit: 'Send performance report',
  report_revise: 'Revise performance report',
  report_review: 'Review performance report',
  settlement_appeal: 'Review decision · Appeal optional'
};

function deadline(date, today) {
  if (!date) return element('span', 'No deadline', 'task-date flexible');
  const days = (Date.parse(date) - Date.parse(today)) / 86400000;
  const text = days < 0 ? 'Overdue · ' + date : days === 0 ? 'Due today' : days === 1 ? 'Due tomorrow' :
    new Date(date).toLocaleDateString('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
  const time = element('time', text, 'task-date' + (days < 2 ? ' soon' : ''));
  time.dateTime = date;
  time.title = date + ' UTC';
  return time;
}

function task(item, today) {
  const entry = element('li');
  const link = element('a', null, 'task-link');
  const buyer = item.role === 'advertiser';
  const folder = buyer ? '#requests-sent/' : '#requests/';
  const stage = item.action === 'publication_access' ? 'settlement' :
    ['publication_respond', 'publication_missing', 'publication_check'].includes(item.action) ? 'execution' : item.stage;
  link.href = item.booking_id ? '#bookings/' + item.booking_id + '/' + stage : folder + item.request_id;
  const ref = item.booking_id ? 'Booking #' + item.booking_id : 'Request #' + item.request_id;
  const meta = element('span', null, 'task-meta');
  meta.append(element('span', buyer ? 'Advertiser' : 'Publisher', item.role), document.createTextNode(ref));
  const placement = element('span', item.title + ' · ' + item.platform_name, 'task-placement');
  const proof = item.proof_window;
  const note = proof ? proofWindow(proof.on_time_by, proof.submit_until) :
    item.action === 'settlement_appeal' ? 'Last day to appeal · ' + item.due_on + ' UTC' : '';
  if (note) placement.append(element('span', note, 'task-timing'));
  link.append(meta, element('strong', labels[item.action]), placement, deadline(item.due_on, today));
  entry.append(link);
  return entry;
}

export function setupTasks() {
  const list = byId('task-list');
  const stage = byId('task-stage');
  const status = byId('task-status');
  const roles = [...byId('task-roles').querySelectorAll('button')];
  let role = 'all';
  let page = 1;
  let generation = 0;

  async function load(number = 1) {
    const version = ++generation;
    const query = new URLSearchParams({ page: number });
    if (role !== 'all') query.set('role', role);
    if (stage.value) query.set('stage', stage.value);
    status.classList.remove('error');
    status.textContent = 'Loading…';
    list.replaceChildren();
    for (const button of roles) {
      button.setAttribute('aria-pressed', String(role === button.dataset.role));
      button.querySelector('span').textContent = '';
    }
    try {
      const result = await auth.fetch('/api/campaigns/tasks?' + query);
      if (version !== generation) return;
      if (number > 1 && !result.data.length) return load(result.pagination.totalPages || 1);
      page = number;
      for (const button of roles) {
        button.querySelector('span').textContent = String(result.counts[button.dataset.role]);
      }
      if (result.data.length) {
        const rows = element('ul');
        rows.append(...result.data.map(item => task(item, result.today)));
        list.append(rows);
        paginate(list, result.pagination, load);
      } else {
        const filtered = stage.value || role !== 'all';
        list.append(element('p', filtered ? 'No tasks match these filters.' : 'You’re all caught up.', 'empty'));
      }
      status.textContent = '';
    } catch (error) {
      if (version !== generation) return;
      if (error.status === 401) return location.replace('login.html');
      status.classList.add('error');
      status.textContent = 'Unable to load tasks. Select Refresh to try again.';
    }
  }

  for (const button of roles) button.addEventListener('click', () => {
    role = button.dataset.role;
    load();
  });
  stage.addEventListener('change', () => load());
  byId('refresh-tasks').addEventListener('click', () => load(page));
  return () => load(page);
}
