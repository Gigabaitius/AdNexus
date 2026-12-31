import { acceptanceTerms } from './acceptanceTerms.js';
import { proofWindow } from './proofWindow.js';
import auth from './authManager.js';
import { button, element } from './listing.js';

export function obligations(terms) {
  const box = element('div', null, 'obligations');
  const timing = element('p', proofWindow(terms.start_date, terms.end_date), 'proof-window');
  if (!terms.position_name) {
    box.append(timing);
    return box;
  }
  // A correction may be due after the first handoff. Only the server knows
  // whether the first version was on time. Hide a stale hint on local submit.
  const late = terms.delay === 'material_late' && !terms.access_lost &&
    terms.status === 'confirmed' && terms.settlement_status === 'open' && !terms.review_pending &&
    ['empty', 'draft', 'changes_requested'].includes(terms.creative_status);
  if (late) {
    const next = terms.role === 'publisher' ? 'Waiting for the advertiser to send the ad.' : 'Send the ad before placement starts.';
    box.append(element('p', 'Material deadline missed. ' + next +
      (terms.can_reschedule ? ' You can agree on new dates.' : ''), 'notes'));
  }
  if (terms.platform_url) box.append(element('p', 'Platform · ' + terms.platform_url));
  box.append(element('strong', terms.position_name),
    element('p', 'Advertiser sends materials by ' + terms.material_due + ' UTC · ' + terms.material_days + (terms.material_days === 1 ? ' day' : ' days') + ' before placement'),
    element('p', 'Publication proof · ' + terms.proof_method + (terms.allow_reference ? ' · Post ID or private proof also accepted' : ' · Public link required')),
    timing, acceptanceTerms(terms),
    element('p', 'Acceptance · ' + terms.acceptance),
    element('p', 'Response and report · ' + terms.response_days + ' days · Corrections · ' + terms.correction_days +
      ' days · Dispute and appeal · ' + terms.dispute_days + ' days'));
  return box;
}

export function nextStep(item) {
  if (item.availability?.conflicts.length) {
    return element('p', 'Review the changed conditions before ' + item.negotiate_until + ' UTC.', 'notes');
  }
  if (item.close_reason) return element('p', 'Closed without booking · ' + item.close_reason, 'notes');
  if (!['pending','accepted'].includes(item.status)) return document.createDocumentFragment();
  const offer = item.proposal;
  const end = item.negotiate_until + ' UTC';
  let action;
  if (item.status === 'pending') action = 'Publisher reviews this request';
  else if (!offer) action = 'Advertiser proposes dates and terms';
  else {
    const respondent = offer.mine ? 'The other party' : 'You';
    if (!offer.expired) {
      return element('p', respondent + ' can confirm or revise by ' + offer.valid_until +
        ' UTC. After that the offer expires. Negotiations close after ' + end + '.', 'notes');
    }
    action = 'Offer expired. ' + respondent + ' can propose new dates';
  }
  return element('p', action + ' by ' + end + '. After that negotiations close without a booking.', 'notes');
}

// Keep the same ID if delivery succeeded but the response was lost.
function messageId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (b, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + b.toString(16).padStart(2, '0')).join('');
}

function editor(caption, label, maxLength, submit) {
  const panel = element('div', null, 'discussion');
  const input = element('textarea');
  input.maxLength = maxLength;
  input.rows = 2;
  const field = element('label', caption);
  field.append(input);
  const status = element('p', null, 'error');
  status.setAttribute('role', 'status');
  const send = button(label, async () => {
    const text = input.value.trim();
    if (!text) {
      status.textContent = 'Enter a message or reason.';
      return input.focus();
    }
    send.disabled = input.disabled = true;
    status.textContent = '';
    try {
      await submit(text);
      input.value = '';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      send.disabled = input.disabled = false;
    }
  });
  panel.append(field, status, send);
  return panel;
}

export function discussion(item, reload, draft = {}) {
  const form = editor('Private message to the other party', 'Send message', 1500, async body => {
    if (draft.pending?.body !== body) draft.pending = { body, client_id: messageId() };
    await auth.fetch('/api/campaigns/requests/' + item.id + '/messages',
      { method: 'POST', body: JSON.stringify(draft.pending) });
    draft.pending = null;
    draft.text = '';
    await reload();
  });
  const input = form.querySelector('textarea');
  input.value = draft.text || '';
  input.addEventListener('input', () => { draft.text = input.value; });
  return form;
}

export function closePanel(item, refresh) {
  const panel = element('details', null, 'negotiation-close');
  panel.append(element('summary', 'End negotiations'),
    element('p', 'Both parties will see the reason. No booking will be made. This action is final.'),
    editor('Reason for closing', 'Close without booking', 500, async reason => {
      await auth.fetch('/api/campaigns/requests/' + item.id + '/close', { method: 'POST',
        body: JSON.stringify({ proposal_id: item.proposal?.id ?? null, reason }) });
      await refresh();
    }));
  return panel;
}
