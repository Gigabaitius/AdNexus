import { calendar } from './calendar.js';
import { loadFeedbackQueue } from './reputation.js';
import { loadDisputes } from './settlement.js';
import { setupAssignments } from './disputeAssignments.js';
import { loadReviews } from './execution.js';
import { loadPageReports } from './adPageReviews.js';
import { loadObjects } from './adObjects.js';
import auth from './authManager.js';
import { ownershipPanel, loadProofQueue } from './ownership.js';
import { listing, rate, periodDays, element, button, paginate } from './listing.js';

const byId = id => document.getElementById(id);
const base = '/api/platforms';
const form = byId('platform-form');
const owner = byId('owner-list');
const review = byId('review-list');
const add = byId('add-platform');
const formats = [...form.querySelectorAll('input[type=checkbox][name^="supports_"]')];
const fields = ['name', 'url', 'type', 'description', 'primary_category', 'currency', 'pricing_model'];
let draftId, draftPricingRevision;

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

function tariffFields() {
  const model = form.elements.pricing_model.value;
  const fixed = ['flat_rate', 'hybrid'].includes(model);
  byId('rate-label').textContent = fixed ? 'Price per period' : 'Price';
  for (const key of ['billing_period', 'hybrid_metric', 'hybrid_price']) {
    const field = form.elements[key];
    field.disabled = field.parentElement.hidden = key === 'billing_period' ? !fixed : model !== 'hybrid';
  }
}
form.elements.pricing_model.addEventListener('change', tariffFields);

function edit(item) {
  form.reset();
  draftId = item?.id;
  draftPricingRevision = item?.pricing?.pricing_revision;
  form.elements.claim.parentElement.hidden = !!draftId;
  if (item) {
    const price = item.pricing;
    for (const key of fields) form.elements[key].value = item[key] ?? price[key] ?? '';
    const period = ['flat_rate', 'hybrid'].includes(price.pricing_model)
      && Object.keys(periodDays).find(key => Number(price['price_flat_' + key]) > 0);
    const metric = ['cpm', 'cpc', 'cpa'].find(key => Number(price['price_' + key]) > 0);
    if (period) form.elements.billing_period.value = period;
    form.elements.price.value = price['price_' + (period ? 'flat_' + period : price.pricing_model)] ?? '';
    if (price.pricing_model === 'hybrid' && metric) {
      form.elements.hybrid_metric.value = metric;
      form.elements.hybrid_price.value = price['price_' + metric];
    }
    form.elements.advance_booking_days.value = item.availability?.advance_booking_days ?? 1;
    form.elements.max_booking_duration_days.value = item.availability?.max_booking_duration_days ?? '';
    form.elements.audience_size.value = item.audience.audience_size;
    for (const box of formats) box.checked = item.ad_formats[box.name];
  }
  tariffFields();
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
  if (draftId) data.pricing_revision = draftPricingRevision;
  if (!draftId && form.elements.claim.checked) data.claim = true;
  data.audience_size = Number(form.elements.audience_size.value);
  const input = form.elements;
  const key = input.billing_period.disabled ? data.pricing_model : 'flat_' + input.billing_period.value;
  data.pricing = { [key]: Number(input.price.value) };
  if (data.pricing_model === 'hybrid') data.pricing[input.hybrid_metric.value] = Number(input.hybrid_price.value);
  const max = Number(input.max_booking_duration_days.value) || null;
  if (max && !input.billing_period.disabled && max < periodDays[input.billing_period.value]) {
    throw new Error('Maximum duration must cover at least one billing period.');
  }
  data.availability = { advance_booking_days: Number(input.advance_booking_days.value), max_booking_duration_days: max };
  data.ad_formats = Object.fromEntries(formats.map(box => [box.name, box.checked]));
  await auth.fetch(draftId ? base + '/' + draftId : base, {
    method: draftId ? 'PUT' : 'POST', body: JSON.stringify(data)
  });
  closeEditor();
  await loadMine(1, 'Draft saved');
}

function draftActions(item) {
  const row = element('div', null, 'listing-actions');
  if (item.pricing) {
    row.append(button('Edit', event => run('platform-status', async () => {
      const result = await auth.fetch(base + '/' + item.id);
      edit(result.data);
    }, event.currentTarget)));
  }
  if (item.status === 'draft') {
    if (item.draft_revision) row.append(button('Remove draft', event => {
      if (!confirm('Remove the draft “' + item.name + '”? You cannot undo this from your account.')) return;
      run('platform-status', async () => {
        try {
          await auth.fetch(base + '/' + item.id + '/draft', {
            method:'DELETE', body:JSON.stringify({ revision:item.draft_revision })
          });
        } finally {
          await loadMine();
        }
        return 'Draft removed';
      }, event.currentTarget);
    }));
    row.append(button('Submit for review', event => run('platform-status', async () => {
      const response = await auth.fetch(base + '/' + item.id + '/submit-moderation', { method: 'POST' });
      await loadMine();
      return response.data.reasons?.join(' ') || 'Submitted for review';
    }, event.currentTarget), 'primary'));
  }
  return row;
}

function intakeControls(item, page) {
  const panel = element('div');
  const row = element('div', null, 'listing-actions');
  const action = (label, value) => button(label, event => {
    if (value === 'report_loss' && !confirm('Stop orders, revoke ownership proof and send open bookings for review?')) return;
    run('platform-status', async () => {
      await auth.fetch(base + '/' + item.id + '/status', { method: 'POST', body: JSON.stringify({ action: value }) });
      await loadMine(page);
    }, event.currentTarget);
  });
  if (item.access_lost) panel.append(element('p', 'Access lost. Open bookings need review. Submit proof when access returns.', 'notes'));
  else if (!item.is_verified) panel.append(element('p', 'Orders closed. Verify ownership to accept orders.', 'notes'));
  else if (item.orders_paused) panel.append(element('p', 'New orders paused. Existing bookings remain active.'));
  else if (!item.accepting_orders) panel.append(element('p', 'Orders closed. Check email verification in Profile and listing approval.', 'notes'));
  else panel.append(element('p', 'Accepting orders'));
  if (item.is_verified) row.append(item.orders_paused ? action('Resume orders', 'resume') : action('Pause orders', 'pause'));
  if (!item.access_lost) row.append(action('Report lost access', 'report_loss'));
  if (item.retire_revision) row.append(button('Retire platform', event => {
    if (!confirm('Retire “' + item.name + '” and free one slot? This permanently removes the listing from your account and the catalog. Booking history stays available.')) return;
    run('platform-status', async () => {
      await auth.fetch(base + '/' + item.id + '/retire', {
        method: 'DELETE', body: JSON.stringify({ revision: item.retire_revision })
      });
      await loadMine(1);
      return 'Platform retired';
    }, event.currentTarget);
  }));
  panel.append(row);
  return panel;
}

function editRates(item, page) {
  const panel = element('details', null, 'ownership');
  const editor = element('form', null, 'proof-form');
  const price = item.pricing;
  const keys = [];
  if (['flat_rate', 'hybrid'].includes(price.pricing_model)) {
    keys.push(Object.keys(periodDays).map(k => 'flat_' + k).find(k => price['price_' + k] > 0));
  }
  if (price.pricing_model !== 'flat_rate') {
    keys.push(price.pricing_model === 'hybrid' ? ['cpm', 'cpc', 'cpa'].find(k => price['price_' + k] > 0) : price.pricing_model);
  }
  for (const key of keys.filter(Boolean)) {
    const label = element('label', key.replace('_', ' ').toUpperCase() + ' · ' + price.currency);
    const field = element('input');
    Object.assign(field, { type: 'number', name: 'price_' + key, required: true, min: '0.01', step: '0.01',
      value: price['price_' + key] });
    label.append(field);
    editor.append(label);
  }
  const save = element('button', 'Save rates', 'primary');
  editor.append(save);
  editor.addEventListener('submit', event => {
    event.preventDefault();
    run('platform-status', async () => {
      const rates = Object.fromEntries([...new FormData(editor)].map(([key, value]) => [key, Number(value)]));
      try {
        await auth.fetch(base + '/' + item.id + '/pricing', {
          method: 'PUT', body: JSON.stringify({ ...rates, pricing_revision: price.pricing_revision })
        });
      } catch (error) {
        if (error.status !== 409) throw error;
        const { data } = await auth.fetch(base + '/' + item.id);
        editor.inert = true;
        const conflict = element('div', null, 'issue');
        conflict.setAttribute('role', 'alert');
        conflict.append(element('p', 'Rates changed in another session. Your edits were not saved.'),
          element('p', 'Originally · ' + rate(price)), element('p', 'Your edit · ' + rate({ ...price, ...rates })),
          element('p', 'Current · ' + rate(data.pricing)),
          button('Reload current rates', () => loadMine(page)));
        panel.append(conflict);
        return;
      }
      await loadMine(page);
      return 'Rates updated for new requests';
    }, save);
  });
  panel.append(element('summary', 'Edit rates'), element('p', 'Existing requests keep their original rates.'), editor);
  return panel;
}

function catalogSteps(item) {
  const steps = [];
  if (!auth.user?.email_verified) steps.push('Confirm your email in Profile.');
  if (item.status === 'draft') steps.push('Check the details and submit the listing for review.');
  if (item.status === 'rejected') steps.push('Use Edit to correct the details and save a new draft.');
  if (item.status === 'pending_review') steps.push('A moderator is checking the listing.');
  if (!item.is_verified) steps.push('Confirm control of this address under Verify ownership.');
  if (item.orders_paused) steps.push('Resume orders when you are ready.');
  if (item.accepting_orders) return 'In the catalog. You can receive placement requests.';
  return 'Before your listing can take orders · ' + (steps.join(' ') || 'Check the review and access status.');
}

function loadMine(page = 1, message = '') {
  return run('platform-status', async () => {
    const result = await auth.fetch(base + '?page=' + page);
    const slots = result.capacity;
    add.disabled = slots.platforms_remaining === 0;
    byId('platform-capacity').textContent = slots.platforms_used + ' of ' + slots.platforms_limit +
      ' platforms used, including drafts.' + (add.disabled ? ' Limit reached.' : '');
    owner.replaceChildren();
    for (const item of result.data) {
      const card = listing(item);
      card.append(element('p', catalogSteps(item), 'catalog-steps'));
      if (['draft', 'rejected'].includes(item.status)) card.append(draftActions(item));
      if (item.status === 'active') {
        card.append(intakeControls(item, page));
        if (item.pricing) card.append(editRates(item, page));
        if (item.accepting_orders) card.append(calendar(item.id, { owner: true }));
      }
      if (item.contested && !item.is_verified) card.append(element('p', 'Another listing uses this address. Submit a public code for independent review.', 'notes'));
      if (item.is_verified) card.append(element('p', 'Ownership valid until ' + new Date(item.valid_until).toLocaleDateString()));
      card.append(ownershipPanel(item, () => loadMine(page)));
      owner.append(card);
    }
    if (!result.data.length) owner.append(element('p', 'Add a website or channel, then submit it for review.', 'empty'));
    paginate(owner, result.pagination, loadMine);
    return message;
  });
}

function decisionForm(item, page) {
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
    if (value === 'approved') action.addEventListener('click', () => notes.setCustomValidity(''));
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
          method: 'POST', body: JSON.stringify({
            decision: value, review_round: item.review_round, notes: notes.value.trim() || undefined
          })
        });
      } catch (error) {
        if (error.status === 409) await loadReview(page, item);
        throw error;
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

function reviewChanges(previous, item) {
  const panel = element('div', null, 'issue');
  panel.append(element('p', 'Submission ' + previous.review_round + ' was replaced by submission ' + item.review_round + '.'));
  for (const key of ['name', 'url', 'type', 'description', 'audience_size']) {
    if (previous[key] !== item[key]) {
      panel.append(element('p', key.replaceAll('_', ' ') + ' · ' + (previous[key] ?? '—') + ' → ' + (item[key] ?? '—')));
    }
  }
  if (rate(previous) !== rate(item)) panel.append(element('p', 'Rates · ' + rate(previous) + ' → ' + rate(item)));
  return panel;
}

function loadReview(page = 1, previous = null) {
  return run('review-status', async () => {
    const result = await auth.fetch(base + '/moderation/pending?page=' + page);
    review.replaceChildren();
    for (const item of result.data.data) {
      const card = listing(item);
      card.append(element('p', 'Owner · ' + item.owner_username + ' · Submission ' + item.review_round));
      if (previous?.platform_id === item.platform_id) card.append(reviewChanges(previous, item));
      if (item.user_id === auth.user.id) card.append(element('p', 'Another moderator must review your listing.'));
      else card.append(decisionForm(item, page));
      review.append(card);
    }
    if (!review.childElementCount) review.append(element('p', 'No platforms awaiting review.', 'empty'));
    paginate(review, result.data.pagination, loadReview);
  });
}

export function setupPlatforms(admin) {
  const attention = setupAssignments(admin, () => loadDisputes(1,attention,true));
  add.addEventListener('click', () => edit());
  byId('cancel-draft').addEventListener('click', closeEditor);
  function refreshReview() {
    loadReview();
    loadProofQueue();
    loadObjects();
    loadPageReports();
    loadReviews();
    attention();
    loadDisputes(1,attention);
    loadFeedbackQueue();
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
