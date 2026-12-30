import { calendar } from './calendar.js';
import { listing, reputationSummary, element, button, paginate } from './listing.js';
import auth from './authManager.js';
import { selected, limit, saveSelection, chosenCampaign, rememberCampaign, changeSelection, choice } from './selection.js';

const byId = id => document.getElementById(id);
const form = byId('search');
const list = byId('results');
const message = byId('result-count');

function duration(value, unit) {
  return value != null && value + ' ' + unit + (value === 1 ? '' : 's');
}

function details(item) {
  const panel = element('details', null, 'offer-details');
  panel.append(element('summary', 'Platform details'));
  const data = element('dl');
  const facts = [
    ['Category', item.primary_category || 'Unspecified'],
    ['Language', item.language?.toUpperCase()],
    ['Ad formats', item.formats.join(', ') || 'Unspecified'],
    ['Audience source', 'Reported by the owner'],
    ['Platform access', item.verification_status?.replaceAll('_', ' ')],
    ['Availability', item.availability_type],
    ['Advance notice', duration(item.advance_booking_days, 'day')],
    ['Creative review', duration(item.approval_time_hours, 'hour')],
    ['Minimum budget', item.pricing.minimum_budget > 0 && item.pricing.minimum_budget + ' ' + item.pricing.currency]
  ];
  for (const [label, value] of facts) {
    if (!value) continue;
    const pair = element('div');
    pair.append(element('dt', label), element('dd', value));
    data.append(pair);
  }
  panel.append(data);
  return panel;
}

export async function mountCatalog(user) {
  const picker = byId('catalog-campaign');
  const notice = byId('destination-status');
  let ids = new Set();
  let draft;
  let writing = false;
  if (user) {
    byId('destination-choice').hidden = false;
    picker.disabled = true;
    picker.add(new Option('A new campaign', 'new'));
    try {
      const {data:drafts} = await auth.fetch('/api/campaigns/drafts/selections');
      for (const d of drafts) picker.add(new Option(d.title, d.id));
      const previous = chosenCampaign(user);
      if (drafts.some(d => String(d.id) === previous)) picker.value = previous;
      else if (!previous && !selected(user).size && drafts.length === 1) picker.value = drafts[0].id;
      function choose() {
        draft = drafts.find(d => d.id === Number(picker.value));
        ids = draft ? new Set(draft.selection.items.map(i => i.id)) : selected(user);
        rememberCampaign(user, picker.value);
        notice.textContent = draft ? 'Changes are saved to this campaign across devices.'
          : 'Create the campaign to save these platforms across devices. Until then they stay in this tab.';
        updateSelection();
      }
      picker.disabled = false;
      picker.onchange = choose;
      choose();
    } catch (error) {
      notice.textContent = error.message + ' Reload to choose a campaign.';
    }
  }
  let current;
  let filters;

  function updateSelection() {
    byId('selection').hidden = !ids.size;
    byId('selection-count').textContent = ids.size + ' of ' + limit + ' platforms selected';
    for (const action of list.querySelectorAll('[data-select]')) {
      const id = Number(action.dataset.select);
      const added = ids.has(id);
      const requested = draft?.requested.includes(id);
      action.setAttribute('aria-pressed', String(added));
      action.textContent = requested ? 'Already requested' : added ? 'Remove from selection' : 'Add to campaign';
      action.disabled = writing || picker.disabled || requested || (!added && ids.size >= limit);
    }
  }

  function card(item) {
    const result = listing(item);
    result.append(reputationSummary(item.reputation), details(item), calendar(item.id));
    const actions = element('div', null, 'listing-actions');
    if (item.user_id === user?.id) {
      actions.append(element('span', 'Your platform', 'badge'));
    } else if (!(item.pricing.rate > 0) || !item.formats.length) {
      actions.append(element('span', 'Online requests unavailable', 'badge'));
    } else if (user) {
      const action = button('', async () => {
        if (writing) return;
        const remove = ids.has(item.id);
        if (!draft) {
          if (remove) ids.delete(item.id);
          else ids.add(item.id);
          saveSelection(user, ids);
          return updateSelection();
        }
        writing = picker.disabled = byId('selection').inert = true;
        updateSelection();
        try {
          await changeSelection(draft, remove ? {remove:item.id} : {add:[choice(item)]});
          ids = new Set(draft.selection.items.map(i => i.id));
          notice.textContent = 'Saved to ' + draft.title + '. Review dates and rates before sending.';
        } catch (error) {
          notice.textContent = error.message + ' Reload before making other changes.';
        } finally {
          writing = picker.disabled = byId('selection').inert = false;
          updateSelection();
        }
      }, 'primary');
      action.dataset.select = item.id;
      actions.append(action);
    } else {
      const login = element('a', 'Log in to request placement');
      login.href = 'login.html?platform=' + item.id;
      actions.append(login);
    }
    result.append(actions);
    return result;
  }

  async function search(page) {
    current?.abort();
    const request = new AbortController();
    current = request;
    if (!page) {
      page = 1;
      filters = new URLSearchParams(new FormData(form));
      const [column, direction] = filters.get('sort').split(':');
      filters.delete('sort');
      filters.set('orderBy', column);
      filters.set('orderDir', direction);
    }
    const params = new URLSearchParams(filters);
    params.set('page', page);
    params.set('limit', 6);
    list.replaceChildren();
    message.textContent = 'Searching…';
    try {
      const response = await fetch('/api/platforms/search?' + params, { signal: request.signal });
      const { data, pagination, error } = await response.json();
      if (request !== current) return;
      if (!response.ok) throw new Error(response.status === 400 ? error : 'Could not load platforms. Please try again.');
      message.textContent = pagination.total + (pagination.total === 1 ? ' platform' : ' platforms');
      list.replaceChildren(...data.map(card));
      if (!data.length) list.append(element('p', 'No matching platforms. Try another search or reset the filters.', 'empty'));
      paginate(list, pagination, search);
      updateSelection();
    } catch (error) {
      if (request !== current || error.name === 'AbortError') return;
      list.replaceChildren();
      message.textContent = error.message;
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    search();
  });
  byId('clear-filters').addEventListener('click', () => {
    form.reset();
    search();
  });
  // The form is visible before authentication and this module finish loading.
  // Read any early input in the first search and prevent native form navigation.
  for (const control of form.querySelectorAll('button')) control.disabled = false;
  updateSelection();
  search();
}
