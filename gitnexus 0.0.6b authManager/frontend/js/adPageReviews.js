import auth from './authManager.js';
import { element, paginate } from './listing.js';
import { objectSummary } from './adObjects.js';

const base = '/api/campaigns/objects/reports';
const post = (url, body) => auth.fetch(base + url, { method:'POST', body:JSON.stringify(body) });
const reasons = {
  changed_offer: 'Page shows a different offer',
  redirect: 'Address redirects elsewhere'
};

function choice(form, label, options) {
  const row = element('label',label);
  const select = element('select');
  select.required = true;
  select.add(new Option('Choose…',''));
  for (const [value,text] of Object.entries(options)) select.add(new Option(text,value));
  row.append(select);
  form.append(row);
  return select;
}

function send(form, label, action) {
  const submit = element('button',label,'secondary');
  const status = element('p',null,'error');
  status.setAttribute('role','status');
  form.append(submit,status);
  form.addEventListener('submit',async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    status.textContent = '';
    try {
      await action();
    } catch (error) {
      status.textContent = error.message || 'Check the current status before retrying.';
      submit.disabled = false;
    }
  });
}

export function reportPage(id,version,refresh) {
  const panel = element('details');
  const form = element('form',null,'proof-form');
  panel.append(element('summary','Report a changed advertising page'),form);
  form.append(element('p','This pauses new placements for version '+version+' until a moderator checks the page. Existing bookings and deadlines stay in effect.','notes'));
  const reason = choice(form,'What changed?',reasons);
  send(form,'Report page',async () => {
    await post('/'+id,{version,reason:reason.value});
    panel.replaceWith(element('p','Page change reported. Awaiting review.'));
    await refresh();
  });
  return panel;
}

function reviewCard(item,page) {
  const card = element('article',null,'listing');
  card.append(element('h4',item.title),objectSummary(item),
    element('p','Reported change · '+reasons[item.reason],'notes'));
  const form = element('form',null,'proof-form');
  const decision = choice(form,'Review outcome',{cleared:'Exact address and original offer confirmed',...reasons});
  const label = element('label','I checked the final address and compared the page with this version.');
  const checked = element('input');
  checked.type = 'checkbox';
  checked.required = true;
  label.prepend(checked);
  form.append(label);
  send(form,'Save page review',async () => {
    await post('/'+item.id+'/resolve',{decision:decision.value,checked:checked.checked});
    await loadPageReports(page,'Page review saved');
  });
  card.append(form);
  return card;
}

export async function loadPageReports(page=1,message='') {
  const status = document.getElementById('page-review-status');
  const list = document.getElementById('page-review-queue');
  list.replaceChildren();
  status.textContent = 'Loading…';
  try {
    const {data,pagination} = await auth.fetch(base+'?page='+page);
    if (!data.length && page>1) return loadPageReports(page-1,message);
    list.replaceChildren(...data.map(item=>reviewCard(item,page)));
    if (!data.length) list.append(element('p','No reported pages awaiting review.','empty'));
    paginate(list,pagination,loadPageReports);
    status.textContent = message;
  } catch (error) {
    status.textContent = error.message;
  }
}
