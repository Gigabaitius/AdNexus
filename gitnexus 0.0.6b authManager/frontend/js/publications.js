import auth from './authManager.js';
import { button, element } from './listing.js';

const labels = {
  awaiting_ad: 'Awaiting ad approval', scheduled: 'Awaiting start', ready: 'Ready for link',
  submitted: 'Awaiting review', changes_requested: 'Corrections requested', confirmed: 'Confirmed',
  paused: 'Change pending', unavailable: 'Unavailable', closed: 'Window closed'
};

function guidance(result) {
  const publisher = result.role === 'publisher';
  const hints = {
    awaiting_ad: 'The publisher must approve an ad in Ad creative before the booking starts.',
    scheduled: 'The publisher can send a link from ' + result.start_date + ' through ' + result.end_date + ' (UTC).',
    ready: publisher ? 'Publish the approved ad on your platform, then share a direct link to the post.'
      : 'Waiting for the publisher to send a link to the live ad.',
    submitted: publisher ? 'The advertiser will review your link.'
      : 'Compare the live post with the approved ad in Ad creative before confirming.',
    changes_requested: publisher ? 'Correct the placement and resend the link. Previous submissions stay in the history.'
      : 'Waiting for the publisher to make the requested corrections.',
    confirmed: 'The advertiser confirmed this placement. No payment was made.',
    paused: 'Resolve the booking change before reporting publication.',
    unavailable: 'Publication is unavailable for this booking or platform.',
    closed: 'The booking started without an approved ad or ended without a submission.'
  };
  return hints[result.publication_status];
}

function timestamp(date) {
  const value = new Date(date).toLocaleString(undefined,
    { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
  const time = element('time', value + ' UTC');
  time.dateTime = date;
  return time;
}

function submission(entry, platform) {
  const card = element('div', null, 'publication-entry');
  const sent = element('div', null, 'row');
  sent.append(element('strong', 'Publisher · Ad version ' + entry.creative_version), timestamp(entry.submitted_at));
  card.append(sent);
  const link = element('a', entry.publication_url);
  link.target = '_blank';
  link.rel = 'noopener noreferrer nofollow';
  link.href = entry.publication_url;
  card.append(link);
  let host;
  try { host = new URL(platform).hostname; } catch { /* Older platforms may have no valid URL. */ }
  if (host && host !== link.hostname) {
    card.append(element('p', 'This link opens ' + link.hostname + '. The booked platform uses ' + host + '.', 'host-warning'));
  }
  if (entry.note) card.append(element('p', entry.note));
  if (entry.reviewed_at) {
    const reviewed = element('div', null, 'row publication-decision');
    reviewed.append(element('strong', 'Advertiser · ' + labels[entry.status]), timestamp(entry.reviewed_at));
    card.append(reviewed);
    if (entry.comment) card.append(element('p', entry.comment, 'publication-comment'));
  }
  return card;
}

function field(form, label, type, attributes) {
  const container = element('label', label);
  const input = element(type);
  Object.assign(input, attributes);
  container.append(input);
  form.append(container);
  return input;
}

function linkForm(result, send) {
  const form = element('form');
  const previous = result.data[0];
  const url = field(form, 'Publication URL', 'input', { type: 'url', required: true, maxLength: 2048,
    placeholder: 'https://example.com/post', value: previous?.publication_url || '' });
  const note = field(form, 'Publisher note (optional)', 'textarea', { rows: 2, maxLength: 500 });
  const actions = element('div', null, 'listing-actions');
  actions.append(element('button', previous ? 'Resubmit link' : 'Send publication link', 'primary'));
  form.append(actions);
  form.addEventListener('submit', event => {
    event.preventDefault();
    send('', { previous_id: previous?.id ?? null, creative_version: result.creative_version,
      publication_url: url.value, note: note.value }, 'Link sent to the advertiser');
  });
  return form;
}

function reviewForm(entry, send) {
  const form = element('form');
  const comment = field(form, 'Advertiser comment', 'textarea', { rows: 3, maxLength: 1000,
    placeholder: 'Required when requesting corrections' });
  const actions = element('div', null, 'listing-actions');
  const confirm = element('button', 'Confirm publication', 'primary');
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
    send('/review', { submission_id: entry.id, decision: approved ? 'confirmed' : 'changes_requested',
      comment: comment.value }, approved ? 'Publication confirmed' : 'Corrections requested');
  });
  return form;
}

function history(result, url) {
  const panel = element('details', null, 'publication-history');
  const entries = element('div');
  const append = rows => entries.append(...rows.map(row => submission(row, result.platform_url)));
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

export function publicationPanel(item, direct, onChange) {
  const url = '/api/campaigns/bookings/' + item.id + '/publication';
  const panel = element('details', null, 'publication');
  const summary = element('summary');
  const badge = element('span');
  const content = element('div');
  const message = element('p');
  message.setAttribute('role', 'status');
  summary.append(element('strong', 'Publication'), badge);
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
      const state = result.publication_status;
      setState(state);
      const current = result.data[0];
      if (result.creative_version && !current) {
        content.append(element('h4', 'Approved ad · Version ' + result.creative_version, 'ad-version'));
      }
      content.append(element('p', guidance(result)));
      if (current) content.append(submission(current, result.platform_url));
      if (result.role === 'publisher' && ['ready', 'changes_requested'].includes(state)) {
        content.append(linkForm(result, send));
      }
      if (result.role === 'advertiser' && state === 'submitted') content.append(reviewForm(current, send));
      if (result.pagination.total > 1) content.append(history(result, url));
      report(notice);
      if (state !== item.publication_status) onChange(state, notice);
    } catch (error) {
      if (version !== generation) return;
      if (error.status === 401) return location.replace('login.html');
      loaded = false;
      report(error.message + ' Reopen Publication to retry.', true);
    }
  }

  setState(item.publication_status);
  panel.addEventListener('toggle', () => { if (panel.open && !loaded) reload(); });
  panel.open = direct && ['submitted', 'changes_requested', 'confirmed'].includes(item.publication_status);
  return { panel, reload };
}
