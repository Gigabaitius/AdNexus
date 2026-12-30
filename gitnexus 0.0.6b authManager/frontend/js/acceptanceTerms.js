import { element } from './listing.js';

const units = { cpm: 'impressions', cpc: 'clicks', cpa: 'actions' };
export const shortfallRule = 'Below target, request corrections, open a dispute or explicitly accept the amount with a reason. No automatic price cut.';

export function acceptanceTerms(terms, start = terms.start_date, end = terms.end_date) {
  const box = element('div', null, 'acceptance-terms');
  const unit = units[terms.metric ?? terms.pricing_model];
  const basis = terms.acceptance_basis === 'volume' ? 'Agreed result' : 'Placement for an agreed fee';
  const money = n => Number(n).toFixed(2) + ' ' + terms.currency;
  if (terms.acceptance_basis) {
    box.append(element('strong', basis + ' · Price cap ' + money(terms.agreed_price)));
    if (terms.fixed_total != null && terms.volume && Number(terms.fixed_total) > 0) {
      box.append(element('p', 'Rate calculation · Fixed ' + money(terms.fixed_total) +
        ' + usage ' + money(terms.calculated_total - terms.fixed_total)));
    }
    box.append(element('p', 'Measurement · ' + start + ' — ' + end + ' UTC · ' + terms.measurement_source));
  } else {
    box.append(element('p', 'Original terms apply. See the agreed acceptance criteria.'));
  }
  if (terms.volume && unit) {
    const target = terms.acceptance_basis === 'volume' ? 'Committed volume' : 'Plan';
    box.append(element('p', target + ' · ' + terms.volume.toLocaleString('en-GB') + ' ' + unit),
      element('p', shortfallRule, 'notes'));
  }
  return box;
}

// Preserve the distinction between meeting the target and rounding to it.
export function completionText(stats) {
  if (stats.completion === 100 && stats.difference !== 0) return stats.difference < 0 ? '<100%' : '>100%';
  return stats.completion.toLocaleString('en-US') + '%';
}

export function volumeSummary(terms, report) {
  const key = { cpm:'impressions', cpc:'clicks', cpa:'conversions' }[terms.metric];
  if (!key || !terms.volume) return '';
  const count = n => n == null ? '—' : n.toLocaleString('en-GB');
  const confirmed = report?.status === 'confirmed' ? report[key] : null;
  return units[terms.metric] + ' · Target ' + count(terms.volume) + ' · Reported ' +
    count(report?.[key]) + ' · Confirmed ' + count(confirmed);
}
