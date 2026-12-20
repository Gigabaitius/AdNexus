import auth from './authManager.js';
import { button, element, periodDays } from './listing.js';
import { calendar } from './calendar.js';

const units = { cpm: 'Impressions', cpc: 'Clicks', cpa: 'Actions' };

function offerForm(item, send) {
  const offer = item.proposal;
  const form = element('form');
  const fields = element('div', null, 'fields');
  const unit = units[item.metric ?? item.pricing_model];
  const period = periodDays[item.price_period];

  function input(label, name, options) {
    const field = element('input');
    Object.assign(field, { name, required: true, ...options, value: offer?.[name] ?? '' });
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
  const estimate = element('p', null, 'metrics');
  estimate.setAttribute('aria-live', 'polite');

  function update() {
    price.placeholder = 'Use rate';
    end.min = start.value || dates.min;
    const days = (end.valueAsNumber - start.valueAsNumber) / 86400000 + 1;
    const rule = period > 1 ? ' Use whole periods of ' + period + ' days.' : '';
    end.setCustomValidity('');
    if (!days || days < 1 || (period && days % period)) {
      estimate.textContent = 'Both dates are included.' + rule;
      if (days > 0) end.setCustomValidity(rule.trim());
      return;
    }
    const cents = n => BigInt(Math.round(Number(n) * 100));
    let total = period ? cents(item.unit_price) * BigInt(days / period) : 0n;
    if (unit) {
      if (!volume.value || !volume.validity.valid) {
        estimate.textContent = 'Enter planned ' + unit.toLowerCase() + ' to calculate the rate.';
        return;
      }
      const charge = cents(item.metric_rate ?? item.unit_price) * BigInt(volume.valueAsNumber);
      total += (item.metric ?? item.pricing_model) === 'cpm' ? (charge + 500n) / 1000n : charge;
    }
    const amount = (Number(total) / 100).toFixed(2);
    estimate.textContent = days + (days === 1 ? ' day' : ' days') + ' · Calculated total ' + amount + ' ' + item.currency;
    price.placeholder = amount;
  }

  function pick(day) {
    if (!start.value || end.value || day < start.value) {
      start.value = day;
      end.value = '';
    } else end.value = day;
    update();
  }

  const submit = element('button', offer ? 'Send revised offer' : 'Send offer', 'primary');
  form.append(calendar(item.platform_id, { start: item.start_date, end: item.end_date, pick, range: { start, end } }),
    fields, estimate, element('p', 'Leave the total blank to use the calculated price. Dates remain open until confirmed.'));
  const actions = element('div', null, 'listing-actions');
  actions.append(submit);
  form.append(actions);
  form.addEventListener('input', update);
  form.addEventListener('submit', event => {
    event.preventDefault();
    send('proposals', { previous_id: offer?.id ?? null, start_date: start.value, end_date: end.value,
      volume: volume?.valueAsNumber, agreed_price: price.value ? price.valueAsNumber : undefined });
  });
  update();
  return form;
}

export function bookingPanel(item, refresh) {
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
    } finally {
      buttons.forEach(b => { b.disabled = false; });
    }
  }

  if (offer) {
    const heading = item.booking_id ? 'Booking #' + item.booking_id : offer.mine ? 'Your offer' : 'Received offer';
    const unit = units[item.metric ?? item.pricing_model];
    const volume = offer.volume ? ' · ' + offer.volume + ' ' + unit.toLowerCase() : '';
    panel.append(element('strong', heading + ' · ' + offer.agreed_price.toFixed(2) + ' ' + item.currency),
      element('p', (item.booking_start || offer.start_date) + ' — ' + (item.booking_end || offer.end_date) + volume));
    if (item.booking_id) {
      const link = element('a', 'View booking');
      link.href = '#bookings/' + item.booking_id;
      const message = item.status === 'cancelled' ? 'Booking cancelled. Dates released.' : 'Dates reserved. No payment taken.';
      panel.append(element('p', message), link);
      return panel;
    }
    panel.append(element('p', 'Calculated total ' + offer.calculated_total.toFixed(2) + ' ' + item.currency));
    if (offer.mine) panel.append(element('p', 'Waiting for the other party to confirm or revise.'));
    else {
      const row = element('div', null, 'listing-actions');
      row.append(button('Confirm booking', () => send('book', { proposal_id: offer.id }), 'primary'));
      panel.append(row);
    }
  }
  const editor = element('details');
  editor.append(element('summary', offer ? 'Revise terms' : 'Propose dates and price'), offerForm(item, send));
  panel.append(editor, status);
  return panel;
}
