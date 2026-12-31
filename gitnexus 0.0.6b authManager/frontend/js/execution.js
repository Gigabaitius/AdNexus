import { observationLabel } from './delivery.js';
import auth from './authManager.js';
import { element, paginate } from './listing.js';
import { field, timestamp } from './bookingReview.js';

const labels = {
  material_late: 'Advertiser material missing at deadline',
  review_late: 'Creative approval pending at placement start',
  change_pending: 'Change unresolved at placement start',
  proof_late: 'Publisher evidence missing at placement end',
  issue: 'Problem reported', reply: 'Response received', escalated: 'Awaiting independent review',
  assessment: 'Reviewer assessment', checked: 'Placement checked', unreachable: 'Temporarily inaccessible',
  resolved: 'Problem resolved'
};
const actions = {
  issue: 'Report a problem', reply: 'Respond to the problem', escalated: 'Request independent review',
  resolved: 'Confirm resolution', assessment: 'Send assessment', checked: 'Confirm still live',
  unreachable: 'Record temporary outage', removed: 'Report early removal',
  republished: 'Provide new publication evidence', live_again: 'Confirm visible again'
};

export function executionPanel(item, open, refresh, reviewer = false, recover) {
  const panel = element('details', null, 'execution');
  const url = '/api/campaigns/execution/' + (reviewer ? 'reviews/' : '') + item.id;
  const summary = element('summary', 'Placement checks and problems');
  const state = labels[item.delay] || labels[item.execution_status];
  if (state) summary.append(element('span', state, 'badge'));
  const box = element('div');
  const message = element('p');
  message.setAttribute('role', 'status');
  panel.append(summary, box, message);
  let generation = 0;

  async function load(page = 1) {
    const current = ++generation;
    box.replaceChildren();
    message.textContent = 'Loading…';
    try {
      const result = await auth.fetch(url + '?page=' + page);
      if (current !== generation) return;
      message.textContent = '';
      if (result.delay) {
        box.append(element('p', labels[result.delay], 'notes'));
        if (item.editable && !item.pending) {
          box.append(element('p',item.can_reschedule
            ? 'Use Request a change to agree on new dates or cancellation. A move keeps the budget reserved.'
            : 'Use Request a change to agree on cancellation. The budget stays reserved until approval.'));
        }
      }
      if (!result.frozen && result.check_due) box.append(element('p', 'Advertiser check by ' + result.check_due +
        ' UTC. Compare the placement, text and destination with the approved ad. If the service is down, try again later.'));
      if (result.kind === 'escalated') box.append(element('p', 'An independent reviewer can assess the issue. Dates and budget remain unchanged.'));
      if (result.actions.length && page === 1) {
        const form = element('form');
        const kind = field(form, 'Action', 'select', {});
        for (const key of result.actions) kind.add(new Option(actions[key], key));
        const hint = element('p',null,'notes');
        form.append(hint);
        const link = field(form,'Replacement publication URL','input',{type:'url',maxLength:2048});
        function describe() {
          const publishing = kind.value === 'republished';
          const needsLink = publishing && !!result.publication_url;
          link.parentElement.hidden = link.disabled = !needsLink;
          link.required = needsLink;
          hint.textContent = ({
            removed:'Report removal only if you have evidence. A failed connection alone is inconclusive.',
            republished:needsLink ? 'Provide the current post link. The original stays in the journal.'
              : 'Identify the new private post in the agreed evidence below.',
            live_again:'Check the current post against the approved ad. This records a single observation.',
            resolved:'Close the problem without confirming that the ad is visible.'
          })[kind.value] || '';
          hint.hidden = !hint.textContent;
        }
        kind.addEventListener('change',describe);
        describe();
        const note = field(form, 'Details or evidence', 'textarea', { required: true, rows: 3, maxLength: 1000 });
        const send = element('button', 'Save update', 'primary');
        form.append(send);
        form.addEventListener('submit', async event => {
          event.preventDefault();
          if (send.disabled) return;
          send.disabled = true;
          try {
            const { previous_id, publication_id, start_date } = result;
            await auth.fetch(url, { method: 'POST', body: JSON.stringify({
              previous_id, publication_id, start_date, kind: kind.value, note: note.value.trim(),
              replacement_url:link.disabled ? undefined : link.value.trim()
            }) });
            await refresh('Placement update saved');
          } catch (error) {
            if (!await recover?.(error, 'execution')) message.textContent = error.message;
            send.disabled = false;
          }
        });
        box.append(form);
      }
      for (const event of result.data) {
        const entry = element('div', null, 'execution-entry');
        entry.append(element('strong', (observationLabel(event) || labels[event.kind]) + ' · ' + event.role), timestamp(event.created_at),
          element('p', event.original_start + ' — ' + event.original_end +
            (event.publication_id ? ' · Publication #' + event.publication_id : '')));
        if (event.replacement_url) entry.append(element('p',event.replacement_url,'notes'));
        if (event.note) entry.append(element('p', event.note, 'notes'));
        box.append(entry);
      }
      paginate(box, result.pagination, load);
    } catch (error) {
      if (current === generation) message.textContent = error.message;
    }
  }

  panel.addEventListener('toggle', () => { if (panel.open) load(); });
  panel.open = open;
  return panel;
}

export async function loadReviews(page = 1) {
  const queue = document.getElementById('execution-queue');
  try {
    const result = await auth.fetch('/api/campaigns/execution/reviews?page=' + page);
    if (!result.data.length && page > 1) return loadReviews(page - 1);
    queue.replaceChildren();
    for (const item of result.data) {
      const card = element('article', null, 'listing');
      card.append(element('h4', 'Booking #' + item.id + ' · ' + item.title + ' · ' + item.name));
      for (const value of [item.position_name, item.acceptance, item.proof_method,
        item.platform_url, item.publication_url, item.evidence_reference]) {
        if (value) card.append(element('p', value));
      }
      if (item.creative_version) card.append(element('p', 'Ad version ' + item.creative_version));
      card.append(executionPanel(item, false, () => loadReviews(page), true));
      queue.append(card);
    }
    if (!result.data.length) queue.append(element('p', 'No placement issues awaiting review.', 'empty'));
    paginate(queue, result.pagination, loadReviews);
  } catch (error) {
    queue.textContent = error.message;
  }
}
