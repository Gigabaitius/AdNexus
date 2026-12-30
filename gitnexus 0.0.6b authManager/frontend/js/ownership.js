import auth from './authManager.js';
import { button, element, paginate } from './listing.js';

const base = '/api/platforms/';
const post = (path, body) => auth.fetch(path, { method: 'POST', body: JSON.stringify(body) });
const expires = time => 'Valid until ' + new Date(time).toLocaleString();

function report(target, error) {
  if (error.status === 401) return location.replace('login.html');
  target.classList.add('error');
  target.textContent = error.status ? error.message : 'Connection failed. Please try again.';
}

export function ownershipPanel(item, refresh) {
  const panel = element('details', null, 'ownership');
  if (item.is_verified && !item.can_renew) return document.createDocumentFragment();
  const summary = element('summary', item.verification_status === 'pending' ? 'Continue verification' : 'Verify ownership');
  if (item.can_renew && item.is_verified) summary.textContent = 'Renew ownership';
  const body = element('div', null, 'proof-body');
  const status = element('p');
  status.setAttribute('role', 'status');
  panel.append(summary, body, status);
  const path = base + item.id + '/verify';

  async function run(action) {
    if (body.inert) return;
    body.inert = true;
    status.classList.remove('error');
    status.textContent = 'Checking…';
    try {
      const { data } = await action();
      status.textContent = '';
      render(data);
    } catch (error) {
      report(status, error);
    } finally {
      body.inert = false;
    }
  }

  function start(method) {
    return run(() => post(path, { method }));
  }

  function render(proof) {
    body.replaceChildren();
    if (proof.status === 'verified' && !proof.can_renew) {
      refresh();
      window.dispatchEvent(new Event('notifications-changed'));
      return;
    }
    const actions = element('div', null, 'listing-actions');
    const independent = item.contested || item.access_lost;
    const website = item.type === 'website' && !independent;
    if (independent) body.append(element('p', 'An independent moderator must review your proof.'));
    if (proof.can_renew) body.append(element('p', 'Your current verification remains valid during renewal until ' + new Date(proof.valid_until).toLocaleDateString() + '.'));
    if (proof.status === 'pending') {
      summary.textContent = proof.submitted ? 'Ownership review pending' : 'Continue verification';
      const dns = proof.method === 'dns_record';
      if (dns) {
        body.append(element('p', 'Add a TXT record to your DNS zone using this name.'),
          element('code', proof.record), element('p', 'TXT value'));
      } else {
        body.append(element('p', 'Publish this code in the public description controlled by the owner. Keep it there until review. Comments and visitor posts do not count.'));
      }
      body.append(element('code', proof.code, 'proof-code'), element('p', expires(proof.expires_at)));
      if (proof.submitted) {
        body.append(element('p', 'A different moderator will check the published code.'));
        actions.append(button('Check status', () => run(() => auth.fetch(path))));
      } else {
        if (website) {
          actions.append(button(dns ? 'Switch to manual review' : 'Switch to DNS',
            () => start(dns ? 'manual' : 'dns_record')));
          body.append(element('p', 'Switching methods replaces this code.'));
        }
        actions.append(button(dns ? 'Check DNS' : 'Submit proof', () =>
          run(() => post(path + '/check', { challenge_id: proof.challenge_id })), 'primary'));
      }
    } else {
      summary.textContent = proof.can_renew ? 'Renew ownership' : 'Verify ownership';
      if (proof.status === 'expired') body.append(element('p', 'This code has expired. Get a new code.'));
      if (proof.note) body.append(element('p', proof.note, 'notes'));
      body.append(element('p', 'Show that you control this platform. Changing the address or platform type resets verification.'));
      actions.append(button('Get public code', () => start('manual'), website ? 'secondary' : 'primary'));
      if (website) actions.append(button('Verify with DNS', () => start('dns_record'), 'primary'));
    }
    body.append(actions);
  }

  panel.addEventListener('toggle', () => {
    if (panel.open) run(() => auth.fetch(path));
  });
  return panel;
}

function proofCard(item, page) {
  const card = element('article', null, 'listing');
  const top = element('div', null, 'row');
  top.append(element('h4', item.name), element('span', item.type.replaceAll('_', ' '), 'badge'));
  card.append(top);
  if (/^https?:\/\//i.test(item.url)) {
    const link = element('a', item.url);
    link.href = item.url;
    link.rel = 'noopener noreferrer';
    link.target = '_blank';
    card.append(link);
  }
  if (item.contested) card.append(element('p', 'Conflicting ownership claims. Check who controls the resource before approval.', 'notes'));
  if (item.access_lost) {
    card.append(element('p', 'Access lost. Review open bookings ' + (item.affected.map(id => '#' + id).join(', ') || '· none'), 'notes'));
    if (!item.challenge_id) {
      card.append(element('p', 'Waiting for fresh proof of control.'));
      return card;
    }
  }
  card.append(element('p', expires(item.expires_at)),
    element('p', 'Check the exact platform address. Copy the code from its public profile or site description. Ignore codes in comments or posts by visitors.'));
  const form = element('form', null, 'proof-form');
  form.method = 'post';
  const code = element('input');
  code.placeholder = 'adnexus-verify-…';
  code.maxLength = 80;
  code.autocomplete = 'off';
  const note = element('input');
  note.maxLength = 500;
  const codeLabel = element('label', 'Published code');
  const noteLabel = element('label', 'Reason for rejection');
  codeLabel.append(code);
  noteLabel.append(note);
  const status = element('p');
  status.setAttribute('role', 'status');
  const actions = element('div', null, 'listing-actions');
  const reject = element('button', 'Reject proof', 'secondary');
  const confirm = element('button', 'Verify code', 'primary');
  actions.append(reject, confirm);
  form.append(codeLabel);
  const ownerField = element('input');
  ownerField.type = 'checkbox';
  if (item.type !== 'website') {
    const label = element('label', 'I saw the code in the public channel description controlled by the owner');
    label.prepend(ownerField);
    form.append(label);
  }
  form.append(noteLabel, status, actions);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (form.inert || !event.submitter) return;
    const approving = event.submitter === confirm;
    const field = approving ? code : note;
    if (!field.value.trim()) {
      status.classList.add('error');
      status.textContent = approving ? 'Enter the published code.' : 'Explain why the proof was rejected.';
      field.focus();
      return;
    }
    const data = approving ? { decision: 'approved', code: code.value.trim(), owner_field: ownerField.checked } : { decision: 'rejected', notes: note.value.trim() };
    form.inert = true;
    try {
      await post(base + 'verification/' + item.id, { ...data, challenge_id: item.challenge_id });
      await loadProofQueue(page, approving ? 'Ownership verified' : 'Proof rejected');
    } catch (error) {
      report(status, error);
    } finally {
      form.inert = false;
    }
  });
  card.append(form);
  return card;
}

export async function loadProofQueue(page = 1, message = '') {
  const list = document.getElementById('proof-queue');
  const status = document.getElementById('proof-status');
  status.classList.remove('error');
  status.textContent = 'Loading…';
  try {
    const result = await auth.fetch(base + 'verification/pending?page=' + page);
    if (!result.data.length && page > 1) return loadProofQueue(page - 1, message);
    list.replaceChildren(...result.data.map(item => proofCard(item, page)));
    if (!list.childElementCount) list.append(element('p', 'No ownership checks pending.', 'empty'));
    paginate(list, result.pagination, loadProofQueue);
    status.textContent = message;
  } catch (error) {
    report(status, error);
  }
}
