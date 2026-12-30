import { completionText } from './acceptanceTerms.js';
import auth from './authManager.js';
import { saveDownload } from './download.js';
import { element, paginate } from './listing.js';

const byId = id => document.getElementById(id);
const columns = { impressions: 'Impressions', clicks: 'Clicks', conversions: 'Actions',
  ctr: 'CTR', conversion_rate: 'Action rate' };
const number = value => value.toLocaleString('en-US');
const percent = value => value === null ? '—' : number(value) + '%';

function platform(row) {
  const cell = element('th');
  cell.scope = 'row';
  const link = element('a', row.platform_name);
  link.href = '#bookings/' + row.booking_id;
  const dates = row.start_date === row.end_date ? row.start_date : row.start_date + ' – ' + row.end_date;
  const price = 'Accepted ' + row.accepted_amount + ' ' + row.currency +
    (row.accepted_amount !== row.agreed_price ? ' of ' + row.agreed_price + ' ' + row.currency : '');
  const target = row.plan
    ? completionText(row.comparison) + ' of ' + number(row.plan.target) + ' ' + columns[row.plan.field].toLowerCase()
    : 'Fixed fee';
  cell.append(link, element('small', row.ad_format + ' · ' + price), element('small', dates),
    element('small', target, 'platform-target'));
  return cell;
}

function resultRow(item, heading, sort) {
  const row = element('tr');
  row.append(heading);
  for (const [key, name] of Object.entries(columns)) {
    const isRate = key === 'ctr' || key === 'conversion_rate';
    const value = isRate ? percent(item[key]) : number(item[key]);
    const cell = element('td', null, key === sort ? 'ranked' : '');
    cell.append(element('span', name), document.createTextNode(value));
    row.append(cell);
  }
  return row;
}

function comparisonTable(result, sort) {
  const table = element('table');
  table.setAttribute('aria-label', 'Confirmed results by platform');
  const headers = table.createTHead().insertRow();
  headers.append(element('th', 'Platform'));
  for (const [key, name] of Object.entries(columns)) {
    const heading = element('th', name + (key === sort ? ' ↓' : ''));
    heading.scope = 'col';
    if (key === sort) heading.setAttribute('aria-sort', 'descending');
    headers.append(heading);
  }
  const body = table.createTBody();
  for (const item of result.data) body.append(resultRow(item, platform(item), sort));
  table.createTFoot().append(resultRow(result.totals, element('th', 'All matching platforms'), sort));
  return table;
}

export function setupComparison() {
  const panel = byId('campaign-comparison');
  const filters = byId('comparison-filters');
  const list = byId('comparison-list');
  const status = byId('comparison-status');
  const count = byId('comparison-count');
  const download = byId('download-results');
  let campaignId, endpoint, query;
  let generation = 0;
  let downloading = false;
  let hasResults = false;

  function message(text, error = false) {
    status.classList.toggle('error', error);
    status.textContent = text;
  }

  function selected() {
    return new URLSearchParams([...new FormData(filters)].filter(([, value]) => value));
  }

  function pending() {
    return !query || selected().toString() !== query.toString();
  }

  function enableDownload() {
    download.disabled = !hasResults || downloading || pending();
  }

  function fail(error) {
    if (error.status === 401) return location.replace('login.html');
    message(error.message || 'Please try again.', true);
  }

  async function load(page = 1) {
    const version = ++generation;
    list.replaceChildren();
    count.textContent = '';
    hasResults = false;
    enableDownload();
    message('Loading…');
    try {
      const result = await auth.fetch(endpoint + '?' + query + '&page=' + page);
      if (version !== generation) return;
      hasResults = result.totals.count > 0;
      if (!hasResults) {
        message('No confirmed reports match these filters.');
        return;
      }
      const total = result.totals.count;
      count.textContent = number(total) + (total === 1 ? ' platform' : ' platforms');
      list.append(comparisonTable(result, query.get('sort')));
      paginate(list, result.pagination, load);
      list.append(element('p', 'Action rate is the share of clicks that led to an action. CSV includes all matching platforms.'));
      message(pending() ? 'Apply your changes to update the results.' : '');
      enableDownload();
    } catch (error) {
      if (version === generation) fail(error);
    }
  }

  filters.addEventListener('input', () => {
    filters.elements.to.setCustomValidity('');
    if (hasResults) message(pending() ? 'Apply your changes to update the results.' : '');
    enableDownload();
  });
  filters.addEventListener('submit', event => {
    event.preventDefault();
    const { from, to } = filters.elements;
    if (from.value && to.value && from.value > to.value) {
      to.setCustomValidity('Choose a date on or after the start.');
      to.reportValidity();
      return;
    }
    query = selected();
    load();
  });
  function resetFilters() {
    filters.reset();
    filters.elements.to.setCustomValidity('');
  }
  byId('clear-comparison').addEventListener('click', () => {
    resetFilters();
    query = selected();
    load();
  });
  panel.addEventListener('toggle', () => {
    if (panel.open && !query) {
      query = selected();
      load();
    }
  });

  download.addEventListener('click', async () => {
    if (download.disabled) return;
    const version = generation;
    downloading = true;
    enableDownload();
    message('Preparing CSV…');
    try {
      const blob = await auth.fetch(endpoint + '.csv?' + query, { responseType: 'blob' });
      if (version !== generation) return;
      saveDownload(blob, 'campaign-' + campaignId + '-results.csv');
      message('CSV ready.');
    } catch (error) {
      if (version === generation) fail(error);
    } finally {
      downloading = false;
      enableDownload();
    }
  });

  return draft => {
    generation++;
    campaignId = draft?.id;
    endpoint = '/api/campaigns/drafts/' + campaignId + '/results';
    panel.open = false;
    panel.hidden = !draft?.results;
    query = null;
    resetFilters();
    list.replaceChildren();
    count.textContent = '';
    hasResults = false;
    enableDownload();
    message('');
  };
}
