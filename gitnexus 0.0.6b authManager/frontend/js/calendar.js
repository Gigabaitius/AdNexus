import auth from './authManager.js';
import { button, element } from './listing.js';

const today = () => new Date().toISOString().slice(0, 10);
const labels = { booked: 'Booked', blocked: 'Blocked', closed: 'Closed', available: 'Available', too_soon: 'Unavailable' };

export function calendar(id, { owner = false, start = today(), end, pick, range, bookingId } = {}) {
  const panel = element('details', null, 'calendar');
  const title = element('strong');
  const grid = element('div', null, 'month-grid');
  const nav = element('div', null, 'row');
  const message = element('p');
  message.setAttribute('role', 'status');
  const previous = button('‹', () => move(-1));
  const next = button('›', () => move(1));
  previous.setAttribute('aria-label', 'Previous month');
  next.setAttribute('aria-label', 'Next month');
  nav.append(previous, title, next);
  const legend = element('div', null, 'day-key');
  for (const key of ['available', 'booked', 'blocked', 'closed']) {
    legend.append(element('span', key === 'closed' ? 'Unavailable' : labels[key], key));
  }
  panel.append(element('summary', owner ? 'Manage availability' : 'Availability calendar'), nav, grid, legend, message);
  const url = bookingId ? '/api/campaigns/bookings/' + bookingId + '/availability'
    : '/api/platforms/' + id + '/availability';
  const first = (start < today() ? today() : start).slice(0, 7);
  const month = new Date(first + '-01');
  let busy = false;

  function move(amount) {
    if (busy) return;
    month.setUTCMonth(month.getUTCMonth() + amount);
    load();
  }

  function highlight() {
    if (!range) return;
    const first = range.start.value;
    const last = range.end.value || first;
    for (const cell of grid.querySelectorAll('[data-day]')) {
      const day = cell.dataset.day;
      const selected = day === first || (first && day > first && day <= last);
      cell.setAttribute('aria-pressed', String(Boolean(selected)));
    }
  }
  if (range) {
    range.start.addEventListener('input', highlight);
    range.end.addEventListener('input', highlight);
  }

  function cell({ day, status }, index) {
    if (day < start || (end && day > end)) status = 'closed';
    const available = status === 'available';
    const editable = owner && (available || status === 'blocked');
    const text = String(Number(day.slice(-2)));
    const action = editable ? () => load({ day, blocked: available }) : pick && available ? () => {
      pick(day);
      highlight();
    } : null;
    const node = action ? button(text, action, status) : element('span', text, status);
    if (pick && available) node.dataset.day = day;
    if (!index) node.style.gridColumnStart = (month.getUTCDay() + 6) % 7 + 1;
    const label = editable ? (available ? 'Block' : 'Reopen') : labels[status];
    node.title = label + ' ' + day;
    node.setAttribute('aria-label', node.title);
    return node;
  }

  async function load(change) {
    if (busy) return;
    busy = true;
    const key = month.toISOString().slice(0, 7);
    previous.disabled = next.disabled = true;
    title.textContent = month.toLocaleString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    message.classList.remove('error');
    message.textContent = 'Loading…';
    grid.replaceChildren();
    try {
      if (change) await auth.fetch(url, { method: 'PUT', body: JSON.stringify(change) });
      const { data } = await auth.fetch(url + '?month=' + key);
      const headings = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(day => element('b', day));
      grid.replaceChildren(...headings, ...data.days.map(cell));
      highlight();
      const hint = bookingId ? 'Select a new start date.' : owner ? 'Select a day to block or reopen it.' : pick ? 'Select the first and last day.' : '';
      message.textContent = `${data.min_days}–${data.max_days} days · UTC. ${hint}`;
      if (change) grid.querySelector('[title$="' + change.day + '"]')?.focus({ preventScroll: true });
    } catch (error) {
      message.classList.add('error');
      message.textContent = error.message + ' Close and reopen the calendar to retry.';
    } finally {
      busy = false;
      previous.disabled = key <= first;
      next.disabled = key === '9999-12' || Boolean(end && key >= end.slice(0, 7));
    }
  }

  panel.addEventListener('toggle', () => { if (panel.open) load(); });
  return panel;
}
