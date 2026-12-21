import auth from './authManager.js';
import { button, element, paginate } from './listing.js';

const byId = id => document.getElementById(id);
const base = '/api/notifications';
const destinations = new Map([
  ['/pages/account.html#review', 'View review queue'],
  ['/pages/account.html#campaigns', 'View campaigns'],
  ['/pages/account.html#platforms', 'View platforms'],
  ['/pages/account.html#requests', 'View incoming'],
  ['/pages/account.html#requests-sent', 'View sent']
]);

export function setupNotifications() {
  const panel = byId('notifications');
  const list = byId('notice-list');
  const status = byId('notice-status');
  const badge = byId('unread');
  let generation = 0;
  let page = 1;

  function update(unread) {
    badge.hidden = !unread;
    badge.textContent = unread > 99 ? '99+' : String(unread);
    badge.parentElement.setAttribute('aria-description', unread + ' unread');
    byId('unread-summary').textContent = unread ? unread + ' unread' : 'All caught up';
    byId('read-all').disabled = !unread;
  }

  async function count() {
    const version = ++generation;
    try {
      const response = await auth.fetch(base + '/count');
      if (version === generation) update(response.unread);
    } catch (error) {
      if (error.status === 401) location.replace('login.html');
      if (version === generation) badge.hidden = true;
    }
  }

  function card(item) {
    const entry = element('article', null, 'listing notice' + (item.read ? '' : ' unread'));
    const top = element('div', null, 'row');
    top.append(element('h3', item.title), element('time', new Date(item.created_at).toLocaleString()));
    entry.append(top, element('p', item.message));
    const actions = element('div', null, 'listing-actions');
    if (!item.read) actions.append(button('Mark as read', () => load(page, item.id + '/read')));
    const destination = /^\/pages\/account\.html#bookings\/[1-9]\d{0,9}$/.test(item.action_url)
      ? 'View booking' : /^\/pages\/account\.html#requests(?:-sent)?\/[1-9]\d{0,9}$/.test(item.action_url)
        ? 'View request' : destinations.get(item.action_url);
    if (destination) {
      const link = element('a', destination);
      link.href = item.action_url;
      link.addEventListener('click', async event => {
        if (item.read || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        if (await load(page, item.id + '/read')) location.hash = link.hash;
      });
      actions.append(link);
    }
    if (actions.childElementCount) entry.append(actions);
    return entry;
  }

  async function load(nextPage = 1, action) {
    if (panel.inert) return false;
    ++generation;
    panel.inert = true;
    status.classList.remove('error');
    status.textContent = 'Loading…';
    try {
      if (action) await auth.fetch(base + '/' + action, { method: 'POST' });
      const result = await auth.fetch(base + '?page=' + nextPage);
      page = nextPage;
      update(result.unread);
      list.replaceChildren(...result.data.map(card));
      if (!result.data.length) list.append(element('p', 'Moderation results and placement updates will appear here.', 'empty'));
      paginate(list, result.pagination, load);
      status.textContent = '';
      return true;
    } catch (error) {
      if (error.status === 401) return location.replace('login.html');
      status.classList.add('error');
      status.textContent = 'Could not refresh notifications. Please try again.';
      return false;
    } finally {
      panel.inert = false;
    }
  }

  byId('refresh-notices').addEventListener('click', () => load());
  byId('read-all').addEventListener('click', () => load(page, 'read-all'));
  window.addEventListener('notifications-changed', count);
  window.addEventListener('focus', () => { if (panel.hidden) count(); });
  return { load, count };
}
