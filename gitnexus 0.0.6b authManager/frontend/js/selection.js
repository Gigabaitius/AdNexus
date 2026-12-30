import auth from './authManager.js';

// Before campaign creation only public IDs are kept in this tab.
const key = user => 'adnexus.selection.' + user.id;
export const limit = 20;

export function selected(user) {
  const values = (sessionStorage.getItem(key(user)) || '').split(',').map(Number);
  return new Set(values.filter(id => Number.isInteger(id) && id > 0 && id <= 2147483647).slice(0, limit));
}

export function saveSelection(user, ids) {
  if (ids.size) sessionStorage.setItem(key(user), [...ids].join(','));
  else sessionStorage.removeItem(key(user));
}

export function chosenCampaign(user) {
  return sessionStorage.getItem(key(user) + '.campaign');
}

export function rememberCampaign(user, id) {
  if (id) sessionStorage.setItem(key(user) + '.campaign', id);
  else sessionStorage.removeItem(key(user) + '.campaign');
}

export function choice(item, format = item.formats[0]) {
  return { id:item.id, platform_version:item.platform_version, format };
}

export function changed(saved, item) {
  if (!saved || !item) return false;
  return saved.url !== item.url || saved.platform_version !== item.platform_version ||
    !item.formats.includes(saved.format) ||
    ['model','rate','currency','minimum_budget','period','metric','metricRate']
      .some(key => saved.pricing[key] !== item.pricing[key]);
}

export async function changeSelection(draft, change) {
  const { data } = await auth.fetch('/api/campaigns/drafts/' + draft.id + '/selection', {
    method:'POST', body:JSON.stringify({revision:draft.selection.revision, ...change})
  });
  draft.selection = data;
}
