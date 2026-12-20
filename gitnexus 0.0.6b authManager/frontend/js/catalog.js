import { listing, element, paginate } from './listing.js';

const form = document.getElementById('search');
const list = document.getElementById('results');
const message = document.getElementById('result-count');
let current;

async function search(page = 1) {
  current?.abort();
  current = new AbortController();
  const params = new URLSearchParams(new FormData(form));
  params.set('page', page);
  params.set('limit', 6);
  message.textContent = 'Searching…';
  try {
    const response = await fetch('/api/platforms/search?' + params, { signal: current.signal });
    if (!response.ok) throw new Error();
    const { data, pagination } = await response.json();
    message.textContent = pagination.total + (pagination.total === 1 ? ' platform' : ' platforms');
    list.replaceChildren();
    for (const item of data) list.append(listing(item));
    if (!data.length) list.append(element('p', params.get('q') || params.get('type')
      ? 'No matching platforms. Try another search.' : 'Approved platforms will appear here.', 'empty'));
    paginate(list, pagination, search);
  } catch (error) {
    if (error.name === 'AbortError') return;
    list.replaceChildren();
    message.textContent = 'Could not load platforms. Please try again.';
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  search();
});
search();
