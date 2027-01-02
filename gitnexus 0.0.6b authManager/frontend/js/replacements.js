import auth from './authManager.js';
import { button, element, rate } from './listing.js';
import { periodHint } from './availability.js';

const outcomes = { declined:'Request declined', cancelled:'Booking cancelled', failed:'Placement not fulfilled' };
const reasons = {
  stopped:'New placement requests are currently stopped.',
  dates:'No booking days remain after the minimum lead time. Start a new campaign with new dates.',
  budget:'No unreserved budget is available. An open dispute or appeal keeps the full fee reserved.',
  object:'Check the current advertising object. Only an approved version without an open page issue can be sent.'
};
const units = {cpm:'impressions',cpc:'clicks',cpa:'actions'};
const amount = (value,currency) => Number(value).toFixed(2) + ' ' + currency;

function requestLink(id) {
  const link = element('a','Request #' + id);
  link.href = '#requests-sent/' + id;
  return link;
}

function candidate(choice, review) {
  const {name,url,pricing,dates,blocked,fixed,volume} = choice;
  const card = element('article',null,'replacement-option');
  const price = rate({...pricing,unit_price:pricing.rate,metric_rate:pricing.metricRate});
  card.append(element('h5',name),element('p',url),element('p',price +
    ' · Minimum ' + amount(pricing.minimum_budget,pricing.currency)),element('p',periodHint(dates)));
  if (blocked) {
    if (blocked!=='dates') card.append(element('p',blocked==='minimum' ?
      'Minimum exceeds the free budget.' : 'The listed rate exceeds the free budget for this period.','issue'));
    return card;
  }
  if (fixed) card.append(element('p','Fixed cost for this period · ' + amount(fixed,pricing.currency)));
  if (volume!==null) card.append(element('p','Estimated capacity at this rate · up to ' +
    volume.toLocaleString() + ' ' + units[pricing.metric || pricing.model] + '. Delivery is not guaranteed.'));
  card.append(button('Review replacement',()=>review(choice,card)));
  return card;
}

function decisionPanel(draft,source,refresh,newCampaign) {
  const panel = element('div',null,'replacement-actions');
  const actions = element('div',null,'row');
  const body = element('div');
  const status = element('p');
  status.setAttribute('role','status');
  const path = '/api/campaigns/drafts/' + draft.id + '/replacements/' + source.source_id;
  let busy = false;

  async function run(operation, writing=false) {
    if (busy) return;
    busy = panel.inert = true;
    status.textContent = writing ? 'Saving…' : 'Checking rates and dates…';
    try {
      await operation();
      status.textContent = '';
    } catch (error) {
      status.textContent = error.message;
      if (writing) {
        body.replaceChildren(element('p','Check the decision before trying again.'),
          button('Reload campaign history',refresh));
        actions.hidden = true;
      }
    } finally {
      busy = panel.inert = false;
    }
  }

  function decide(choice) {
    run(async()=>{
      await auth.fetch(path,{method:'POST',body:JSON.stringify({
        action:choice ? 'send' : 'finish', confirmed:true, choice
      })});
      await refresh();
    },true);
  }

  function review(choice,card) {
    const confirmation = element('div',null,'replacement-confirm');
    confirmation.append(element('strong','Send a new request to ' + choice.name + '?'),
      element('p',draft.title + ' · ' + choice.format + ' · ' + choice.object_name + ' v' + choice.object_version),
      element('p',choice.object_destination),
      element('p','The publisher receives your username, campaign brief, dates and approved object. ' +
        'The original negotiation, evidence and budget stay private. Agree on dates and total separately.'),
      button('Send replacement request',()=>decide(choice),'primary'),
      button('Back to options',()=>confirmation.remove()));
    body.querySelector('.replacement-confirm')?.remove();
    card.append(confirmation);
    confirmation.querySelector('button').focus();
  }

  function find(before) {
    run(async()=>{
      const {data} = await auth.fetch(path+(before ? '?before='+before : ''));
      if (!panel.isConnected) return;
      if (!before) body.replaceChildren();
      body.querySelector('.replacement-more')?.remove();
      if (data.blocked) body.append(element('p',reasons[data.blocked],'issue'));
      else {
        if (!before) body.append(element('p','Free budget ' + amount(data.budget_remaining,data.currency) +
          ' · Reserved ' + amount(data.reserved_total,data.currency)),
        element('p',data.format + ' · Remaining campaign dates ' + data.first + ' — ' + data.last + ' UTC'),
        element('p','These are new terms. A request reserves neither dates nor budget.'));
        for (const item of data.options) body.append(candidate(item,review));
        if (data.next_before) {
          const more = button('More platforms',()=>find(data.next_before));
          more.classList.add('replacement-more');
          body.append(more);
        } else if (!body.querySelector('.replacement-option button')) {
          body.append(element('p','No other verified platform fits this format, currency, budget and time window.'));
        }
      }
      if (!before && data.blocked!=='object') {
        body.prepend(element('p','Need other dates or the same platform? Start a new draft and review terms again.'),
          button('Start a new draft',newCampaign));
      }
    });
  }

  function finish() {
    body.replaceChildren(element('p','Finish this request without a replacement? This decision is final. ' +
      'Other orders remain open and the campaign can be closed separately.'),
    button('Confirm without replacement',()=>decide()),button('Keep looking',()=>body.replaceChildren()));
  }
  if (!['paused','closing'].includes(draft.status)) actions.append(button('Find a replacement',()=>find(),'primary'));
  actions.append(button('Finish without replacement',finish));
  panel.append(actions,status,body);
  return panel;
}

export function replacementHistory(draft,refresh,newCampaign) {
  const section = element('section',null,'replacement-history');
  section.append(element('h3','Replacement history'),element('p','Only you can see these decisions.'));
  for (const source of draft.replacements) {
    const entry = element('div',null,'replacement-entry');
    entry.append(element('strong',outcomes[source.outcome] + ' · ' + source.format),requestLink(source.source_id));
    if (source.original_url) entry.append(element('p',source.original_url));
    if (source.booking_id) entry.append(element('p','Original booking #' + source.booking_id +
      ' · ' + source.original_start + ' — ' + source.original_end + ' UTC'));
    if (source.replacement_id) {
      entry.append(element('p','Replacement sent · ' + source.replacement_url),requestLink(source.replacement_id));
    } else if (source.decision==='finish' || draft.settled_at) {
      entry.append(element('p','Finished without replacement'));
    } else {
      entry.append(decisionPanel(draft,source,refresh,newCampaign));
    }
    if (source.decided_at) entry.append(element('p',new Date(source.decided_at).toUTCString()));
    section.append(entry);
  }
  return section;
}
