// Shared by the browser's offer form, the booking service and replacements.
// Both source amounts and the final amount have at most two decimal places.
export const cents = amount => BigInt(Math.round(Number(amount) * 100));
export const maxTotal = 9999999999n;
export const periodDays = { daily: 1, weekly: 7, monthly: 30 };

// Accept either a catalogue quote or the tariff frozen on a request.
export function placementPrice(terms, days, volume = 0) {
  const rate = terms.unit_price ?? terms.rate;
  const period = periodDays[terms.price_period ?? terms.period];
  const fixed = period ? cents(rate) * BigInt(days / period) : 0n;
  const metric = terms.metric ?? terms.pricing_model ?? terms.model;
  const charge = metric === 'flat_rate' ? 0n : cents(terms.metric_rate ?? terms.metricRate ?? rate) * BigInt(volume);
  return { fixed, total: fixed + (metric === 'cpm' ? (charge + 500n) / 1000n : charge) };
}

// Rounded charges are monotone. Find the last volume the booking service
// permits, including CPM rounding ties and any fixed part of a hybrid rate.
export function maxVolume(terms, days, available) {
  let low = 0, high = 2147483647;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const { total } = placementPrice(terms, days, mid);
    if (total <= available && total <= maxTotal) low = mid;
    else high = mid - 1;
  }
  return low && placementPrice(terms, days, low).total > 0n ? low : 0;
}
