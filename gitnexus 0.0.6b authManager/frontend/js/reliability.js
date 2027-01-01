import auth from './authManager.js';
import { feedbackPanel } from './reputation.js';
import { button, element } from './listing.js';

const outcomes = {
  open:'In progress', cancelled:'Cancelled', disputed:'Under review', appealable:'Open to appeal',
  appeal:'Under appeal', fulfilled:'Accepted in full', partial:'Partially accepted', failed:'Not fulfilled'
};
const exclusions = {
  previous_listing:'The platform changed. This booking stays with the original participants.',
  outside_period:'The final decision falls outside the 365-day window.',
  unassigned:'Responsibility for the failure was not established.',
  cancelled:'A cancellation does not affect reliability.',
  open:'The booking has no final decision yet.',
  disputed:'The dispute is still open.',
  appealable:'The appeal period is still open.',
  appeal:'Only the final appeal decision will count.'
};
const labels = {
  proof:'Publication evidence', material:'Materials', completed:'Price accepted in full',
  publication:'Decision on publication', report:'Decision on report'
};
const results = {
  on_time:'On time', late:'Late', missing:'Missed', full:'Yes', not_full:'No',
  unconfirmed:'Amount awarded without a confirmed publication',
  counterparty:'Responsibility assigned to the other party',
  not_due:'The deadline has not passed', access_lost:'Access was lost at the cutoff',
  change_pending:'A booking change paused the handoff', frozen:'The dispute froze this action by the deadline',
  late_material:'Materials arrived late or were missing', unknown:'No verified result'
};

function obligation(event) {
  const block = element('li');
  const label = labels[event.kind || event.metric];
  const result = results[event.result];
  const text = event.counted ? result + ' · Counted' : 'Excluded · ' + result;
  block.append(element('strong',label),element('span',text));
  if (event.due) {
    const dates = [];
    if (event.submitted) dates.push('Received ' + event.submitted);
    dates.push('Due ' + event.due);
    if (event.actual) dates.push((event.kind ? 'Answered ' : 'Sent ') + event.actual);
    block.append(element('small',dates.join(' · ')));
  }
  return block;
}

function entry(item, single) {
  const card = element('article',null,'reliability-entry');
  const role = item.role==='publisher' ? 'Publisher' : 'Advertiser';
  const heading = element('h3');
  const booking = element(item.same_listing && !single ? 'a' : 'span','Booking #' + item.id);
  if (booking.tagName==='A') booking.href = '#bookings/' + item.id;
  heading.append(booking,' · ' + role);
  card.append(heading,element('p',item.url));
  let outcome = outcomes[item.state];
  if (item.final_day) outcome += ' · ' + (item.appealed ? 'Final on appeal ' : 'Final ') + item.final_day;
  card.append(element('strong',outcome));
  if (item.excluded) card.append(element('p','Excluded from reliability · ' + exclusions[item.excluded],'reliability-note'));
  if (item.failure) card.append(element('p','Failed placements with assigned responsibility · 1 counted'));
  if (item.events.length) {
    const list = element('ul');
    list.append(...item.events.map(obligation));
    card.append(list);
  }
  const accepted = item.accepted===null ? 'Acceptance pending' : 'Accepted ' + item.accepted;
  card.append(element('p',accepted + ' · Agreed ' + item.agreed + ' ' + item.currency));
  const volume = item.volume;
  const actual = volume?.actual==null ? 'No confirmed report' : 'Confirmed ' + volume.actual;
  card.append(element('p',volume ? actual + ' · Target ' + volume.target + ' ' + volume.field : 'No volume target'));
  const rating = item.rating;
  if (rating) {
    const score = rating.owner_score ? 'Platform ' + rating.score + '/5 · Owner ' + rating.owner_score + '/5'
      : 'Advertiser ' + rating.score + '/5';
    card.append(element('p',score + (rating.included ? ' · Included in all-time rating' : ' · Archived rating')));
  } else card.append(element('p','No published rating received'));
  if (item.archived_feedback) card.append(feedbackPanel(item.id));
  return card;
}

export function setupReliability() {
  const panel = document.getElementById('reliability-history');
  const role = document.getElementById('reliability-role');
  const list = document.getElementById('reliability-list');
  const period = document.getElementById('reliability-period');
  const status = document.getElementById('reliability-status');
  let generation = 0;
  let booking;

  async function load(before) {
    const version = ++generation;
    const query = new URLSearchParams();
    if (booking) query.set('id',booking);
    if (role.value) query.set('role',role.value);
    if (before) query.set('before',before);
    else {
      list.replaceChildren();
      period.textContent = '';
    }
    status.textContent = 'Loading history…';
    try {
      const result = await auth.fetch('/api/campaigns/reputation/history?' + query);
      if (version!==generation) return;
      const { data, since, until, next_before } = result;
      if (before && data.length && period.dataset.until!==until) return load();
      list.querySelector('button')?.remove();
      if (data.length) {
        period.textContent = 'Reliability · ' + since + ' – ' + until + ' UTC · Ratings cover all time.';
        period.dataset.until = until;
        list.append(...data.map(item=>entry(item,Boolean(booking))));
      }
      if (next_before) list.append(button('Earlier bookings',()=>load(next_before)));
      status.textContent = list.childElementCount ? '' : 'No bookings for this selection.';
    } catch (error) {
      if (version===generation) status.textContent = error.message;
    }
  }

  panel.addEventListener('toggle',()=>{ if (panel.open) load(); });
  role.addEventListener('change',()=>load());
  document.getElementById('reliability-refresh').addEventListener('click',()=>load());
  return id=>{
    ++generation;
    booking = id;
    panel.open = false;
    role.value = '';
    role.parentElement.hidden = Boolean(id);
    list.replaceChildren();
    period.textContent = status.textContent = '';
  };
}
