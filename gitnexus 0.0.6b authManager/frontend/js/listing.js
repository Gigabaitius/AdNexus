import { periodDays } from './placementPrice.mjs';
export { periodDays };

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

export function rate(pricing) {
  const model = pricing.pricing_model || pricing.model;
  const amount = key => pricing['price_' + key] ?? pricing[key];
  const unit = pricing.currency;
  if (!model) return '';
  if (!['flat_rate', 'hybrid'].includes(model)) {
    const price = pricing.unit_price ?? amount(model);
    return price ? [price, unit, model.toUpperCase()].join(' ') : '';
  }
  const period = pricing.price_period ?? pricing.period ?? Object.keys(periodDays).find(k => amount('flat_' + k) > 0);
  const base = pricing.unit_price ?? amount('flat_' + period);
  if (!base) return '';
  const label = period === 'daily' ? 'day' : periodDays[period] + ' days';
  const fixed = base + ' ' + unit + ' / ' + label;
  if (model === 'flat_rate') return fixed;
  const metric = pricing.metric ?? ['cpm','cpc','cpa'].find(k => amount(k) > 0);
  const extra = pricing.metric_rate ?? amount(metric);
  return extra ? fixed + ' + ' + [extra, unit, metric.toUpperCase()].join(' ') : '';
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
  if (item.verification_status === 'verified') card.append(element('p', '✓ Ownership verified · Access to this platform only', 'owner-verified'));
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

export function reviewText(entry) {
  const box = element('div',null,'review-text');
  const scores = entry.owner_score ? 'Platform ' + entry.score + '/5 · Owner ' + entry.owner_score + '/5'
    : 'Advertiser ' + entry.score + '/5';
  box.append(element('strong',scores),element('p',entry.body));
  return box;
}

export function reputationSummary(data, advertiser = false) {
  if (!data) return document.createDocumentFragment();
  const panel = element('details',null,'reputation');
  const subject = advertiser ? 'Advertiser' : 'Platform';
  const rating = data.count ? data.rating + '/5' + (advertiser ? '' : ' · Owner ' + data.owner_rating + '/5')
    + ' · ' + data.count + (data.count === 1 ? ' verified review' : ' verified reviews') : 'Not enough data';
  panel.append(element('summary',subject + ' · ' + rating),
    element('p','Reliability · ' + data.since + ' – ' + data.until + ' UTC','metrics'));
  const stats = advertiser ? [['material','Materials on time'],['decision','Decisions on time']]
    : [['proof','Publication evidence on time'],['completed','Price accepted in full']];
  for (const [key,label] of stats) {
    const total = data.facts[key + '_total'];
    const fraction = total ? data.facts[key] + ' of ' + total : 'Not enough data';
    panel.append(element('p',label + ' · ' + fraction));
  }
  if (data.facts.failures) panel.append(element('p','Failed placements with assigned responsibility · ' + data.facts.failures));
  if (data.count) panel.append(element('h4','Latest reviews · all time'),...data.latest.map(reviewText));
  return panel;
}
