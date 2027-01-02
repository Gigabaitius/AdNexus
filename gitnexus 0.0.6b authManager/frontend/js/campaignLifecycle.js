import auth from './authManager.js';
import { button, element } from './listing.js';

const labels = {
  draft:'Draft',active:'Active',paused:'Paused',closing:'Finishing',
  completed:'Campaign closed',cancelled:'Draft cancelled'
};

const reasons = {
  request:'Publisher reviews the request. You can withdraw it.',
  propose:'Propose terms or close negotiations.',
  advertiser_terms:'Check the publisher’s terms or close negotiations.',
  publisher_terms:'Publisher reviews your terms. You can close negotiations.',
  resume_or_end:'Resume the campaign or end this request.',
  withdraw:'Withdraw the request or wait for the publisher to decline.',
  end_terms:'Either party can close negotiations.',
  page_review:'A moderator must check the reported page.',
  object_recheck:'An independent moderator must check the object again.',
  expiry:'The deadline passed. Open the request to refresh its status.',
  prepare_material:'Send the advertising material to the publisher.',
  missed_material:'Material approval is overdue. Check cancellation, new dates or a dispute.',
  missing_proof:'Publication evidence is missing. Either party can open a dispute.',
  review_material:'Publisher reviews the advertising material.',
  publish:'Publisher must provide proof of publication.',
  review_publication:'Check the publication evidence.',
  correct_publication:'Publisher corrects the publication evidence.',
  submit_report:'Publisher submits the final report after placement.',
  review_report:'Check the final report.',
  correct_report:'Publisher corrects the report.',
  advertiser_change:'Decide on the requested booking change.',
  publisher_change:'Publisher decides on the booking change.',
  advertiser_reply:'Respond to the publisher about the placement.',
  publisher_reply:'Publisher responds about the placement.',
  assessment:'A reviewer must assess the placement problem.',
  automatic_review:'Deadline missed. Awaiting independent review.',
  assign_reviewer:'Waiting for an independent reviewer. The full amount stays reserved.',
  disputed:'Waiting for the reviewer’s decision.',
  appealable:'Either party may appeal. Wait for the appeal window to end.',
  appeal:'Waiting for an independent appeal decision.'
};

function remaining(items) {
  const panel = element('details',null,'campaign-blockers');
  panel.append(element('summary','What prevents closing · '+items.length));
  for (const row of items) {
    const link = element('a',row.name || ('Request #'+row.request_id));
    link.href = row.booking_id ? '#bookings/'+row.booking_id : '#requests-sent/'+row.request_id;
    const line = element('div');
    line.append(link,element('p',reasons[row.reason] || 'Open the placement to check the next step.'));
    if (row.reason==='appealable') line.append(element('p','Appeal through '+row.due_on+' UTC','notes'));
    panel.append(line);
  }
  return panel;
}

export function lifecycle(draft,change) {
  const box = element('section',null,'campaign-lifecycle');
  const top = element('div',null,'row');
  top.append(element('strong',labels[draft.status],'campaign-phase'));
  const actions = element('div',null,'listing-actions');
  top.append(actions);
  box.append(top);
  const confirm = (action,title,warning) => {
    const start = button(title,()=>{
      const cancel = button('Go back',()=>{
        actions.replaceChildren(...original);
        start.focus();
      });
      const original = [...actions.childNodes];
      actions.replaceChildren(element('p',warning),cancel,button('Confirm '+title.toLowerCase(),()=>change(draft,action),'secondary danger'));
      cancel.focus();
    });
    actions.append(start);
  };
  if (draft.settled_at) {
    actions.append(button('Archive campaign',()=>change(draft,'archive')));
    if (draft.ad_object?.status==='withdrawn') box.append(element('p','The last advertising version was withdrawn from review.'));
    if (draft.page_investigation) box.append(element('p','The page investigation is still open.'));
  } else if (draft.status==='draft') {
    confirm('cancel','Cancel draft','Cancelling is final. Any saved selection will be cleared and pending object review will stop. You can archive the cancelled draft.');
  } else {
    if (draft.status==='active') actions.append(button('Pause campaign',()=>change(draft,'pause')));
    if (draft.status==='paused') {
      actions.append(button('Resume campaign',()=>change(draft,'resume'),'primary'));
      box.append(element('p','New agreements are paused. Current bookings, deadlines and reserves remain in effect.'));
    }
    if (draft.status==='closing') {
      box.append(element('p','New agreements have ended. Finish open requests and current bookings, then close the campaign.'));
    } else if (!draft.can_close) {
      confirm('finish','Stop new placements','This cannot be undone. No more requests or bookings. Current placements and deadlines continue.');
    }
    if (draft.blockers?.length) box.append(remaining(draft.blockers));
  }
  return box;
}

export function archivePanel(change) {
  const panel = document.getElementById('campaign-archive');
  const list = panel.querySelector('div');
  let generation = 0;
  async function load() {
    const version = ++generation;
    list.replaceChildren();
    if (!panel.open) return;
    list.append(element('p','Loading…'));
    try {
      const {data} = await auth.fetch('/api/campaigns/drafts?archived=true');
      if (version!==generation) return;
      list.replaceChildren();
      if (!data.length) list.append(element('p','The archive is empty.'));
      for (const draft of data) {
        const row = element('div',null,'row');
        row.append(element('strong',draft.title+' · '+labels[draft.status]),
          button('Restore to list',()=>change(draft,'restore')));
        list.append(row);
      }
    } catch (error) {
      if (version===generation) list.replaceChildren(element('p',error.message,'error'),button('Retry archive',load));
    }
  }
  panel.addEventListener('toggle',load);
  return load;
}
