import auth from './authManager.js';
import { ownershipPanel, loadProofQueue } from './ownership.js';
import { listing, element, button, paginate } from './listing.js';

const byId = id => document.getElementById(id);
const base = '/api/platforms';
const form = byId('platform-form');
const owner = byId('owner-list');
const review = byId('review-list');
const add = byId('add-platform');
const formats = [...form.querySelectorAll('input[type=checkbox]')];
const fields = ['name', 'url', 'type', 'description', 'primary_category', 'currency', 'pricing_model'];
let draftId;

async function run(statusId, action, trigger) {
  const status = byId(statusId);
  status.classList.remove('error');
  status.textContent = 'Working…';
  if (trigger) trigger.disabled = true;
  try {
    status.textContent = await action() || '';
  } catch (error) {
    if (error.status === 401) return location.replace('login.html');
    status.classList.add('error');
    status.textContent = error.message || 'Please try again.';
  } finally {
    if (trigger) trigger.disabled = false;
  }
}

function edit(item) {
  form.reset();
  draftId = item?.id;
  if (item) {
    const price = item.pricing;
    for (const key of fields) form.elements[key].value = item[key] ?? price[key] ?? '';
    form.elements.price.value = price['price_' + price.pricing_model];
    form.elements.audience_size.value = item.audience.audience_size;
    for (const box of formats) box.checked = item.ad_formats[box.name];
  }
  byId('draft-title').textContent = draftId ? 'Edit draft' : 'New platform';
  byId('draft-status').textContent = '';
  byId('platform-status').textContent = '';
  form.hidden = false;
  owner.hidden = add.hidden = true;
  form.elements.name.focus();
}

function closeEditor() {
  form.hidden = true;
  owner.hidden = add.hidden = false;
}

async function save() {
  if (!formats.some(box => box.checked)) throw new Error('Choose at least one ad format.');
  const data = Object.fromEntries(fields.map(key => [key, form.elements[key].value.trim()]));
  data.audience_size = Number(form.elements.audience_size.value);
  data.pricing = { [data.pricing_model]: Number(form.elements.price.value) };
  data.ad_formats = Object.fromEntries(formats.map(box => [box.name, box.checked]));
  await auth.fetch(draftId ? base + '/' + draftId : base, {
    method: draftId ? 'PUT' : 'POST', body: JSON.stringify(data)
  });
  closeEditor();
  await loadMine(1, 'Draft saved');
}

function draftActions(item) {
  const row = element('div', null, 'listing-actions');
  if (['cpm', 'cpc', 'cpa'].includes(item.pricing?.pricing_model)) {
    row.append(button('Edit', event => run('platform-status', async () => {
      const result = await auth.fetch(base + '/' + item.id);
      edit(result.data);
    }, event.currentTarget)));
  }
  if (item.status === 'draft') {
    row.append(button('Submit for review', event => run('platform-status', async () => {
      const response = await auth.fetch(base + '/' + item.id + '/submit-moderation', { method: 'POST' });
      await loadMine();
      return response.data.reasons?.join(' ') || 'Submitted for review';
    }, event.currentTarget), 'primary'));
  }
  return row;
}

function loadMine(page = 1, message = '') {
  return run('platform-status', async () => {
    const result = await auth.fetch(base + '?page=' + page);
    owner.replaceChildren();
    for (const item of result.data) {
      const card = listing(item);
      if (['draft', 'rejected'].includes(item.status)) card.append(draftActions(item));
      card.append(ownershipPanel(item));
      owner.append(card);
    }
    if (!result.data.length) owner.append(element('p', 'Add a website or channel, then submit it for review.', 'empty'));
    paginate(owner, result.pagination, loadMine);
    return message;
  });
}

function decisionForm(item) {
  const decision = element('form', null, 'decision');
  decision.method = 'post';
  const notes = element('textarea');
  notes.placeholder = 'Feedback for the owner';
  notes.setAttribute('aria-label', notes.placeholder);
  notes.maxLength = 500;
  notes.rows = 2;
  decision.append(notes);
  for (const [label, value] of [['Request changes', 'requires_changes'], ['Reject', 'rejected'], ['Approve', 'approved']]) {
    const action = element('button', label, value === 'approved' ? 'primary' : 'secondary');
    action.value = value;
    decision.append(action);
  }
  decision.addEventListener('submit', event => {
    event.preventDefault();
    const value = event.submitter.value;
    if (value !== 'approved' && !notes.value.trim()) {
      notes.setCustomValidity('Explain your decision to the owner.');
      notes.reportValidity();
      return;
    }
    run('review-status', async () => {
      for (const control of decision.elements) control.disabled = true;
      try {
        await auth.fetch(base + '/moderation/' + item.platform_id, {
          method: 'POST', body: JSON.stringify({ decision: value, notes: notes.value.trim() || undefined })
        });
      } finally {
        for (const control of decision.elements) control.disabled = false;
      }
      await loadReview();
      return 'Decision saved';
    });
  });
  notes.addEventListener('input', () => notes.setCustomValidity(''));
  return decision;
}

function loadReview(page = 1) {
  return run('review-status', async () => {
    const result = await auth.fetch(base + '/moderation/pending?page=' + page);
    review.replaceChildren();
    for (const item of result.data.data) {
      const card = listing(item);
      card.append(element('p', 'Owner · ' + item.owner_username));
      if (item.user_id === auth.user.id) card.append(element('p', 'Another moderator must review your listing.'));
      else card.append(decisionForm(item));
      review.append(card);
    }
    if (!review.childElementCount) review.append(element('p', 'No platforms awaiting review.', 'empty'));
    paginate(review, result.data.pagination, loadReview);
  });
}

export function setupPlatforms() {
  add.addEventListener('click', () => edit());
  byId('cancel-draft').addEventListener('click', closeEditor);
  function refreshReview() {
    loadReview();
    loadProofQueue();
  }
  byId('review-refresh').addEventListener('click', refreshReview);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const cancel = byId('cancel-draft');
    cancel.disabled = true;
    run('draft-status', save, event.submitter).finally(() => { cancel.disabled = false; });
  });
  return hash => {
    if (hash === '#review') refreshReview();
    else if (form.hidden) loadMine();
  };
}
