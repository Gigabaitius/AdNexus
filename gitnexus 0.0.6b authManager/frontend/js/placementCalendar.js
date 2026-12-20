import auth from './authManager.js';
import { saveDownload } from './download.js';
import { button, element, paginate } from './listing.js';

const byId = name => document.getElementById('calendar-' + name);
const utcToday = () => new Date().toISOString().slice(0, 10);
const formatted = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
const date = value => formatted.format(new Date(value));
const count = (n, label) => n + ' ' + label + (n === 1 ? '' : 's');
const statuses = { confirmed: 'Confirmed', ongoing: 'In progress', past: 'Past' };

function placement(item) {
  const row = element('li');
  const link = element('a');
  link.href = '#bookings/' + item.id;
  const period = item.start_date === item.end_date ? date(item.start_date)
    : date(item.start_date) + ' – ' + date(item.end_date);
  const badge = item.status === 'pending'
    ? (item.pending_change === 'cancel' ? 'Cancellation requested' : 'Move requested')
    : statuses[item.status];
  const role = item.role === 'advertiser' ? 'Advertiser' : 'Publisher';
  link.append(element('strong', item.title), element('span', badge, 'calendar-badge ' + item.status),
    element('span', item.platform_name + ' · ' + role + ' · #' + item.id, 'calendar-meta'),
    element('span', period, 'calendar-period'));
  row.append(link);
  return row;
}

export function setupPlacementCalendar() {
  const picker = byId('month');
  const role = byId('role');
  const platform = byId('platform');
  const grid = byId('days');
  const agenda = byId('agenda');
  const content = byId('content');
  const status = byId('status');
  const download = byId('export');
  const help = byId('export-help');
  const feedback = byId('export-status');
  let period = utcToday().slice(0, 7);
  let selected = '';
  let page = 1;
  let generation = 0;

  function choose(day) {
    selected = day;
    if (day && period !== day.slice(0, 7)) {
      period = day.slice(0, 7);
      content.hidden = true;
    }
    load();
  }

  function cell({ day, total, pending }, today) {
    const node = button('', () => choose(day === selected ? '' : day), 'calendar-day');
    node.dataset.day = day;
    const label = date(day) + ', ' + count(total, 'booking') + (pending ? ', ' + pending + ' pending' : '');
    node.title = label;
    node.setAttribute('aria-label', label);
    node.setAttribute('aria-pressed', String(day === selected));
    if (day === today) node.setAttribute('aria-current', 'date');
    if (pending) node.classList.add('has-change');
    node.append(element('span', day.slice(-2).replace(/^0/, '')));
    if (total) {
      node.classList.add('has-bookings');
      node.append(element('span', total > 99 ? '99+' : String(total), 'calendar-count'));
    }
    return node;
  }

  function draw(result) {
    const { platforms, days, today, month_total, data, pagination } = result;
    const current = platform.value;
    platform.replaceChildren(new Option('All platforms', ''));
    for (const site of platforms) platform.add(new Option(site.name + ' · #' + site.id, site.id));
    if (current && !platforms.some(site => String(site.id) === current)) {
      // A cancellation can remove the last booking on a selected platform.
      platform.add(new Option('Unavailable platform', current));
    }
    platform.value = current;

    const focusedDay = grid.contains(document.activeElement) && document.activeElement.dataset.day;
    grid.replaceChildren(...days.map(item => cell(item, today)));
    grid.firstElementChild.style.gridColumnStart = (new Date(days[0].day).getUTCDay() + 6) % 7 + 1;
    const entry = focusedDay || selected || today;
    const active = grid.querySelector('[data-day="' + entry + '"]') || grid.firstElementChild;
    for (const cell of grid.children) cell.tabIndex = cell === active ? 0 : -1;
    const booked = days.filter(item => item.total).length;
    byId('totals').textContent = count(month_total, 'booking') + ' · ' + count(booked, 'booked day');
    byId('pending').hidden = !days.some(item => item.pending);

    document.getElementById('agenda-title').textContent = selected
      ? date(selected) + ' · ' + count(pagination.total, 'booking') : 'Monthly bookings';
    byId('all').hidden = !selected;
    agenda.replaceChildren();
    if (data.length) {
      const list = element('ul');
      list.append(...data.map(placement));
      agenda.append(list);
      paginate(agenda, pagination, load);
    } else {
      agenda.append(element('p', selected ? 'No bookings on this day.' : 'No bookings this month.', 'empty'));
    }
    content.hidden = false;
    if (focusedDay) active.focus({ preventScroll: true });
  }

  function filters() {
    const query = new URLSearchParams({ month: period });
    if (selected) query.set('day', selected);
    if (role.value) query.set('role', role.value);
    if (platform.value) query.set('platform_id', platform.value);
    return query;
  }

  download.addEventListener('click', async () => {
    if (download.disabled) return;
    const version = generation;
    download.disabled = true;
    feedback.classList.remove('error');
    feedback.textContent = 'Preparing calendar…';
    try {
      const file = await auth.fetch('/api/campaigns/calendar.ics?' + filters(), { responseType: 'blob' });
      if (version !== generation || document.getElementById('calendar').hidden) return;
      saveDownload(file, 'adnexus-placements-' + (selected || period) + '.ics');
      feedback.textContent = 'Calendar file ready.';
    } catch (error) {
      if (version !== generation) return;
      if (error.status === 401) return location.replace('login.html');
      feedback.classList.add('error');
      feedback.textContent = error.status === 404 ? 'No matching bookings left. Refresh the calendar.'
        : 'Unable to download the calendar. Please try again.';
    } finally {
      if (version === generation) download.disabled = false;
    }
  });

  async function load(number = 1) {
    const version = ++generation;
    page = number;
    picker.value = period;
    byId('previous').disabled = period === picker.min;
    byId('next').disabled = period === picker.max;
    const query = filters();
    query.set('page', page);
    download.disabled = true;
    feedback.textContent = '';
    status.classList.remove('error');
    status.textContent = 'Loading…';
    content.setAttribute('aria-busy', 'true');
    agenda.replaceChildren();
    try {
      const result = await auth.fetch('/api/campaigns/calendar?' + query);
      if (version !== generation) return;
      if (!result.data.length && page > 1) return load(result.pagination.totalPages || 1);
      draw(result);
      const total = result.pagination.total;
      download.disabled = download.hidden = help.hidden = !total;
      help.textContent = (total === 1 ? 'Exports this booking' : 'Exports all ' + total + ' bookings') +
        ' with full dates. Imported events won’t update automatically.';
      status.textContent = '';
    } catch (error) {
      if (version !== generation) return;
      if (error.status === 401) return location.replace('login.html');
      content.hidden = true;
      status.classList.add('error');
      status.textContent = 'Unable to load the calendar. Select Refresh to try again.';
    } finally {
      if (version === generation) content.removeAttribute('aria-busy');
    }
  }

  function month(value) {
    period = value;
    content.hidden = true;
    choose('');
  }

  function step(delta) {
    const first = new Date(period + '-01');
    first.setUTCMonth(first.getUTCMonth() + delta);
    month(first.toISOString().slice(0, 7));
  }

  // Let keyboard users cross an entire week without tabbing through every date.
  grid.addEventListener('keydown', event => {
    const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (!Object.hasOwn(offsets, event.key)) return;
    event.preventDefault();
    const index = Number(event.target.dataset.day.slice(-2)) - 1 + offsets[event.key];
    const next = grid.children[index];
    if (!next) return;
    event.target.tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  });
  picker.addEventListener('change', () => {
    if (picker.checkValidity()) month(picker.value);
    else picker.value = period;
  });
  byId('previous').addEventListener('click', () => step(-1));
  byId('next').addEventListener('click', () => step(1));
  byId('today').addEventListener('click', () => choose(utcToday()));
  byId('all').addEventListener('click', () => choose(''));
  byId('refresh').addEventListener('click', () => load(page));
  role.addEventListener('change', () => {
    platform.replaceChildren(new Option('All platforms', ''));
    load();
  });
  platform.addEventListener('change', () => load());
  return () => load(page);
}
