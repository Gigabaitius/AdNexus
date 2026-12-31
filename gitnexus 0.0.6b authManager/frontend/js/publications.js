import { proofWindow } from './proofWindow.js';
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
    scheduled: 'The publisher can send evidence once placement starts.',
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
  if (entry.published_at) {
    const published = element('div', null, 'row');
    published.append(element('strong', 'Published · Verified by reviewer'), timestamp(entry.published_at));
    card.append(published, element('p', entry.publication_source));
  } else card.append(element('p', 'Publication time · Not independently verified'));
  sent.append(element('strong', 'Publisher · Ad version ' + entry.creative_version + ' · Evidence submitted'),
    timestamp(entry.submitted_at));
  card.append(sent);
  if (entry.platform_url) card.append(element('p', 'Booked platform · ' + entry.platform_url));
  if (entry.evidence_reference) {
    card.append(element('p', 'Publication evidence · ' + entry.evidence_reference));
    appendDecision(card, entry);
    return card;
  }
  const link = element('a', entry.publication_url);
  link.target = '_blank';
  link.rel = 'noopener noreferrer nofollow';
  link.href = entry.publication_url;
  card.append(link);
  let host;
  try { host = new URL(entry.platform_url || platform).hostname; } catch { /* Older platforms may have no valid URL. */ }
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
  const linkLabel = previous ? 'Resubmit link' : 'Send publication link';
  const submit = element('button', linkLabel, 'primary');
  let reference;
  if (result.allow_reference) {
    const method = field(form, 'Evidence type', 'select', {});
    method.add(new Option('Public link', 'link'));
    method.add(new Option('Post ID or private proof', 'reference'));
    reference = field(form, 'Post ID and agreed evidence', 'textarea',
      { rows: 3, maxLength: 500, value: previous?.evidence_reference || '' });
    if (previous?.evidence_reference) method.value = 'reference';
    function update() {
      const byId = method.value === 'reference';
      submit.textContent = byId ? 'Send evidence' : linkLabel;
      url.disabled = url.parentElement.hidden = reference.required = byId;
      reference.disabled = reference.parentElement.hidden = url.required = !byId;
    }
    method.addEventListener('change', update);
    update();
  }
  const note = field(form, 'Publisher note (optional)', 'textarea', { rows: 2, maxLength: 500 });
  const actions = element('div', null, 'listing-actions');
  actions.append(submit);
  form.append(actions);
  form.addEventListener('submit', event => {
    event.preventDefault();
    send('', { previous_id: previous?.id ?? null, creative_version: result.creative_version,
      publication_url: url.disabled ? undefined : url.value,
      evidence_reference: url.disabled ? reference.value : undefined, note: note.value },
    url.disabled ? 'Evidence sent to the advertiser' : 'Link sent to the advertiser');
  });
  return form;
}

function render(content, result, send) {
  const current = result.data[0];
  if (['ready','changes_requested','submitted'].includes(result.publication_status)) {
    content.append(element('p', result.public_channel
      ? 'Public links must point to @' + result.public_channel + '. Check the post content and timing manually.'
      : 'The destination cannot be matched automatically. Verify the platform, post content and timing manually.'));
  }
  if (result.creative_version && !current) {
    content.append(element('h4', 'Approved ad · Version ' + result.creative_version, 'ad-version'));
  }
  if (result.allow_reference && ['ready','changes_requested'].includes(result.publication_status)) {
    content.append(element('p', 'The agreed evidence may include a post ID or private proof. Record it before the post disappears.'));
  } else if (current && result.publication_status === 'unavailable' && result.settlement_status !== 'open') {
    content.append(element('p', 'Read-only history · See Settlement and disputes for the decision.'));
  } else content.append(element('p', guidance(result)));
  if (!current && ['scheduled', 'ready'].includes(result.publication_status)) {
    content.append(element('p', proofWindow(result.start_date, result.end_date), 'proof-window'));
  }
  if (current) content.append(submission(current, result));
  if (result.role === 'publisher' && ['ready', 'changes_requested'].includes(result.publication_status)) {
    content.append(linkForm(result, send));
  }
}

export function publicationPanel(item, direct, onChange, recover) {
  return reviewPanel(item, direct, onChange, { kind: 'publication', title: 'Publication', labels, render, submission, recover });
}
