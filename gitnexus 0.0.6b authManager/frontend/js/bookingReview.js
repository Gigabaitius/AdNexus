import auth from './authManager.js';
import { button, element } from './listing.js';

export function timestamp(date) {
  const value = new Date(date).toLocaleString(undefined,
    { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
  const time = element('time', value + ' UTC');
  time.dateTime = date;
  return time;
}

export function field(form, label, type, attributes) {
  const container = element('label', label);
  const input = element(type);
  Object.assign(input, attributes);
  container.append(input);
  form.append(container);
  return input;
}

export function appendDecision(card, entry) {
  if (entry.note) card.append(element('p', entry.note));
  if (entry.reviewed_at) {
    const reviewed = element('div', null, 'row publication-decision');
    const decision = entry.status === 'confirmed' ? 'Confirmed' : 'Corrections requested';
    reviewed.append(element('strong', 'Advertiser · ' + decision), timestamp(entry.reviewed_at));
    card.append(reviewed);
    if (entry.comment) card.append(element('p', entry.comment, 'publication-comment'));
  }
}

function reviewForm(entry, send, kind) {
  const form = element('form');
  const comment = field(form, 'Advertiser comment', 'textarea', { rows: 3, maxLength: 1000,
    placeholder: 'Required when requesting corrections' });
  const actions = element('div', null, 'listing-actions');
  const confirm = element('button', 'Confirm ' + kind, 'primary');
  actions.append(element('button', 'Request corrections', 'secondary'), confirm);
  form.append(actions);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const approved = event.submitter === confirm;
    if (!approved && !comment.value.trim()) {
      comment.setCustomValidity('Explain what the publisher needs to correct.');
      comment.reportValidity();
      comment.setCustomValidity('');
      return;
    }
    const notice = kind === 'report' ? 'Report confirmed' : 'Publication confirmed';
    send('/review', { submission_id: entry.id, decision: approved ? 'confirmed' : 'changes_requested',
      comment: comment.value }, approved ? notice : 'Corrections requested');
  });
  return form;
}

function history(result, url, submission) {
  const panel = element('details', null, 'publication-history');
  const entries = element('div');
  const append = rows => entries.append(...rows.map(row => submission(row, result)));
  let page = 1;
  const more = button('Earlier submissions', async () => {
    more.disabled = true;
    try {
      const next = await auth.fetch(url + '?page=' + (page + 1));
      append(next.data);
      more.hidden = ++page >= next.pagination.totalPages;
    } catch (error) {
      if (error.status === 401) return location.replace('login.html');
      more.textContent = 'Retry earlier submissions';
    } finally {
      more.disabled = false;
    }
  });
  more.hidden = result.pagination.totalPages <= 1;
  panel.append(element('summary', 'Previous submissions'), entries, more);
  append(result.data.slice(1));
  return panel;
}

export function reviewPanel(item, direct, onChange, options) {
  const { kind, title, labels, submission, render } = options;
  const statusKey = kind + '_status';
  const url = '/api/campaigns/bookings/' + item.id + '/' + kind;
  const panel = element('details', null, kind);
  const summary = element('summary');
  const badge = element('span');
  const content = element('div');
  const message = element('p');
  message.setAttribute('role', 'status');
  summary.append(element('strong', title), badge);
  panel.append(summary, content, message);
  let loaded = false;
  let busy = false;
  let generation = 0;

  function setState(value) {
    badge.className = 'ad-state ' + value;
    badge.textContent = labels[value];
  }

  function report(text, failed = false) {
    message.classList.toggle('error', failed);
    message.textContent = text;
    if (failed) message.scrollIntoView({ block: 'nearest' });
  }

  async function send(suffix, body, notice) {
    if (busy) return;
    busy = true;
    const controls = content.querySelectorAll(':enabled');
    controls.forEach(node => { node.disabled = true; });
    report('Saving…');
    try {
      await auth.fetch(url + suffix, { method: 'POST', body: JSON.stringify(body) });
      await reload(notice);
    } catch (error) {
      if (error.status === 401) return location.replace('login.html');
      report(error.message, true);
    } finally {
      controls.forEach(node => { node.disabled = false; });
      busy = false;
    }
  }

  async function reload(notice = '') {
    loaded = true;
    const version = ++generation;
    report('Loading…');
    content.replaceChildren();
    try {
      const result = await auth.fetch(url);
      if (version !== generation) return;
      const state = result[statusKey];
      setState(state);
      const current = result.data[0];
      render(content, result, send);
      if (result.role === 'advertiser' && state === 'submitted') content.append(reviewForm(current, send, kind));
      if (result.pagination.total > 1) content.append(history(result, url, submission));
      report(notice);
      if (state !== item[statusKey]) {
        item[statusKey] = state;
        onChange(state, notice);
      }
    } catch (error) {
      if (version !== generation) return;
      if (error.status === 401) return location.replace('login.html');
      loaded = false;
      report(error.message + ' Reopen ' + title + ' to retry.', true);
    }
  }

  setState(item[statusKey]);
  panel.addEventListener('toggle', () => { if (panel.open && !loaded) reload(); });
  panel.open = direct && ['submitted', 'changes_requested', 'confirmed'].includes(item[statusKey]);
  return { panel, reload };
}
