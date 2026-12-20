import { element } from './listing.js';
import { field, timestamp, appendDecision, reviewPanel } from './bookingReview.js';

const labels = {
  awaiting_ad: 'Awaiting ad approval', scheduled: 'Awaiting start', ready: 'Ready for link',
  submitted: 'Awaiting review', changes_requested: 'Corrections requested', confirmed: 'Confirmed',
  paused: 'Change pending', unavailable: 'Unavailable', closed: 'Window closed'
};

function guidance(result) {
  const publisher = result.role === 'publisher';
  const hints = {
    awaiting_ad: 'The publisher must approve an ad in Ad creative before the booking starts.',
    scheduled: 'The publisher can send a link from ' + result.start_date + ' through ' + result.end_date + ' (UTC).',
    ready: publisher ? 'Publish the approved ad on your platform, then share a direct link to the post.'
      : 'Waiting for the publisher to send a link to the live ad.',
    submitted: publisher ? 'The advertiser will review your link.'
      : 'Compare the live post with the approved ad in Ad creative before confirming.',
    changes_requested: publisher ? 'Correct the placement and resend the link. Previous submissions stay in the history.'
      : 'Waiting for the publisher to make the requested corrections.',
    confirmed: 'The advertiser confirmed this placement. No payment was made.',
    paused: 'Resolve the booking change before reporting publication.',
    unavailable: 'Publication is unavailable for this booking or platform.',
    closed: 'The booking started without an approved ad or ended without a submission.'
  };
  return hints[result.publication_status];
}

function submission(entry, { platform_url: platform }) {
  const card = element('div', null, 'publication-entry');
  const sent = element('div', null, 'row');
  sent.append(element('strong', 'Publisher · Ad version ' + entry.creative_version), timestamp(entry.submitted_at));
  card.append(sent);
  const link = element('a', entry.publication_url);
  link.target = '_blank';
  link.rel = 'noopener noreferrer nofollow';
  link.href = entry.publication_url;
  card.append(link);
  let host;
  try { host = new URL(platform).hostname; } catch { /* Older platforms may have no valid URL. */ }
  if (host && host !== link.hostname) {
    card.append(element('p', 'This link opens ' + link.hostname + '. The booked platform uses ' + host + '.', 'host-warning'));
  }
  appendDecision(card, entry);
  return card;
}

function linkForm(result, send) {
  const form = element('form');
  const previous = result.data[0];
  const url = field(form, 'Publication URL', 'input', { type: 'url', required: true, maxLength: 2048,
    placeholder: 'https://example.com/post', value: previous?.publication_url || '' });
  const note = field(form, 'Publisher note (optional)', 'textarea', { rows: 2, maxLength: 500 });
  const actions = element('div', null, 'listing-actions');
  actions.append(element('button', previous ? 'Resubmit link' : 'Send publication link', 'primary'));
  form.append(actions);
  form.addEventListener('submit', event => {
    event.preventDefault();
    send('', { previous_id: previous?.id ?? null, creative_version: result.creative_version,
      publication_url: url.value, note: note.value }, 'Link sent to the advertiser');
  });
  return form;
}

function render(content, result, send) {
  const current = result.data[0];
  if (result.creative_version && !current) {
    content.append(element('h4', 'Approved ad · Version ' + result.creative_version, 'ad-version'));
  }
  content.append(element('p', guidance(result)));
  if (current) content.append(submission(current, result));
  if (result.role === 'publisher' && ['ready', 'changes_requested'].includes(result.publication_status)) {
    content.append(linkForm(result, send));
  }
}

export function publicationPanel(item, direct, onChange) {
  return reviewPanel(item, direct, onChange, { kind: 'publication', title: 'Publication', labels, render, submission });
}
