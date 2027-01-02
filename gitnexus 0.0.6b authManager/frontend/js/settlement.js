import { acceptanceTerms, volumeSummary } from './acceptanceTerms.js';
import { observationLabel, deliveryFields, deliveryRecord, utcValue } from './delivery.js';
import auth from './authManager.js';
import { element, button, paginate } from './listing.js';
import { field, timestamp } from './bookingReview.js';
import { adPreview } from './adPreview.js';

const base = '/api/campaigns/settlement/';
const labels = {
  open: 'In progress', disputed: 'Under review', appealable: 'Decision open to appeal',
  appeal: 'Appeal under review', fulfilled: 'Price accepted in full', partial: 'Partially accepted',
  cancelled: 'Mutual cancellation', failed: 'Not fulfilled'
};
const responsibilities = { unknown: 'Undetermined', advertiser: 'Advertiser', publisher: 'Publisher',
  both: 'Both parties', none: 'No fault' };
const deadlines = {
  review_publication: 'Advertiser reviews publication', correct_publication: 'Publisher corrects evidence',
  submit_report: 'Publisher sends final report', review_report: 'Advertiser reviews report',
  correct_report: 'Publisher corrects report', missing_proof: 'Independent review if placement remains unresolved',
  moderator: 'Reviewer decision', appeal: 'Last day to appeal'
};
export function deadlineNotice(item) {
  if (item.settlement_status === 'appealable') {
    return 'Appeal optional through ' + item.settlement_due + ' UTC. The full amount stays reserved.';
  }
  if (item.settlement_status === 'appeal') {
    return 'Awaiting an independent appeal decision. The full amount stays reserved.';
  }
  if (item.review_pending) {
    return 'Deadline passed on ' + item.settlement_due +
      ' UTC. Awaiting independent review. The full amount stays reserved. Check Settlement and disputes.';
  }
  if (item.settlement_status === 'open' && item.obligation !== 'missing_proof' && item.settlement_due) {
    return deadlines[item.obligation] + ' by ' + item.settlement_due + ' UTC.';
  }
  return '';
}

const money = (amount, currency) => Number(amount).toFixed(2) + ' ' + currency;

function facts(data, reviewer) {
  const record = data.evidence;
  const box = element('details', null, 'settlement-evidence');
  const t = record.terms;
  box.append(element('summary', 'Evidence at opening'),
    element('p', [record.platform, record.format, record.start, record.end, t.position_name,
      money(t.agreed_price,record.currency)].filter(Boolean).join(' · ')));
  box.append(acceptanceTerms(t, record.start, record.end));
  if (t.volume) box.append(element('p', volumeSummary(t, record.reports?.at(-1))));
  for (const text of [t.platform_url, t.proof_method, t.acceptance]) if (text) box.append(element('p',text));
  function line(label, time, values) {
    const row = element('div', null, 'settlement-event');
    row.append(element('strong',label), timestamp(time));
    for (const text of values) if (text) row.append(element('p',text,'notes'));
    box.append(row);
  }
  const object = record.ad_object;
  if (object) {
    line('Advertising object · Version ' + object.version,object.reviewed_at,
      [object.name,object.offer,object.destination,
        object.exact_destination === true ? 'Reviewer confirmed the exact destination at approval.' :
          'No separate record of destination verification.']);
    if (object.rechecked_at) line('Independent second review',object.rechecked_at,[]);
  }
  function pageReviews(entries,label) {
    for (const report of entries || []) {
      line(label + ' · ' + report.reason.replaceAll('_',' '),report.at,[report.state.replaceAll('_',' ')]);
      if (report.decided_at) line('Page review decision',report.decided_at,[]);
    }
  }
  pageReviews(record.page_reviews,'Page report at opening');
  pageReviews(record.latest_page_reviews,'Updated page report');
  for (const message of record.messages || []) {
    line('Request message · ' + message.role,message.at,[message.body]);
  }
  for (const ad of record.ads || []) {
    line('Ad ' + ad.version + ' · ' + ad.status, ad.submitted_at,
      [ad.headline, ad.body, ad.cta, ad.landing_url, ad.review_comment]);
    if (ad.status !== 'approved') continue;
    const unavailable = 'Approved file unavailable. The image or recording cannot be verified here. ' +
      'Before a decision, each party can cite other evidence once in Bookings → Settlement and disputes → Add statement.';
    if (!ad.files?.length) {
      if (record.format !== 'native') box.append(element('p',unavailable,'notes'));
      continue;
    }
    const url = reviewer ? base + 'reviews/' + data.booking_id + '/' + data.case_id
      : '/api/campaigns/bookings/' + data.booking_id + '/creative';
    const preview = element('div');
    box.append(preview);
    // Load only on demand. Closing the evidence releases the blob URL.
    box.addEventListener('toggle', () => {
      preview.replaceChildren();
      if (box.open) preview.append(adPreview(record.format,url,ad,unavailable).panel);
    });
  }
  for (const p of record.publications || []) {
    line('Publication #' + p.id + ' · Ad ' + p.creative_version + ' · Evidence submitted',
      p.submitted_at, [p.publication_url || p.evidence_reference, p.note]);
    if (p.reviewed_at) line('Advertiser · ' + p.status.replaceAll('_',' '), p.reviewed_at, [p.comment]);
  }
  for (const r of record.reports || []) line('Report ' + r.version + ' · ' + r.status, r.submitted_at,
    [r.source, r.impressions + ' impressions · ' + r.clicks + ' clicks · ' + r.conversions + ' actions',
      money(r.proposed_amount ?? t.agreed_price,record.currency), r.note, r.comment]);
  for (const c of record.changes || []) line(c.kind + ' · ' + c.status, c.created_at, [c.note, c.start_date, c.end_date]);
  for (const c of record.checks || []) line(
    [observationLabel(c) || c.kind.replaceAll('_',' '), c.role, c.id && 'Event #' + c.id].filter(Boolean).join(' · '),
    c.at, [c.replacement_url,c.note]);
  return box;
}

function history(data, content, reviewer) {
  for (const entry of data.cases) {
    const block = element('div', null, 'settlement-event');
    block.append(element('strong', (entry.round === 1 ? 'Dispute' : 'Appeal') + ' · ' + entry.opened_by),
      timestamp(entry.opened_at), element('p',entry.reason,'notes'));
    for (const statement of entry.statements) {
      block.append(element('strong','Statement · ' + statement.role), timestamp(statement.at),
        element('p',statement.note,'notes'));
    }
    if (!entry.assigned) block.append(element('p','Waiting for an eligible independent reviewer. The full budget stays reserved.'));
    if (!entry.outcome && data.overdue) block.append(element('p',
      'Review overdue. An administrator can arrange another reviewer. No fault is assumed and the amount stays reserved.'));
    if (entry.outcome) block.append(element('strong', labels[entry.outcome] + ' · ' + money(entry.amount,data.currency)),
      timestamp(entry.ruled_at), element('p','Responsibility · ' + responsibilities[entry.fault]),
      element('p',entry.explanation,'notes'));
    if (entry.publication_time || entry.delivery_basis) {
      const status = entry.id === data.case_id
        ? (data.state === 'appealable' ? 'Open to appeal' : 'Final decision')
        : (data.state === 'appeal' ? 'Original decision under appeal' : 'Superseded');
      const timing = entry.publication_time;
      if (timing) block.append(element('strong', 'Published · Post #' + timing.publication_id + ' · ' + status),
        timestamp(timing.published_at), element('p',timing.source,'notes'));
      if (entry.delivery_basis) block.append(deliveryRecord(entry.delivery_basis,status));
    }
    content.append(block);
  }
  if (data.evidence) content.append(facts(data,reviewer));
}

// Keep the entire decision form (including interval controls) in place. A new
// statement cannot silently advance the revision on the next click.
function showNewStatements(form, data, latest) {
  const previous = data.cases.at(-1).statements;
  const added = latest.cases.at(-1).statements.filter(s => !previous.some(old => old.role === s.role));
  if (data.evidence_revision !== latest.evidence_revision || !added.length || data.case_id !== latest.case_id || data.assignment_revision !== latest.assignment_revision ||
      !['disputed','appeal'].includes(latest.state)) return false;
  const notice = element('div',null,'settlement-event');
  notice.setAttribute('role','alert');
  notice.append(element('strong','Decision not saved. Review the new evidence before submitting again.'));
  for (const statement of added) {
    notice.append(element('mark','New statement · ' + statement.role), timestamp(statement.at),
      element('p',statement.note,'notes'));
  }
  const confirm = field(notice,'I reviewed the new evidence','input',{type:'checkbox',required:true});
  confirm.parentElement.className = 'accept-amount';
  form.prepend(notice);
  confirm.focus();
  Object.assign(data,latest);
  return true;
}

function publicationFields(form, record) {
  const post = record?.publications?.at(-1);
  if (!post?.publication_url || !['confirmed','submitted'].includes(post.status)) return;
  const ad = record.ads?.find(entry => entry.version === post.creative_version);
  if (!ad?.reviewed_at) return;
  const box = element('fieldset', null, 'publication-timing');
  box.append(element('legend','Publication time (optional)'),
    element('p','Post #' + post.id + ' · ' + post.publication_url),
    element('p','Leave unchecked if the original post is unavailable or its exact time is unknown.'));
  const verified = field(box, 'I verified the time on the original public post', 'input', { type:'checkbox' });
  const fields = element('fieldset');
  fields.hidden = fields.disabled = true;
  fields.append(element('legend','Verified time'), element('span','Ad approved · '), timestamp(ad.reviewed_at),
    element('span','Evidence submitted · '), timestamp(post.submitted_at));
  const when = field(fields, 'Published at (UTC)', 'input', { type:'datetime-local', step:1, required:true });
  const source = field(fields, 'Where did you verify the time?', 'textarea', { rows:2, required:true, maxLength:500 });
  verified.addEventListener('change', () => { fields.hidden = fields.disabled = !verified.checked; });
  box.append(fields);
  form.append(box);
  return () => verified.checked ? {
    publication_id:post.id, verified:true, source:source.value.trim(),
    published_at:utcValue(when)
  } : undefined;
}

function formFor(data, reviewer, save) {
  const last = data.cases.at(-1);
  const form = element('form');
  let action, title, outcome, amount, fault, getTime, getDelivery;
  if (reviewer) {
    title = 'Record decision';
    outcome = field(form, 'Outcome', 'select', { required: true });
    outcome.add(new Option('Choose an outcome', ''));
    for (const choice of ['fulfilled','partial','failed']) outcome.add(new Option(labels[choice], choice));
    amount = field(form, 'Accepted amount (' + data.currency + ')', 'input',
      { type: 'number', required: true, min: 0, max: data.agreed_price, step: 0.01 });
    fault = field(form, 'Responsibility', 'select', {});
    for (const [key,label] of Object.entries(responsibilities)) fault.add(new Option(label,key));
    outcome.addEventListener('change', () => {
      amount.readOnly = outcome.value !== 'partial';
      amount.value = outcome.value === 'fulfilled' ? data.agreed_price : outcome.value === 'failed' ? '0' : '';
      fault.value = outcome.value === 'fulfilled' ? 'none' : 'unknown';
    });
    getTime = publicationFields(form, data.evidence);
    getDelivery = deliveryFields(form, outcome, data.evidence);
    form.append(element('p', data.round === 1 ? 'A different reviewer must decide an appeal.' : 'This decision is final.'));
  } else if (data.can_open) {
    action = 'open';
    title = 'Open dispute';
    form.append(element('p','Opening a dispute freezes changes and final acceptance. The full amount remains reserved.'));
  } else if (data.state === 'appealable') {
    action = 'appeal';
    title = 'Appeal decision';
    form.append(element('p','Either party can start the single appeal. A different reviewer will make the final decision. Choosing not to appeal does not affect your rating.'));
  } else if (['appeal','disputed'].includes(data.state) && !last.statements.some(s => s.mine)) {
    action = 'statement';
    title = 'Add statement';
    form.append(element('p','Each party can add one statement before the reviewer decides.'));
  } else return null;
  const note = field(form, reviewer ? 'Decision and reasons' : 'Explanation and evidence', 'textarea',
    { rows: 3, maxLength: 1500, required: true });
  const send = element('button',title,'primary');
  form.append(send);
  form.addEventListener('submit',async event => {
    event.preventDefault();
    if (send.disabled) return;
    send.disabled = true;
    const values = reviewer ? { revision: data.revision, outcome: outcome.value, amount: amount.valueAsNumber, fault: fault.value } : { action };
    if (getTime) values.publication_time = getTime();
    if (getDelivery) values.delivery_basis = getDelivery();
    try { await save({ ...values, case_id: data.case_id, note: note.value.trim() }); }
    finally { send.disabled = false; }
  });
  return form;
}

export function settlementPanel(item, refresh, reviewer = false, recover) {
  const panel = element('details',null,'settlement');
  const summary = element('summary');
  const content = element('div');
  const message = element('p');
  message.setAttribute('role','status');
  const url = base + (reviewer ? 'reviews/' : '') + item.id;
  const heading = state => { summary.textContent = 'Settlement and disputes · ' + labels[state]; };
  heading(item.settlement_status || item.state);
  panel.append(summary,content,message);
  let generation = 0;
  async function load() {
    const token = ++generation;
    message.textContent = 'Loading…';
    content.replaceChildren();
    try {
      const { data } = await auth.fetch(url);
      if (token !== generation) return;
      heading(data.state);
      message.textContent = '';
      content.append(element('p','Agreed · ' + money(data.agreed_price,data.currency)));
      if (data.accepted_amount != null) content.append(element('strong','Final amount · ' + money(data.accepted_amount,data.currency)));
      if (data.due_on) content.append(element('p',deadlines[data.obligation] + ' · ' + (data.obligation === 'missing_proof' ? 'after ' : '') + data.due_on + ' UTC' +
        (data.overdue ? ' · Overdue' : ''),'notes'));
      if (data.can_open) content.append(element('p','Manual dispute deadline · ' + data.dispute_until + ' UTC. Final acceptance or automatic review ends this window earlier.'));
      history(data,content,reviewer);
      const form = formFor(data,reviewer,async body => {
        try {
          await auth.fetch(url,{ method:'POST', body: JSON.stringify(body) });
          await refresh('Settlement updated');
        } catch (error) {
          if (reviewer && error.status === 409) {
            try {
              const { data: latest } = await auth.fetch(url);
              if (token !== generation || showNewStatements(form,data,latest)) return;
              if (data.evidence_revision !== latest.evidence_revision) {
                content.replaceChildren();
                return refresh('Page evidence changed. Reopen the case to review the updated facts.');
              }
            } catch (readError) {
              if (![403,404].includes(readError.status)) {
                message.textContent = 'Review changed. Could not load updates. Your draft is still here. Retry to check again.';
                return;
              }
            }
          }
          if (reviewer && [403,404,409].includes(error.status)) {
            content.replaceChildren();
            return refresh('Review changed. Check your current assignments before deciding.');
          }
          if (!await recover?.(error, 'settlement')) message.textContent = error.message;
        }
      });
      if (form) content.append(form);
    } catch (error) { message.textContent = error.message; }
  }
  panel.addEventListener('toggle', () => { if (panel.open) load(); });
  return { panel, load };
}

let disputeGeneration = 0;
export async function loadDisputes(page, refreshAssignments, preserve = false) {
  const version = ++disputeGeneration;
  const load = number => loadDisputes(number,refreshAssignments);
  const updated = notice => {
    document.getElementById('dispute-update').textContent = notice;
    refreshAssignments();
    return loadDisputes(page,refreshAssignments,true);
  };
  const list = document.getElementById('dispute-queue');
  try {
    const result = await auth.fetch(base + 'reviews?page=' + page);
    if (version !== disputeGeneration) return;
    if (!result.data.length && page > 1) return load(page-1);
    // Keep unsent decisions on unrelated cases when an assignment changes.
    const drafts = new Map();
    if (preserve) for (const card of list.querySelectorAll('article[data-case]')) {
      if (card.querySelector('form')) drafts.set(Number(card.dataset.case),card);
    }
    list.replaceChildren();
    for (const row of result.data) {
      if (drafts.has(row.case_id)) {
        list.append(drafts.get(row.case_id));
        continue;
      }
      const card = element('article', null, 'listing');
      card.dataset.case = row.case_id;
      card.append(element('h4','Booking #' + row.booking_id + ' · ' + row.title + ' · ' + row.name),
        element('p','Decide by ' + row.due_on + ' UTC' + (row.overdue ? ' · Overdue' : '')),
        settlementPanel({ ...row,id: row.booking_id }, updated, true).panel);
      list.append(card);
    }
    if (!result.data.length) list.append(element('p','No disputes assigned to you.', 'empty'));
    paginate(list,result.pagination,load);
  } catch (error) {
    if (version === disputeGeneration) list.textContent = error.message;
  }
}

export function campaignOutcomes(draft, refresh) {
  const panel = element('details', null, 'settlement');
  panel.append(element('summary', draft.placements.length ? 'Placement outcomes · ' + draft.placements.length
    : 'No bookings · Close campaign'));
  for (const row of draft.placements) {
    const link = element('a', row.name + ' · ' + labels[row.state] + ' · ' +
      (row.amount == null ? 'Reserved ' + money(row.price,row.currency) : money(row.amount,row.currency)));
    link.href = '#bookings/' + row.id;
    panel.append(link);
  }
  if (draft.can_close) {
    const status = element('p');
    status.setAttribute('role','status');
    const close = button('Close campaign', async () => {
      close.disabled = true;
      try {
        await auth.fetch(base + 'campaigns/' + draft.id + '/close',
          {method:'POST',body:JSON.stringify({draft_version:draft.draft_version})});
        await refresh();
      } catch (error) { status.textContent = error.message; close.disabled = false; }
    });
    panel.append(element('p','Closing is final. No further requests can be sent.'));
    if (draft.selection?.items.length) panel.append(element('p','Closing clears your saved platform selection.'));
    if (['pending','unavailable'].includes(draft.ad_object?.status)) panel.append(element('p','Closing stops the pending advertising object review.'));
    if (draft.page_investigation) panel.append(element('p','The page investigation will continue after closing.'));
    panel.append(close,status);
  }
  return panel;
}
