import { button, element } from './listing.js';
import { field, timestamp } from './bookingReview.js';

const observations = {
  removed:'Removal reported',
  republished:'New publication reported',
  live_again:'Visible again at check'
};

export const observationLabel = event => observations[event.observation];
export const utcValue = input => input.value + (input.value.length === 16 ? ':00Z' : 'Z');

export function incidentHistory(incident) {
  const box = element('section',null,'delivery-record');
  box.append(element('strong','Latest placement problem · ' + incident.count + ' in total'),
    element('p','Check the full history in Placement checks and problems. Individual checks cannot establish continuous delivery.'));
  for (const event of incident.events) {
    const row = element('div',null,'execution-entry');
    row.append(element('strong',[observationLabel(event) || event.kind,event.role,'#'+event.id].join(' · ')),
      timestamp(event.at),element('p',event.note,'notes'));
    if (event.replacement_url) row.append(element('p',event.replacement_url,'notes'));
    box.append(row);
  }
  return box;
}

export function deliveryRecord(basis,status) {
  const section = element('section',null,'delivery-record');
  section.append(element('strong','Acceptance basis · ' + status),element('p',basis.source,'notes'));
  if (basis.purpose) {
    const labels = {delivery:'Documented delivery',concession:'Price concession',compensation:'Compensation'};
    section.append(element('p',labels[basis.purpose] + (basis.verified ? ' · Source verified by reviewer' : '')));
    if (basis.verified_volume) section.append(element('p','Volume verified separately · ' + basis.verified_volume));
  }
  if (basis.method === 'records') {
    const seconds = basis.seconds;
    section.append(element('p','Documented time · ' + Math.floor(seconds/3600) + ' h ' +
      Math.floor(seconds%3600/60) + ' min ' + seconds%60 + ' s'));
    for (const interval of basis.intervals) {
      const row = element('p');
      row.append('From ',timestamp(interval.from),' until ',timestamp(interval.until));
      section.append(row);
    }
    section.append(element('p','Gaps are excluded. The amount is set separately by the reviewer.'));
  } else section.append(element('p','Duration unknown · Amount based on other evidence.'));
  return section;
}

export function deliveryFields(form,outcome,record) {
  const hasRemoval = record?.checks?.some(event => event.observation === 'removed');
  const unconfirmed = !record?.publications?.some(post => post.status === 'confirmed');
  const box = element('fieldset',null,'delivery-basis');
  box.append(element('legend','Acceptance basis'),
    element('p','Use records that establish actual delivery. A report of removal and a later check alone do not prove the duration.'));
  const method = field(box,'Basis for amount','select',{required:true});
  method.add(new Option('Choose evidence',''));
  method.add(new Option('Other evidence · Duration unknown','other'));
  if (record?.ads?.some(ad=>ad.status==='approved')) method.add(new Option('Documented intervals','records'));
  const source = field(box,'Supporting records or agreement','textarea',{rows:2,maxLength:500,required:true});
  let purpose, verified, volume, concession;
  if (unconfirmed) {
    box.append(element('p','Publication has not been confirmed. Identify the source you checked. An amount alone does not establish the volume delivered.'));
    purpose = field(box,'Reason for the amount','select',{required:true});
    purpose.add(new Option('Choose reason',''));
    purpose.add(new Option('Documented delivery','delivery'));
    purpose.add(new Option('Compensation','compensation'));
    concession = new Option('Price concession','concession');
    purpose.add(concession);
    if (record?.terms?.volume) {
      volume = field(box,'Verified volume (optional)','input',{type:'number',step:1,min:1,max:2147483647});
    }
    verified = field(box,'I verified the supporting source','input',{type:'checkbox',required:true});
    verified.parentElement.className = 'accept-amount';
    const recheck = () => { verified.checked = false; };
    source.addEventListener('input',recheck);
    purpose.addEventListener('change',recheck);
    method.addEventListener('change',recheck);
    volume?.addEventListener('input',recheck);
    purpose.addEventListener('change',update);
  }
  const intervals = element('fieldset');
  intervals.append(element('legend','Documented intervals (UTC)'),
    element('p','Enter each continuous period once, in order. Exclude gaps. The end time is exclusive.'));
  const rows = element('div');
  const add = button('Add interval',addRow);
  function addRow() {
    const row = element('div',null,'delivery-interval');
    const config = {type:'datetime-local',step:1,required:true};
    field(row,'From (UTC)','input',config);
    field(row,'Until (UTC)','input',config);
    if (rows.children.length) row.append(button('Remove interval',() => {
      row.remove();
      add.disabled = false;
    }));
    rows.append(row);
    add.disabled = rows.children.length >= 100;
  }
  addRow();
  intervals.append(rows,add);
  box.append(intervals);
  form.append(box);
  function update() {
    const required = outcome.value === 'partial' || ((unconfirmed || hasRemoval) && outcome.value === 'fulfilled');
    if (unconfirmed) {
      concession.disabled = outcome.value !== 'partial';
      if (concession.disabled && concession.selected) purpose.value = '';
      if (volume) volume.parentElement.hidden = volume.disabled = purpose.value !== 'delivery';
    }
    box.hidden = box.disabled = !required;
    intervals.hidden = intervals.disabled = method.value !== 'records';
  }
  outcome.addEventListener('change',update);
  method.addEventListener('change',update);
  update();
  return () => {
    if (box.disabled) return;
    const basis = {method:method.value,source:source.value.trim()};
    if (unconfirmed) {
      basis.purpose = purpose.value;
      basis.verified = verified.checked;
      if (volume && !volume.disabled && volume.value) basis.verified_volume = volume.valueAsNumber;
    }
    if (method.value === 'records') {
      basis.intervals = [...rows.children].map(row => {
        const [from,until] = row.querySelectorAll('input');
        return {from:utcValue(from),until:utcValue(until)};
      });
    }
    return basis;
  };
}
