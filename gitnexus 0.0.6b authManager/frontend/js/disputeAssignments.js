import auth from './authManager.js';
import { button, element, paginate } from './listing.js';

const path = '/api/campaigns/settlement/attention';
const labels = { unassigned:'No reviewer', unavailable:'Reviewer unavailable', assigned:'Assigned' };

export function setupAssignments(admin, refreshPersonal) {
  if (!admin) return () => {};
  const root = document.getElementById('assignment-queue');
  const filter = root.querySelector('select');
  const status = root.querySelector('[role=status]');
  const list = root.querySelector('.assignment-list');
  root.hidden = false;
  let page = 1;
  let generation = 0;
  let saving = false;

  function card(row) {
    const box = element('article',null,'listing');
    const heading = element('div',null,'row');
    const title = (row.round === 2 ? 'Appeal' : 'Dispute') + ' · Booking #' + row.booking_id;
    heading.append(element('h4',title),element('span',labels[row.status],'badge'));
    box.append(heading,element('p',(row.overdue ? 'Overdue · Deadline was ' : 'Decision due by ') + row.due_on + ' UTC'));
    if (!row.can_assign) {
      box.append(element('p','No other eligible reviewer is available. The full amount stays reserved.','notes'));
      return box;
    }
    const actions = element('div',null,'listing-actions');
    const start = button(row.status === 'assigned' ? 'Change reviewer' : 'Assign reviewer',() => {
      const confirm = button('Confirm assignment',() => submit(row),'primary');
      actions.replaceChildren(element('p','The system selects an independent reviewer. The deadline and reserve stay unchanged.'),
        button('Cancel',() => { actions.replaceChildren(start); start.focus(); }),confirm);
      confirm.focus();
    });
    actions.append(start);
    box.append(actions);
    return box;
  }

  async function submit(row) {
    if (saving) return;
    saving = true;
    filter.disabled = true;
    list.inert = true;
    status.textContent = 'Checking assignment…';
    let notice;
    try {
      await auth.fetch(path+'/'+row.booking_id,{method:'POST',
        body:JSON.stringify({case_id:row.case_id,revision:row.revision})});
      notice = 'Reviewer assigned for booking #' + row.booking_id + '.';
    } catch (error) {
      notice = error.status === 409 || error.status === 404
        ? 'Assignment or case changed. Check the current queue.'
        : 'Could not confirm the change. Check the current queue before trying again.';
    } finally {
      saving = false;
      filter.disabled = false;
      list.inert = false;
    }
    // A lost response must never repeat the write.
    refreshPersonal();
    await load(page,notice);
    status.focus();
  }

  async function load(number = page, notice = '') {
    if (saving) return;
    const token = ++generation;
    page = number;
    list.replaceChildren();
    status.textContent = 'Loading assignments…';
    try {
      const { data,counts,pagination } = await auth.fetch(path+'?filter='+filter.value+'&page='+page);
      if (token !== generation) return;
      if (page > 1 && !data.length) return load(Math.max(1,pagination.totalPages),notice);
      filter.options[0].textContent = 'All flagged cases (' + counts.total + ')';
      filter.options[1].textContent = 'Without an active reviewer (' + counts.unassigned + ')';
      filter.options[2].textContent = 'Overdue (' + counts.overdue + ')';
      status.textContent = notice;
      list.append(...data.map(card));
      if (!data.length) list.append(element('p','No cases match this filter.','empty'));
      paginate(list,pagination,load);
    } catch (error) {
      if (token !== generation) return;
      if (error.status === 403) { root.hidden = true; return; }
      status.textContent = notice;
      list.append(element('p','Could not update the queue.'),button('Retry update',() => load(page,notice)));
    }
  }
  filter.addEventListener('change',() => load(1));
  return () => load();
}
