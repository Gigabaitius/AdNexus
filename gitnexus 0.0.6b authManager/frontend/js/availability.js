export function periodHint(option) {
  const {slot, reason, required_days: days, earliest_start: first} = option;
  if (slot) return 'First available · ' + slot.start_date + ' — ' + slot.end_date +
    ' UTC · ' + days + (days === 1 ? ' day' : ' days') + '. Not reserved.';
  if (reason === 'duration' && days > option.maximum_days) return 'This offer needs ' + days +
    ' days. The platform now allows at most ' + option.maximum_days + '. Ask the owner to review the limit.';
  if (reason === 'duration') return 'No full booking period fits. Needs ' + days +
    (days === 1 ? ' day' : ' days') + ' starting on or after ' + first + ' UTC. Review the campaign dates and lead time.';
  if (reason === 'schedule') return 'The weekly schedule never allows ' + days +
    ' consecutive days. Ask the owner about opening more days or choose another platform.';
  if (reason === 'occupied') return 'No room for ' + days + (days === 1 ? ' day' : ' consecutive days') +
    '. Check again after dates reopen or choose another period.';
  return 'Platform unavailable. Check again when the owner resumes orders.';
}

export function changedTerms(option) {
  const labels = {
    dates: 'The proposed dates no longer fit. Choose new dates.',
    listing: 'Platform details changed. Check ' + option.url + ' and send a new offer to continue.',
    address: 'Platform address changed to ' + option.url + '. Review it before sending revised terms.',
    minimum: 'Raise the offer to at least ' + option.minimum_budget + ' ' + option.currency + '.',
    currency: 'The minimum is in another currency. Ask the owner to review it or start a new campaign.',
    unavailable: 'Refresh requests to check whether the platform is accepting orders.'
  };
  return option.conflicts.map(key => labels[key]).join(' ');
}
