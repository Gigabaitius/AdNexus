import { incidentHistory } from './delivery.js';
import { acceptanceTerms, volumeSummary, completionText } from './acceptanceTerms.js';
import { element } from './listing.js';
import { field, timestamp, appendDecision, reviewPanel } from './bookingReview.js';

const labels = {
  awaiting_end: 'Awaiting end', disputed: 'Locked for settlement',
  awaiting_publication: 'Awaiting publication', ready: 'Ready for report', submitted: 'Awaiting review',
  changes_requested: 'Corrections requested', confirmed: 'Confirmed', unavailable: 'Unavailable'
};
const names = { impressions: 'Impressions', clicks: 'Clicks', conversions: 'Actions' };
const number = value => value.toLocaleString('en-US');
const percent = value => value === null ? '—' : number(value) + '%';

function figures(entry) {
  const block = element('div', null, 'report-figures');
  const list = element('dl');
  for (const [key, name] of Object.entries(names)) {
    const cell = element('div');
    cell.append(element('dt', name), element('dd', number(entry[key])));
    list.append(cell);
  }
  block.append(list, element('p', 'CTR ' + percent(entry.ctr) + ' · Click-to-action rate ' + percent(entry.conversion_rate)));
  return block;
}

export function campaignResults(results) {
  const block = element('section', null, 'campaign-results');
  const title = results.count === 1 ? '1 confirmed report' : number(results.count) + ' confirmed reports';
  block.append(element('strong', title), figures(results));
  return block;
}

function comparison(plan, stats) {
  const name = names[plan.field];
  const block = element('div', null, 'report-goal');
  const row = element('div', null, 'row');
  const delta = stats.difference;
  const rate = completionText(stats);
  const difference = delta === 0 ? 'Target met'
    : number(Math.abs(delta)) + (delta > 0 ? ' above target' : ' below target');
  row.append(element('strong', name + ' · ' + number(stats.actual) + ' of ' + number(plan.target)),
    element('strong', rate, delta >= 0 ? 'met' : 'below'));
  const progress = element('progress');
  progress.max = plan.target;
  progress.value = Math.min(stats.actual, plan.target);
  progress.setAttribute('aria-label', name + ' target');
  progress.setAttribute('aria-valuetext', rate + ' · ' + difference);
  block.append(row, progress, element('span', difference));
  return block;
}

function submission(entry, result) {
  const card = element('div', null, 'publication-entry report-entry');
  const sent = element('div', null, 'row');
  sent.append(element('strong', 'Publisher · Report ' + entry.version), timestamp(entry.submitted_at));
  card.append(sent, figures(entry), element('p','Source · ' + entry.source),
    element('strong', 'Amount for acceptance · ' + Number(entry.proposed_amount ?? result.agreed_price).toFixed(2) + ' ' + result.currency));
  if (entry.acceptance_checked) card.append(element('p','Amount explicitly accepted' +
    (entry.acceptance_event_id ? ' · Reviewed through event #' + entry.acceptance_event_id : ''),'notes'));
  if (entry.comparison) {
    card.append(element('p', volumeSummary(result, entry)), comparison(result.plan, entry.comparison));
  }
  appendDecision(card, entry);
  return card;
}

function reportForm(result, send) {
  const form = element('form');
  const previous = result.data[0];
  const values = element('div', null, 'report-inputs');
  form.append(values);
  const fields = {};
  for (const [key, name] of Object.entries(names)) {
    fields[key] = field(values, name, 'input', { type: 'number', min: 0, max: 2147483647,
      required: true, step: 1, inputMode: 'numeric', value: previous?.[key] ?? '' });
  }
  const { impressions, clicks, conversions } = fields;
  form.addEventListener('input', () => {
    clicks.setCustomValidity(clicks.valueAsNumber > impressions.valueAsNumber ? 'Clicks cannot exceed impressions.' : '');
    conversions.setCustomValidity(conversions.valueAsNumber > clicks.valueAsNumber ? 'Actions cannot exceed clicks.' : '');
  });
  const source = field(form, 'Source of figures', 'input', { maxLength:200, required:true,
    value: previous?.source || result.measurement_source || 'Publisher declaration' });
  if (result.acceptance_basis === 'volume') source.readOnly = true;
  const amount = field(form, 'Amount for acceptance (' + result.currency + ')', 'input',
    { type:'number', step:0.01, min:0.01, max:result.agreed_price, required:true,
      value:previous?.proposed_amount ?? result.agreed_price });
  form.append(element('p','For a reduced amount, identify the records or agreement in Source of figures and explain the difference below.'));
  const note = field(form, 'Publisher note (optional)', 'textarea', { rows: 2, maxLength: 500,
    placeholder: 'Required for a reduced amount', value: previous?.note || '' });
  function checkAmount() {
    const reduced = amount.valueAsNumber < Number(result.agreed_price);
    note.required = reduced;
    source.setCustomValidity(reduced && source.value.trim().toLowerCase() === 'publisher declaration'
      ? 'Identify the records or agreement supporting the reduced amount.' : '');
  }
  form.addEventListener('input',checkAmount);
  checkAmount();
  const actions = element('div', null, 'listing-actions');
  actions.append(element('button', previous ? 'Resubmit report' : 'Send report', 'primary'));
  form.append(actions);
  form.addEventListener('submit', event => {
    event.preventDefault();
    send('', { previous_id: previous?.id ?? null, publication_id: result.publication_id,
      impressions: impressions.valueAsNumber, clicks: clicks.valueAsNumber, conversions: conversions.valueAsNumber,
      source: source.value.trim(), proposed_amount: amount.valueAsNumber, note: note.value }, 'Report sent to the advertiser');
  });
  return form;
}

function render(content, result, send) {
  const { plan, report_status: state } = result;
  const current = result.data[0];
  const publisher = result.role === 'publisher';
  const hints = {
    awaiting_end: 'The placement is still running. Final reporting opens on ' + result.report_from + ' UTC.',
    disputed: 'See Settlement and disputes for the evidence and decision.',
    awaiting_publication: 'The advertiser must confirm the publication before the publisher can report results.',
    ready: publisher ? 'Enter the totals for this placement. Count at most one click per impression and one action per click.'
      : 'Waiting for the publisher to send the placement results.',
    submitted: publisher ? 'The advertiser will review your figures.'
      : 'Check the figures and the accepted amount. Confirmation closes the placement and releases any unused reserve. Open a dispute before confirming if you disagree.',
    changes_requested: publisher ? 'Update the totals below. Previous submissions stay in the history.'
      : 'Waiting for the publisher to correct the report.',
    confirmed: 'These figures are included in the campaign results. Confirmation does not trigger a payment.',
    unavailable: 'Reporting is unavailable for this booking.'
  };
  content.append(acceptanceTerms(result));
  if (!plan) content.append(element('p', 'Fixed fee · No volume target'));
  else if (!current) content.append(element('h4',
    'Target · ' + number(plan.target) + ' ' + names[plan.field].toLowerCase(), 'ad-version'));
  content.append(element('p', hints[state]));
  if (current) content.append(submission(current, result));
  if (result.incident) content.append(incidentHistory(result.incident));
  if (publisher && ['ready', 'changes_requested'].includes(state)) content.append(reportForm(result, send));
}

export function reportPanel(item, direct, onChange, recover) {
  return reviewPanel(item, direct, onChange, { kind: 'report', title: 'Performance report', labels, render, submission, recover });
}
