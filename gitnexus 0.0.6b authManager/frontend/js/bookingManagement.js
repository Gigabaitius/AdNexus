import { setupReliability } from './reliability.js';
import { feedbackPanel } from './reputation.js';
import { bookingRecovery } from './bookingRecovery.js';
import { settlementPanel, deadlineNotice } from './settlement.js';
import { executionPanel } from './execution.js';
import { reportPage } from './adPageReviews.js';
import { objectSummary } from './adObjects.js';
import { obligations } from './negotiation.js';
import auth from './authManager.js';
import { button, element, paginate } from './listing.js';
import { calendar } from './calendar.js';
import { creativePanel } from './creatives.js';
import { reportPanel } from './reports.js';
import { publicationPanel } from './publications.js';
import { historyPanel } from './placementHistory.js';

const byId = id => document.getElementById(id);
const base = '/api/campaigns/bookings';
const dates = row => row.start_date + ' — ' + row.end_date;
const units = { cpm: 'impressions', cpc: 'clicks', cpa: 'actions' };
const labels = { confirmed: 'Confirmed', pending: 'Change pending', ongoing: 'In progress',
  past: 'Past', cancelled: 'Cancelled', failed: 'Not fulfilled' };

function field(text, control) {
  const label = element('label', text);
  label.append(control);
  return label;
}

function changeForm(item, send) {
  const panel = element('details', null, 'change-form');
  const form = element('form');
  const kind = element('select');
  if (item.can_reschedule) kind.add(new Option('Reschedule', 'reschedule'));
  kind.add(new Option('Cancel booking', 'cancel'));
  const dateFields = element('div', null, 'fields');
  const start = element('input');
  const end = element('input');
  const offset = (item.duration - 1) * 86400000;
  Object.assign(start, { type: 'date', min: item.move_from, max: new Date(Date.parse(item.last) - offset).toISOString().slice(0, 10), required: true });
  Object.assign(end, { type: 'date', readOnly: true });

  function preview() {
    end.value = start.value ? new Date(start.valueAsNumber + offset).toISOString().slice(0, 10) : '';
    start.setCustomValidity(start.value === item.start_date ? 'Choose a different start date.' : '');
  }

  start.addEventListener('input', preview);
  const pick = day => { start.value = day; preview(); };
  const picker = calendar(null, { bookingId: item.id, start: item.move_from, end: item.last, pick, range: { start, end } });
  dateFields.append(field('New start date', start), field('New end date', end));
  const note = element('textarea');
  note.maxLength = 500;
  note.rows = 2;
  const hint = element('p');
  const submit = element('button', null, 'primary');
  const actions = element('div', null, 'listing-actions');
  actions.append(submit);

  function update() {
    const cancel = kind.value === 'cancel';
    dateFields.hidden = picker.hidden = start.disabled = cancel;
    submit.textContent = cancel ? 'Request cancellation' : 'Request reschedule';
    hint.textContent = cancel
      ? 'Dates and budget are released only after approval.'
      : 'Duration, volume and price stay the same. Your current dates stay reserved until approval.';
  }

  kind.addEventListener('change', update);
  form.append(field('Change type', kind), hint, picker, dateFields, field('Note (optional)', note), actions);
  form.addEventListener('submit', event => {
    event.preventDefault();
    send('changes', { previous_id: item.latest_id, kind: kind.value, note: note.value,
      start_date: start.disabled ? undefined : start.value });
  });
  update();
  panel.append(element('summary', 'Request a change'), form);
  return panel;
}

function durationConflict(item) {
  if (item.duration < item.move_min_days) return 'The platform now requires at least ' + item.move_min_days + ' days.';
  if (item.duration > item.move_max_days) return 'The platform now allows at most ' + item.move_max_days +
    (item.move_max_days === 1 ? ' day.' : ' days.');
  return '';
}

function pendingPanel(item, send) {
  const panel = element('div', null, 'pending-change');
  const change = item.pending;
  const cancel = change.kind === 'cancel';
  const title = cancel ? 'Cancel booking' : 'Move to ' + dates(change);
  panel.append(element('strong', title));
  if (change.note) panel.append(element('p', change.note, 'notes'));
  const blocked = {
    platform_unavailable: 'Rescheduling is unavailable while the platform is closed to new orders.',
    duration: durationConflict(item),
    too_late: 'The proposed start no longer allows enough time for the agreed preparation period.',
    dates_unavailable: 'The proposed dates are no longer available.'
  }[change.blocked_reason];
  if (blocked) {
    panel.append(element('p', blocked + ' The original dates and budget remain reserved. ' +
      (change.mine ? 'Withdraw this request to propose another change.' : 'Decline this request to allow another change.'), 'notes'));
  } else if (change.due_on) {
    panel.append(element('p', (change.mine ? 'Response requested by ' : 'Respond by ') + change.due_on + ' UTC.'));
  }
  const actions = element('div', null, 'listing-actions');
  const answer = decision => send('decision', { decision, change_id: change.id });
  if (change.mine) {
    if (!blocked) panel.append(element('p', 'Waiting for the other party. Your current dates remain reserved.'));
    actions.append(button('Withdraw change', () => answer('withdrawn')));
  } else {
    if (!blocked) panel.append(element('p', cancel ? 'Approval releases the dates and restores the campaign budget.'
      : 'Approval replaces the original dates. The price stays the same.'));
    actions.append(button('Decline change', () => answer('declined')));
    if (!blocked) actions.append(button(cancel ? 'Approve cancellation' : 'Approve reschedule', () => answer('approved'),
        cancel ? 'secondary danger' : 'primary'));
  }
  panel.append(actions);
  return panel;
}

function card(item, refresh, params, target) {
  const article = element('article', null, 'listing reservation');
  const recover = bookingRecovery(article, item.id, (current, section) =>
    card(current, refresh, params, section));
  const top = element('div', null, 'row');
  top.append(element('h3', item.title), element('span', labels[item.status], 'badge ' + item.status));
  const facts = [item.platform_name, item.ad_format];
  if (item.volume) facts.push(item.volume + ' ' + units[item.metric ?? item.pricing_model]);
  const summary = element('div', null, 'row reserved-terms');
  summary.append(element('strong', dates(item)), element('strong', item.agreed_price + ' ' + item.currency));
  article.append(element('div', 'Booking #' + item.id + ' · ' + item.role, 'booking-ref'), top,
    element('p', facts.join(' · ')), summary);
  let terms = obligations(item);
  article.append(terms);
  const proof = item.platform_proof;
  const control = proof?.method === 'dns_record' ? 'DNS TXT' : 'manual public code review';
  const proofStatus = proof?.status === 'verified' && proof.valid_until
    ? 'verified by ' + control + ' until ' + new Date(proof.valid_until).toUTCString()
    : ({ lost: 'access lost', changed: 'listing changed', expired: 'verification expired',
      pending: 'verification pending' }[proof?.status] || 'access unverified');
  article.append(element('p', 'Platform access · ' + (item.platform_url || 'original address unavailable') +
    ' · ' + proofStatus, 'notes'));
  const deadline = element('p', null, 'notes booking-deadline');
  deadline.setAttribute('role', 'status');
  function showDeadline(current) {
    deadline.textContent = deadlineNotice(current);
    deadline.hidden = !deadline.textContent;
  }
  showDeadline(item);
  article.append(deadline);
  if (item.ad_object) article.append(objectSummary(item.ad_object, true));
  if (item.can_report_page) article.append(reportPage(item.request_id, item.ad_object.version, refresh));
  if (item.settlement_status === 'open' && !item.review_pending) {
    if (item.latest_change_status === 'expired') {
      article.append(element('p','Change expired at placement start. The original dates and price apply.','notes'));
    }
    if (item.access_lost) {
      const owner = item.role === 'publisher';
      const notice = element('div',null,'notes access-loss');
      notice.append(element('strong','Publisher reported loss of access.'));
      if (['submitted','confirmed'].includes(item.publication_status)) {
        notice.append(element('p','Existing evidence and reports remain available for review.'));
      } else {
        notice.append(element('p', 'Ad work and new publication evidence are paused. The full amount stays reserved. ' +
          (item.editable ? 'You can agree on cancellation or open a dispute.' : 'Use Settlement and disputes to request review.')));
      }
      if (owner) {
        const link = element('a','Verify restored access in Platforms');
        link.href = '#platforms';
        notice.append(link,element('p','A new public code and independent review are required.'));
      }
      article.append(notice);
    } else if (item.editable && !item.pending && !item.can_reschedule) {
      article.append(element('p', item.published
        ? (durationConflict(item) || 'No other dates fit the campaign and preparation period.') + ' You can agree on cancellation.'
        : 'Rescheduling unavailable while new orders are closed. You can agree on cancellation.'));
    }
    if (item.editable && !item.pending && item.delay && ['ongoing','past'].includes(item.status) && !item.access_lost) {
      article.append(element('p','No approved ad at placement start. ' +
        (item.can_reschedule ? 'Agree on new dates or cancellation. ' : '') +
        'The full amount stays reserved. Resolve by ' + item.settlement_due + ' UTC or await independent review.','notes'));
    }
  }
  if (item.budget_remaining != null) {
    article.append(element('p', 'Remaining budget ' + item.budget_remaining + ' ' + item.currency, 'budget'));
  }
  const message = element('p', null, 'error');
  message.setAttribute('role', 'status');
  let busy = false;

  async function send(action, body) {
    if (busy) return;
    busy = true;
    const controls = article.querySelectorAll(':enabled');
    controls.forEach(control => { control.disabled = true; });
    message.textContent = '';
    try {
      await auth.fetch(base + '/' + item.id + '/' + action, { method: 'POST', body: JSON.stringify(body) });
      await refresh(action === 'changes' ? 'Change requested' : 'Change ' + body.decision);
    } catch (error) {
      if (!await recover(error, 'change')) message.textContent = error.message;
    } finally {
      controls.forEach(control => { control.disabled = false; });
      busy = false;
    }
  }

  if (item.pending) article.append(pendingPanel(item, send));
  else if (item.editable) article.append(changeForm(item, send));
  if (target === 'change' && item.editable && !item.pending) article.querySelector('.change-form').open = true;
  const execution = executionPanel(item, target === 'execution', refresh, false, recover);
  article.append(execution);
  const settlement = settlementPanel(item, refresh, false, recover);
  if (target === 'settlement' || item.review_pending ||
      ((target || params.has('id')) && ['appealable','disputed','appeal'].includes(item.settlement_status))) {
    settlement.panel.open = true;
  }
  const direct = params.has('id') && !target;
  const reviewingReport = ['submitted', 'changes_requested', 'confirmed'].includes(item.report_status);
  const report = reportPanel(item, direct, (state, notice, current) => {
    showDeadline(current);
    if (state === 'confirmed') return refresh(notice);
    if (params.has('report') && params.get('report') !== state) refresh(notice);
  }, recover);
  const publication = publicationPanel(item, direct && !reviewingReport, (state, notice, current) => {
    showDeadline(current);
    if (params.has('publication') && params.get('publication') !== state) return refresh(notice);
    if (state === 'confirmed') report.reload();
  }, recover);
  const creative = creativePanel(item, state => {
    item.creative_status = state;
    const updated = obligations(item);
    terms.replaceWith(updated);
    terms = updated;
    if (state === 'approved') publication.reload();
  }, recover);
  const panels = { creative, publication: publication.panel, report: report.panel };
  if (panels[target]) panels[target].open = true;
  article.append(message, creative, publication.panel, report.panel, settlement.panel,
    historyPanel(item.request_id));
  if (item.feedback_enabled) article.append(feedbackPanel(item.id));
  return article;
}

export function setupBookings() {
  const history = setupReliability();
  const list = byId('booking-list');
  const search = byId('booking-search');
  const summary = search.querySelector('summary');
  const compact = window.matchMedia('(max-width: 570px)');
  const filters = byId('booking-filters');
  const status = byId('booking-status');
  let params = new URLSearchParams();
  let generation = 0;
  let target;
  let page = 1;

  async function load(number = 1, notice = '') {
    const version = ++generation;
    const query = new URLSearchParams(params);
    query.set('page', number);
    status.classList.remove('error');
    status.textContent = 'Loading…';
    list.replaceChildren();
    try {
      const result = await auth.fetch(base + '?' + query);
      if (version !== generation) return;
      if (!result.data.length && number > 1) return load(number - 1, notice);
      page = number;
      const refresh = text => { if (version === generation) return load(page, text); };
      list.append(...result.data.map(row => card(row, refresh, params, target)));
      if (target && !byId('bookings').hidden) {
        const panel = list.querySelector(target === 'change' ? '.pending-change, .change-form' : '.' + target);
        if (panel) {
          panel.tabIndex = -1;
          panel.focus({ preventScroll: true });
          panel.scrollIntoView({ block: 'start' });
        }
      }
      if (!result.data.length) list.append(element('p', 'No bookings found.', 'empty'));
      paginate(list, result.pagination, load);
      status.textContent = notice;
    } catch (error) {
      if (error.status === 401) return location.replace('login.html');
      if (version !== generation) return;
      status.classList.add('error');
      status.textContent = error.message;
    }
  }

  byId('refresh-bookings').addEventListener('click', () => {
    if (byId('reliability-history').open) byId('reliability-refresh').click();
    load(page);
  });
  filters.addEventListener('submit', event => {
    event.preventDefault();
    params = new URLSearchParams([...new FormData(filters)].filter(([, value]) => value));
    summary.textContent = params.size ? 'Filter bookings (' + params.size + ' active)' : 'Filter bookings';
    if (compact.matches) search.open = false;
    load();
  });
  filters.addEventListener('reset', () => {
    params = new URLSearchParams();
    summary.textContent = 'Filter bookings';
    if (compact.matches) search.open = false;
    load();
  });
  return (id, section) => {
    history(id);
    target = section;
    search.hidden = Boolean(id);
    search.open = !id && !compact.matches;
    byId('all-bookings').hidden = !id;
    if (id) {
      params = new URLSearchParams({ id });
      load();
    } else filters.reset();
  };
}
