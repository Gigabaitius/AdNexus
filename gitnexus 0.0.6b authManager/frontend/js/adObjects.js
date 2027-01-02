import { domainPanel, describeDomain } from './adDomain.js';
import auth from './authManager.js';
import { button, element, paginate } from './listing.js';

const base = '/api/campaigns/objects/';
const post = (path, data) => auth.fetch(base + path, { method: 'POST', body: JSON.stringify(data) });
const byId = id => document.getElementById(id);
const labels = { approved: 'Approved', pending: 'Awaiting review', unavailable: 'Page unavailable',
  changes_requested: 'Changes requested' };

const alerts = {
  pending: 'Page change reported. New placements are paused until review.',
  changed_offer: 'The page no longer matches the approved offer. A new approved version is required.',
  redirect: 'The approved address now redirects. A new approved version is required.'
};

export function objectSummary(item, booked = false) {
  const box = element('div', null, 'object-summary');
  if (!item) return box;
  const link = element('a', item.destination);
  if (!item.page_review) link.href = item.destination;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  box.append(element('strong', item.name + ' · ' + item.kind + ' · v' + item.version),
    element('p', item.offer), link,
    element('p', (item.represented_by === 'client' ? 'Representing client ' : 'Advertiser ') + item.principal));
  if (item.reviewed_at && (!item.status || item.status === 'approved')) {
    box.append(element('p', 'Page and offer checked · ' + new Date(item.reviewed_at).toLocaleString(), 'owner-verified'),
      element('p', item.represented_by === 'client' ? 'Authority to represent this client checked.' : 'Advertiser acting on its own behalf.'),
      element('p', 'Review does not guarantee product availability or delivery.', 'notes'));
  }
  if (item.checks) {
    const { domain, page, offer, authority } = item.checks;
    const details = element('details');
    const result = check => (check.confirmed ? 'confirmed' : 'not confirmed') + ' · ' + new Date(check.checked_at).toUTCString();
    const source = authority.source === 'private_evidence' ? 'private evidence' : 'self-declaration';
    details.append(element('summary', 'Checks at review · v' + item.version),
      element('p', 'Domain at review · ' + new Date(domain.checked_at).toUTCString() + ' · ' + describeDomain(domain)),
      element('p', 'Page · manual review · ' + result(page)),
      element('p', 'Offer · manual review · ' + result(offer)),
      element('p', 'Authority · ' + source + ' · ' + result(authority)));
    box.append(details);
  }
  if (item.page_review) {
    box.append(element('p', alerts[item.page_review], 'error'));
    if (booked) box.append(element('p', 'Existing dates, terms and deadlines still apply. Check the destination before publishing.', 'notes'));
  }
  return box;
}

export function objectEditor(draft, run, refresh, load) {
  const panel = byId('ad-object');
  const item = draft?.ad_object;
  panel.hidden = !draft || draft.expired || draft.status==='closing' || !!draft.settled_at;
  const key = draft ? [draft.id, item?.version, item?.status, item?.page_review, item?.reviewed_at].join('/') : '';
  if (key === panel.dataset.key && draft === panel.currentDraft) return;
  panel.currentDraft = draft;
  panel.dataset.key = key;
  if (!draft) return;
  const form = byId('object-form');
  const summary = byId('object-current');
  const actions = byId('object-actions');
  const status = byId('object-status');
  status.textContent = '';
  actions.replaceChildren();
  summary.replaceChildren();
  form.reset();
  form.hidden = !!item;
  if (item) {
    summary.append(element('p', item.page_review ? 'New placements paused' : labels[item.status], 'metrics'), objectSummary(item));
    summary.append(domainPanel(draft.id, item.version));
    if (item.comment) summary.append(element('p', item.comment, 'notes'));
    if (item.retry_at) summary.append(element('p', 'Back in the review queue from ' + new Date(item.retry_at).toLocaleString()));
    for (const field of form.querySelectorAll('[name]')) field.value = item[field.name] ?? '';
    if (item.status !== 'pending') {
      actions.append(button(item.status === 'approved' ? 'New version' : 'Correct and resubmit', () => {
        form.hidden = !form.hidden;
        if (!form.hidden) form.elements.name.focus();
      }));
    }
    actions.append(button('Refresh object status', load));
  }
  function evidence() {
    const required = form.elements.represented_by.value === 'client';
    form.elements.evidence.required = required;
    byId('evidence-label').textContent = required ? 'Proof of authority for this client' : 'Supporting information (optional)';
  }
  form.elements.represented_by.onchange = evidence;
  evidence();
  form.onsubmit = event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    run('object-status', async () => {
      const result = await post(draft.id, { ...data, previous_version: item?.version ?? 0 });
      draft.ad_object = result.data;
      refresh();
      return 'Submitted for independent review';
    });
  };
}

// Private evidence is fetched only for this reviewer, version and round.
function evidencePanel(item) {
  const panel = element('div');
  const content = element('p', '', 'notes');
  content.setAttribute('aria-live','polite');
  let generation = 0;
  const clear = () => {
    generation++;
    content.textContent = '';
    toggle.textContent = 'View private evidence';
    toggle.disabled = false;
  };
  const toggle = button('View private evidence', async () => {
    if (content.textContent) return clear();
    const current = ++generation;
    toggle.disabled = true;
    try {
      const result = await post(item.campaign_id+'/evidence', {version:item.version, review_round:item.review_round});
      if (current !== generation || !panel.isConnected) return;
      content.textContent = result.data.evidence;
      toggle.textContent = 'Hide evidence';
    } catch (error) {
      if (current === generation) {
        content.textContent = error.message;
        toggle.textContent = 'Dismiss';
      }
    } finally {
      if (current === generation) toggle.disabled = false;
    }
  });
  panel.addEventListener('clear-evidence',clear);
  panel.className = 'private-evidence';
  panel.append(toggle,content);
  return panel;
}

function clearEvidence() {
  for (const panel of document.querySelectorAll('.private-evidence')) {
    panel.dispatchEvent(new Event('clear-evidence'));
  }
}
window.addEventListener('hashchange',clearEvidence);
window.addEventListener('pagehide',clearEvidence);
document.addEventListener('visibilitychange',() => { if (document.hidden) clearEvidence(); });

function reviewCard(item, page) {
  const card = element('article', null, 'listing');
  card.append(element('h4', item.title + ' · ' + item.username), objectSummary(item));
  if (item.recheck) card.append(element('strong','Independent second review required before booking.'));
  if (item.comment) card.append(element('p', 'Previous check · ' + item.comment, 'notes'));
  card.append(element('p', describeDomain(item.domain)),
    item.has_evidence ? evidencePanel(item) : element('p','No private evidence supplied.','notes'));
  const form = element('form', null, 'proof-form');
  for (const [name, text] of [['reachable', 'The public page opens at the exact final URL'],
    ['matches', 'The page matches the advertised offer'], ['authorized', 'I verified the right to represent this advertiser']]) {
    const box = element('input');
    box.type = 'checkbox';
    box.name = name;
    const label = element('label', text);
    label.prepend(box);
    form.append(label);
  }
  const comment = element('textarea');
  comment.maxLength = 500;
  const note = element('label', 'Reason for a return or retry (visible to the advertiser)');
  note.append(comment);
  const actions = element('div', null, 'listing-actions');
  const status = element('p', null, 'error');
  status.setAttribute('role', 'status');
  form.append(note, status, actions);
  form.onsubmit = event => event.preventDefault();
  async function decide(decision) {
    if (form.inert) return;
    const data = { decision, version: item.version, review_round: item.review_round };
    if (decision === 'approved') {
      for (const key of ['reachable', 'matches', 'authorized']) {
        if (!form.elements[key].checked) {
          status.textContent = 'Complete all three checks before approval.';
          return;
        }
        data[key] = true;
      }
    } else {
      data.comment = comment.value.trim();
      if (!data.comment) {
        status.textContent = 'Explain what needs to change or why the page is unavailable.';
        return;
      }
    }
    clearEvidence();
    form.inert = true;
    try {
      await post(item.campaign_id + '/review', data);
      await loadObjects(page, labels[decision]);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      form.inert = false;
    }
  }
  actions.append(button('Return for changes', () => decide('changes_requested')),
    button('Retry in one hour', () => decide('unavailable')),
    button('Approve object', () => decide('approved'), 'primary'));
  card.append(form);
  return card;
}

export async function loadObjects(page = 1, message = '') {
  const list = byId('object-queue');
  const status = byId('object-review-status');
  status.textContent = 'Loading…';
  list.replaceChildren();
  try {
    const result = await auth.fetch(base + 'pending?page=' + page);
    if (!result.data.length && page > 1) return loadObjects(page - 1, message);
    list.replaceChildren(...result.data.map(item => reviewCard(item, page)));
    if (!list.childElementCount) list.append(element('p', 'No advertising objects awaiting review.', 'empty'));
    paginate(list, result.pagination, loadObjects);
    status.textContent = message;
  } catch (error) {
    status.textContent = error.message;
  }
}
