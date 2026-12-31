import auth from './authManager.js';
import { element, paginate, reviewText } from './listing.js';
import { field } from './bookingReview.js';

const base = '/api/campaigns/reputation/';
const labels = {reported:'Report review', appeal:'Appeal removal', hidden:'Hide review', approved:'Approve review'};
const statuses = {normal:'Published',approved:'Published',held:'Repeated placements · awaiting review',
  reported:'Reported for review',hidden:'Removed by moderator',appeal:'Removal under appeal'};

function bind(form,path,payload,refresh) {
  const message = element('p');
  message.setAttribute('role','status');
  form.append(message);
  form.addEventListener('submit',async event => {
    event.preventDefault();
    const buttons = form.querySelectorAll('button');
    buttons.forEach(btn => btn.disabled = true);
    try {
      await auth.fetch(base + path,{method:'POST',body:JSON.stringify(payload(event.submitter))});
      await refresh();
    } catch (error) {
      buttons.forEach(btn => btn.disabled = false);
      message.textContent = error.message;
    }
  });
  return form;
}

function decision(item,actions,refresh,moderator=false) {
  const form = element('form');
  const reason = field(form,'Reason for review','textarea',{required:true,maxLength:500,rows:2});
  if (moderator) form.append(element('p','When hiding a review, your reason will be shown to its author.','metrics'));
  const row = element('div',null,'listing-actions');
  for (const action of actions) {
    const control = element('button',labels[action],'secondary');
    control.value = action;
    row.append(control);
  }
  form.append(row);
  return bind(form,(moderator?'reviews/':'feedback/') + item.id,
    btn => ({revision:item.revision,action:btn.value,reason:reason.value.trim()}),refresh);
}

function reviewForm(id,buyer,refresh) {
  const form = element('form');
  function stars(label) {
    const input = field(form,label,'select',{required:true});
    input.add(new Option('Choose a score',''));
    for (let i=5;i>=1;i--) input.add(new Option(i+' / 5',String(i)));
    return input;
  }
  const score = stars(buyer?'Platform score':'Advertiser score');
  const owner = buyer && stars('Owner score');
  const comment = field(form,'Public comment','textarea',{required:true,maxLength:500,rows:3});
  form.append(element('p','Submit once. Leave out names, private messages and deal terms.','metrics'),
    element('button','Submit review','primary'));
  return bind(form,id,() => ({score:Number(score.value),owner_score:buyer?Number(owner.value):undefined,
    body:comment.value.trim()}),refresh);
}

export function feedbackPanel(id) {
  const panel = element('details',null,'feedback');
  const content = element('div');
  panel.append(element('summary','Placement reviews'),content);
  async function load() {
    content.replaceChildren(element('p','Loading reviews…'));
    try {
      const {data} = await auth.fetch(base + id);
      content.replaceChildren(element('p',data.archived
        ? 'Archived placement. You can still report a review or appeal its removal. New reviews are closed.'
        : 'Review through ' + data.deadline +
        ' UTC. Reviews are released after both sides submit or the deadline passes.'));
      if (data.can_submit) content.append(reviewForm(id,data.buyer,load));
      if (data.own) {
        const status = data.own.released ? statuses[data.own.moderation] : 'Waiting for release';
        content.append(element('h4','Your review · ' + status),reviewText(data.own));
        if (data.own.removal_reason) content.append(element('p','Reason for removal · ' + data.own.removal_reason));
        if (data.own.can_appeal) content.append(decision(data.own,['appeal'],load));
      }
      if (data.received) {
        content.append(element('h4','Review received'),reviewText(data.received));
        if (data.received.can_report) content.append(decision(data.received,['reported'],load));
        if (data.received.moderation==='reported') content.append(element('p',statuses.reported));
      }
    } catch (error) {
      content.replaceChildren(element('p',error.message));
    }
  }
  panel.addEventListener('toggle',() => { if (panel.open) load(); });
  return panel;
}

export async function loadFeedbackQueue(page=1) {
  const list = document.getElementById('feedback-queue');
  try {
    const result = await auth.fetch(base+'reviews?page='+page);
    if (!result.data.length && page>1) return loadFeedbackQueue(page-1);
    list.replaceChildren();
    if (!result.data.length) list.append(element('p','No reviews awaiting a decision.'));
    for (const item of result.data) {
      const card = element('article',null,'listing feedback');
      card.append(element('h4',statuses[item.moderation]),reviewText(item));
      if (item.repeat) {
        const {placements,reversed} = item.repeat;
        card.append(element('p','Same pair and format over seven UTC days through acceptance · ' +
          placements + (placements === 1 ? ' placement' : ' placements') + ' including this one · ' +
          reversed + ' with roles reversed.','metrics'),
          element('p','Repeat business alone is no reason to hide a review. Check the content before deciding.'));
      }
      for (const log of item.history || []) card.append(element('p',labels[log.action]+' · '+log.reason));
      card.append(decision(item,['hidden','approved'],() => loadFeedbackQueue(page),true));
      list.append(card);
    }
    paginate(list,result.pagination,loadFeedbackQueue);
  } catch (error) {
    list.replaceChildren(element('p',error.message));
  }
}
