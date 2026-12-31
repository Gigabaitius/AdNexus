import { shortfallRule } from './acceptanceTerms.js';
import { proofWindow } from './proofWindow.js';
import { periodHint, changedTerms } from './availability.js';
import { obligations } from './negotiation.js';
import auth from './authManager.js';
import { button, element, periodDays } from './listing.js';
import { calendar } from './calendar.js';
import { placementPrice, maxTotal } from './placementPrice.mjs';

const units = { cpm: 'Impressions', cpc: 'Clicks', cpa: 'Actions' };

function offerForm(item, send, recheck) {
  const offer = item.proposal;
  const form = element('form');
  const fields = element('div', null, 'fields');
  const unit = units[item.metric ?? item.pricing_model];
  const period = periodDays[item.price_period];

  function input(label, name, options) {
    const field = element('input');
    Object.assign(field, { name, required: true, ...options, value: offer?.[name] ?? options.value ?? '' });
    const row = element('label', label);
    row.append(field);
    fields.append(row);
    return field;
  }

  const dates = { type: 'date', min: item.start_date, max: item.end_date };
  const start = input('Placement start', 'start_date', dates);
  const end = input('Placement end', 'end_date', dates);
  const volume = unit && input(unit, 'volume', { type: 'number', min: 1, max: 2147483647 });
  const price = input('Offer total (' + item.currency + ')', 'agreed_price',
    { type: 'number', min: 0.01, max: 99999999.99, step: 0.01, required: false, placeholder: 'Use rate' });
  const position = input('Placement position', 'position_name',
    { maxLength: 180, value: 'Standard placement for the selected format' });
  const lead = input('Materials due (days before start)', 'material_days', { type: 'number', min: 1, max: 90, value: 1 });
  const response = input('Response and report deadline (days)', 'response_days', { type:'number', min:1, max:30, value:3 });
  const correction = input('Correction deadline (days)', 'correction_days', { type:'number', min:1, max:30, value:3 });
  const dispute = input('Dispute and appeal window (days)', 'dispute_days', { type:'number', min:1, max:30, value:7 });
  const proof = input('Publication proof', 'proof_method', { maxLength: 300, value: 'Direct public link to the placement' });
  const reference = input('Allow a post ID or private proof instead of a public link', 'allow_reference',
    { type: 'checkbox', required: false, checked: offer?.allow_reference === true });
  const acceptance = input('Acceptance criteria', 'acceptance',
    { maxLength: 500, value: 'Approved ad at the agreed position for the entire booked period' });
  const basis = element('select');
  basis.name = 'acceptance_basis';
  basis.add(new Option('Placement for an agreed fee', 'placement'));
  if (unit) basis.add(new Option('Agreed result', 'volume'));
  basis.value = offer?.acceptance_basis || 'placement';
  const basisLabel = element('label', 'Basis for acceptance');
  basisLabel.append(basis);
  fields.append(basisLabel);
  const source = input('Agreed source of figures', 'measurement_source',
    { maxLength: 200, value: 'Publisher declaration' });
  const expires = input('Offer valid through (UTC, optional)', 'valid_until',
    { type: 'date', min: new Date().toISOString().slice(0, 10), max: item.negotiate_until, required: false });
  expires.value = '';
  const cutoff = element('p');
  const estimate = element('p', null, 'metrics');
  estimate.setAttribute('aria-live', 'polite');

  function update() {
    source.setCustomValidity(basis.value === 'volume' && source.value.trim().toLowerCase() === 'publisher declaration'
      ? 'Name the dashboard or records used to measure the agreed volume.' : '');
    price.placeholder = 'Use rate';
    if (start.value && lead.valueAsNumber > 0 && lead.valueAsNumber <= 90) {
      const due = new Date(Date.parse(start.value) - lead.valueAsNumber * 86400000).toISOString().slice(0, 10);
      const limit = Math.max(lead.valueAsNumber, item.availability.advance_days || 1);
      const latest = new Date(Date.parse(start.value) - limit * 86400000).toISOString().slice(0, 10);
      expires.max = latest < item.negotiate_until ? latest : item.negotiate_until;
      cutoff.textContent = 'Materials due by ' + due + ' UTC. Leave expiry blank for the latest permitted reply date.';
    } else cutoff.textContent = '';
    end.min = start.value || dates.min;
    const days = (end.valueAsNumber - start.valueAsNumber) / 86400000 + 1;
    const rule = period > 1 ? ' Use whole periods of ' + period + ' days.' : '';
    end.setCustomValidity('');
    if (!days || days < 1 || (period && days % period)) {
      estimate.textContent = 'Both dates are included.' + rule;
      if (days > 0) end.setCustomValidity(rule.trim());
      return;
    }
    cutoff.textContent += ' ' + proofWindow(start.value, end.value);
    if (unit && (!volume.value || !volume.validity.valid)) {
      estimate.textContent = 'Enter planned ' + unit.toLowerCase() + ' to calculate the rate.';
      return;
    }
    const { fixed, total } = placementPrice(item, days, volume?.valueAsNumber);
    if (total <= 0n || total > maxTotal) {
      const error = total <= 0n ? 'The total rounds to zero. Increase the volume.'
        : 'The calculated total exceeds the limit. Reduce the volume or period.';
      end.setCustomValidity(error);
      estimate.textContent = error;
      return;
    }
    const amount = (Number(total) / 100).toFixed(2);
    estimate.textContent = days + (days === 1 ? ' day' : ' days') + ' · Calculated total ' + amount + ' ' + item.currency;
    if (period && unit) estimate.textContent += ' · Fixed ' + (Number(fixed) / 100).toFixed(2) +
      ' + usage ' + (Number(total - fixed) / 100).toFixed(2) + ' ' + item.currency;
    price.placeholder = amount;
  }

  function pick(day) {
    if (!start.value || end.value || day < start.value) {
      start.value = day;
      end.value = '';
    } else end.value = day;
    update();
  }

  const use = button('Use available dates', () => {
    const { slot } = item.availability;
    if (!slot) return;
    start.value = slot.start_date;
    end.value = slot.end_date;
    start.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const check = button('Find available dates', () => {
    if (lead.reportValidity()) recheck(lead.valueAsNumber);
  });
  const tools = element('div', null, 'listing-actions');
  tools.append(use, check);
  const submit = element('button', offer ? 'Send revised offer' : 'Send offer', 'primary');
  form.append(tools, calendar(item.platform_id, { start: item.start_date, end: item.end_date, pick, range: { start, end } }),
    fields, cutoff, estimate, element('p', 'The agreed total caps acceptance. Leave it blank for the calculated price. Measurement covers the booked dates in UTC. Dates remain open until confirmed.'));
  if (unit) form.append(element('p', shortfallRule, 'notes'));
  const actions = element('div', null, 'listing-actions');
  actions.append(submit);
  form.append(actions);
  form.addEventListener('input', update);
  form.addEventListener('submit', event => {
    event.preventDefault();
    send('proposals', { platform_version: item.platform_version, previous_id: offer?.id ?? null, start_date: start.value, end_date: end.value,
      response_days: response.valueAsNumber, correction_days: correction.valueAsNumber, dispute_days: dispute.valueAsNumber,
      position_name: position.value.trim(), material_days: lead.valueAsNumber, proof_method: proof.value.trim(), allow_reference: reference.checked,
      acceptance_basis: basis.value, measurement_source: source.value.trim(),
      acceptance: acceptance.value.trim(), valid_until: expires.value || undefined,
      volume: volume?.valueAsNumber, agreed_price: price.value ? price.valueAsNumber : undefined });
  });
  function sync() {
    use.hidden = !item.availability.slot || lead.valueAsNumber !== item.checkedLead;
    update();
  }
  lead.addEventListener('input', sync);
  sync();
  return {form, sync, lead};

}

export function bookingPanel(item, refresh, incoming) {
  const panel = element('div', null, 'booking');
  const status = element('p', null, 'error');
  status.setAttribute('role', 'status');
  const offer = item.proposal;

  async function send(action, body) {
    const buttons = panel.querySelectorAll('button:enabled');
    buttons.forEach(b => { b.disabled = true; });
    status.textContent = '';
    try {
      await auth.fetch('/api/campaigns/requests/' + item.id + '/' + action,
        { method: 'POST', body: JSON.stringify(body) });
      await refresh();
    } catch (error) {
      status.textContent = error.message;
      if ([400,409].includes(error.status)) await recheck(controls.lead.valueAsNumber, true);
    } finally {
      buttons.forEach(b => { b.disabled = false; });
    }
  }

  let confirm;
  if (offer) {
    const heading = item.booking_id ? 'Booking #' + item.booking_id : offer.mine ? 'Your offer' : 'Received offer';
    const unit = units[item.metric ?? item.pricing_model];
    const volume = offer.volume ? ' · ' + offer.volume + ' ' + unit.toLowerCase() : '';
    panel.append(element('strong', heading + ' · ' + offer.agreed_price.toFixed(2) + ' ' + item.currency),
      element('p', (item.booking_start || offer.start_date) + ' — ' + (item.booking_end || offer.end_date) + volume));
    panel.append(obligations({ ...offer, start_date: item.booking_start || offer.start_date,
      end_date: item.booking_end || offer.end_date }));
    if (item.booking_id) {
      const link = element('a', 'View booking');
      link.href = '#bookings/' + item.booking_id;
      const message = item.status === 'failed' ? 'Not fulfilled. Dates released.' :
        item.status === 'cancelled' ? 'Booking cancelled. Dates released.' : 'Dates reserved. No payment taken.';
      panel.append(element('p', message), link);
      return panel;
    }
    panel.append(element('p', 'Calculated total ' + offer.calculated_total.toFixed(2) + ' ' + item.currency));
    if (offer.expired) panel.append(element('p', 'Confirmation unavailable. Revise the terms.'));
    else if (offer.mine) panel.append(element('p', 'Waiting for the other party to confirm or revise.'));
    else {
      const row = element('div', null, 'listing-actions');
      confirm = button('Confirm booking', () => send('book', { proposal_id: offer.id }), 'primary');
      row.append(confirm);
      panel.append(row);
    }
  }
  const hint = element('p');
  const limits = element('p', null, 'metrics');
  const warning = element('p', null, 'error');
  hint.setAttribute('role','status');
  item.checkedLead = offer?.material_days || 1;
  const controls = offerForm(item, send, recheck);
  const editor = element('details');
  editor.append(element('summary', offer ? 'Revise terms' : 'Propose dates and price'), controls.form);
  panel.append(limits, hint, warning, editor, status);
  function show() {
    const option = item.availability;
    limits.textContent = option.reason === 'unavailable' ? '' :
      'Current limits · Maximum ' + option.maximum_days + (option.maximum_days === 1 ? ' day' : ' days') +
      ' · Advance notice ' + option.advance_days + (option.advance_days === 1 ? ' day' : ' days') +
      ' · Minimum ' + option.minimum_budget + ' ' + option.currency;
    hint.textContent = periodHint(option);
    warning.textContent = changedTerms(option);
    if (confirm) confirm.hidden = Boolean(warning.textContent);
    controls.sync();
  }
  let sequence = 0;
  async function recheck(days, preserveError = false) {
    const version = ++sequence;
    if (!preserveError) status.textContent = '';
    hint.textContent = 'Checking available dates…';
    const query = new URLSearchParams({box: incoming ? 'incoming' : 'sent', id:item.id, material_days:days});
    try {
      const {data} = await auth.fetch('/api/campaigns/requests?' + query);
      if (version !== sequence) return;
      const latest = data[0];
      if (!latest?.availability || latest.platform_version !== item.platform_version ||
          latest.proposal?.id !== offer?.id || latest.proposal?.expired !== offer?.expired) {
        if (confirm) confirm.hidden = true;
        hint.textContent = 'Request changed. Copy any edits you need, then refresh requests to review the latest terms.';
        return;
      }
      item.availability = latest.availability;
      item.checkedLead = days;
      show();
      if (preserveError) editor.open = true;
    } catch (error) {
      if (version === sequence) hint.textContent = 'Could not check dates. Try again.';
    }
  }
  show();
  return panel;
}
