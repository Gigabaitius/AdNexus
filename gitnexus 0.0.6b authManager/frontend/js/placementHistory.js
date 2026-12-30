import { discussion, obligations } from './negotiation.js';
import auth from './authManager.js';
import { element, paginate } from './listing.js';

const labels = {
  closed: 'Negotiation closed', message: 'Message',
  requested: 'Placement requested', withdrawn: 'Request withdrawn', accepted: 'Request accepted',
  declined: 'Request declined', proposed: 'Terms proposed', booked: 'Booking confirmed',
  cancel_requested: 'Cancellation requested', cancel_withdrawn: 'Cancellation withdrawn',
  cancel_declined: 'Cancellation declined', cancel_approved: 'Booking cancelled',
  reschedule_requested: 'New dates proposed', reschedule_withdrawn: 'Date change withdrawn',
  reschedule_declined: 'Date change declined', reschedule_approved: 'Booking rescheduled'
};
const units = { cpm: 'impressions', cpc: 'clicks', cpa: 'actions' };

function entry(item) {
  const row = element('li');
  const actor = item.role === 'system' ? 'System' : item.mine ? 'You' : item.role === 'advertiser' ? 'Advertiser' : 'Publisher';
  const date = new Date(item.at);
  const time = element('time', date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }));
  time.dateTime = date.toISOString();
  row.append(element('strong', labels[item.event] + ' · ' + actor), time);
  const detail = item.details;
  if (!detail) return row;
  const dates = [];
  if (detail.original_start) dates.push(detail.original_start + ' — ' + detail.original_end);
  if (detail.start_date) dates.push(detail.start_date + ' — ' + detail.end_date);
  if (dates.length) row.append(element('p', dates.join(' → ')));
  if (item.event === 'proposed') {
    const amounts = [detail.agreed_price.toFixed(2) + ' ' + detail.currency];
    if (detail.volume) amounts.push(detail.volume + ' ' + units[detail.metric]);
    if (detail.agreed_price !== detail.calculated_total) {
      amounts.push('Calculated ' + detail.calculated_total.toFixed(2) + ' ' + detail.currency);
    }
    row.append(element('p', amounts.join(' · ')), obligations(detail));
    if (detail.valid_until) row.append(element('p', 'Offer valid through ' + detail.valid_until + ' UTC'));
  }
  if (detail.note) row.append(element('p', detail.note, 'notes'));
  return row;
}

export function historyPanel(requestId, item, draft = {}) {
  const panel = element('details', null, 'placement-history');
  const content = element('div');
  const summary = element('summary', 'Negotiation history');
  panel.append(summary);
  if (item?.discuss) {
    summary.textContent = 'Discussion and negotiation history · ' + item.message_count + ' messages';
    panel.append(discussion(item, () => {
      item.message_count++;
      summary.textContent = 'Discussion and negotiation history · ' + item.message_count + ' messages';
      return load();
    }, draft));
  } else if (draft.text) {
    const label = element('label', 'Unsent message · Discussion closed');
    const text = element('textarea');
    text.readOnly = true;
    text.value = draft.text;
    label.append(text);
    panel.append(label);
  }
  if (draft.text) panel.open = true;
  panel.append(content);
  let generation = 0;
  async function load(page = 1) {
    const current = ++generation;
    content.textContent = 'Loading…';
    try {
      const result = await auth.fetch('/api/campaigns/requests/' + requestId + '/history?page=' + page);
      if (current !== generation) return;
      const list = element('ol');
      list.append(...result.data.map(entry));
      content.replaceChildren(list);
      paginate(content, result.pagination, load);
    } catch (error) {
      if (error.status === 401) return location.replace('login.html');
      if (current === generation) content.textContent = error.message;
    }
  }
  panel.addEventListener('toggle', () => { if (panel.open) load(); });
  return panel;
}
