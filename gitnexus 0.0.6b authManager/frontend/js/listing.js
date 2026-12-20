export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function button(text, onClick, className = 'secondary') {
  const node = element('button', text, className);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

function rate(pricing) {
  const model = pricing.pricing_model || pricing.model;
  const keys = model === 'flat_rate' ? ['flat_daily', 'flat_weekly', 'flat_monthly']
    : model === 'hybrid' ? ['cpm', 'cpc', 'cpa'] : [model];
  return keys.map(key => {
    const price = pricing['price_' + key] ?? pricing[key];
    return price ? [price, pricing.currency, key.replace('_', ' ').toUpperCase()].join(' ') : '';
  }).filter(Boolean).join(' / ');
}

export function listing(item) {
  const card = element('article', null, 'listing');
  const top = element('div', null, 'row');
  top.append(element('h3', item.name));
  if (item.status) top.append(element('span', item.status.replaceAll('_', ' '), 'badge ' + item.status));
  card.append(top);
  if (/^https?:\/\//i.test(item.url)) {
    const link = element('a', item.url);
    link.href = item.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    card.append(link);
  }
  if (item.description) card.append(element('p', item.description));
  const size = item.metrics?.audience_size ?? item.audience?.size ?? item.audience_size;
  const summary = [item.type.replaceAll('_', ' '), 'Audience ' + Number(size || 0).toLocaleString(), rate(item.pricing || item)];
  card.append(element('p', summary.filter(Boolean).join('  ·  '), 'metrics'));
  if (item.verification_status === 'verified') card.append(element('p', '✓ Ownership verified', 'owner-verified'));
  if (item.moderation_notes) card.append(element('p', item.moderation_notes, 'notes'));
  return card;
}

export function paginate(holder, pagination, load) {
  const { page, totalPages } = pagination;
  if (totalPages <= 1) return;
  const nav = element('div', null, 'row');
  if (page > 1) nav.append(button('Previous', () => load(page - 1)));
  nav.append(element('p', page + ' / ' + totalPages));
  if (page < totalPages) nav.append(button('Next', () => load(page + 1)));
  holder.append(nav);
}
