import { periodHint } from './availability.js';
import { reportPage } from './adPageReviews.js';
import { objectSummary, objectEditor } from './adObjects.js';
import { nextStep, closePanel } from './negotiation.js';
import auth from './authManager.js';
import { setupComparison } from './comparison.js';
import { replacementHistory } from './replacements.js';
import { lifecycle, archivePanel } from './campaignLifecycle.js';
import { campaignOutcomes } from './settlement.js';
import { campaignResults } from './reports.js';
import { historyPanel } from './placementHistory.js';
import { bookingPanel } from './bookings.js';
import { button, element, paginate, rate, reputationSummary } from './listing.js';
import { selected, saveSelection, chosenCampaign, rememberCampaign, choice, changed, changeSelection } from './selection.js';

const byId = id => document.getElementById(id);
const base = '/api/campaigns/';
const post = (path, body) => auth.fetch(base + path, { method: 'POST', body: JSON.stringify(body) });
const terms = item => [item.objective?.replaceAll('_', ' '), item.ad_format, rate(item.pricing || item)]
  .filter(Boolean).join(' · ');
const dates = item => item.start_date + ' — ' + item.end_date;
const exhaustedBudget = 'The full campaign budget has been accepted. Start a new campaign to send another request.';

function status(id, text = '', error = false) {
  byId(id).classList.toggle('error', error);
  byId(id).textContent = text;
}

function fail(id, error) {
  if (error.status === 401) return location.replace('login.html');
  status(id, error.status ? error.message : 'Connection failed. Please try again.', true);
  byId(id).scrollIntoView({ block: 'nearest' });
}

function requestCard(item, incoming, refresh, isCurrent, draft = {}) {
  const card = element('article', null, 'listing');
  const top = element('div', null, 'row');
  const badge = element('span', item.status, 'badge ' + item.status);
  top.append(element('h3', item.title), badge);
  card.append(top, element('p', item.platform_name + ' · ' + dates(item), 'metrics'),
    element('p', terms(item)));
  if (item.requested_url && !item.booking_id) card.append(element('p', 'Requested platform · ' + item.requested_url));
  if (item.ad_object) card.append(objectSummary(item.ad_object, !!item.booking_id));
  if (incoming && item.can_report_page) card.append(reportPage(item.id, item.ad_object.version, refresh));
  if (incoming) card.append(element('p', 'From ' + item.advertiser), reputationSummary(item.advertiser_reputation,true));
  if (item.description) card.append(element('p', item.description));
  if (item.message) card.append(element('p', item.message, 'notes'));
  card.append(nextStep(item));
  if (item.unavailable_reason) card.append(element('p', item.unavailable_reason, 'notes'));
  // Only refresh the affected card. A competing decision, or a lost response
  // after committing, must never cause us to submit the decision a second time.
  async function decide(row, value) {
    row.replaceChildren(element('p', 'Checking request…'));
    let confirmed = false;
    const valid = () => card.isConnected && isCurrent();
    function reenter() {
      const section = incoming ? '#requests/' : '#requests-sent/';
      sessionStorage.setItem('adnexus.resume', section + item.id);
      location.replace('login.html');
    }
    const path = 'requests/' + item.id;
    try {
      if (value === 'withdrawn') await post(path + '/withdraw', {});
      else await post(path, { status: value });
      confirmed = true;
    } catch (error) {
      if (!valid()) return;
      if (error.status === 401) return reenter();
      // Even if the POST response was lost, read the current decision first.
    }
    if (valid()) await readStatus();

    async function readStatus() {
      row.replaceChildren(element('p', 'Checking request…'));
      const query = new URLSearchParams({box: incoming ? 'incoming' : 'sent', id:item.id});
      let current;
      try {
        const { data } = await auth.fetch(base + 'requests?' + query);
        current = data[0];
      } catch (error) {
        if (!valid()) return;
        if (error.status === 401) return reenter();
        badge.textContent = 'Status unknown';
        badge.className = 'badge';
        row.replaceChildren(element('p', 'Could not check the current status.', 'error'),
          button('Retry update', readStatus));
        return;
      }
      if (!valid()) return;
      if (!current) {
        card.replaceChildren(element('p','Request not found.'));
        return;
      }
      const updated = requestCard(current, incoming, refresh, isCurrent, draft);
      card.replaceWith(updated);
      const pending = current.status === 'pending';
      const note = pending ? 'No decision recorded. The request is still pending. Try again.' :
        confirmed && value === current.status ? 'Request ' + value :
        'The current request status is ' + current.status + '.';
      status('request-status', note, pending);
      if (!confirmed) updated.firstElementChild.after(element('p', note, pending ? 'error' : 'notes'));
    }
  }

  if (!incoming && item.can_withdraw) {
    const row = element('div', null, 'listing-actions');
    const withdraw = button('Withdraw request', () => {
      const cancel = button('Keep request', () => row.replaceChildren(withdraw));
      const confirm = button('Confirm withdrawal', () => decide(row, 'withdrawn'), 'secondary danger');
      row.replaceChildren(element('p', 'You cannot resend this request for the same campaign.'), cancel, confirm);
      cancel.focus();
    });
    row.append(withdraw);
    card.append(row);
  }
  if (incoming && (item.status === 'pending' || item.can_decline)) {
    const row = element('div', null, 'listing-actions');
    row.append(button('Decline', () => decide(row, 'declined')));
    if (item.status === 'pending') row.append(button('Accept', () => decide(row, 'accepted'), 'primary'));
    card.append(row);
  }
  if (item.status === 'accepted' || item.booking_id) card.append(bookingPanel(item, refresh, incoming));
  card.append(historyPanel(item.id, item, draft));
  if (item.can_close) card.append(closePanel(item, refresh));
  return card;
}

function setupInbox() {
  const list = byId('request-list');
  const tabs = [...document.querySelectorAll('#mailboxes button')];
  let box = 'incoming';
  let notice = '';
  let requestId;
  let generation = 0;

  async function load(page = 1) {
    const version = ++generation;
    const controls = document.querySelectorAll('#requests button');
    for (const control of controls) control.disabled = true;
    for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.box === box));
    status('request-status', 'Loading…');
    try {
      const query = new URLSearchParams({ box, page });
      if (requestId) query.set('id', requestId);
      const result = await auth.fetch(base + 'requests?' + query);
      if (version !== generation) return;
      const isCurrent = () => version === generation;
      const refresh = () => { if (isCurrent()) return load(page); };
      list.replaceChildren(...result.data.map(item => requestCard(item, box === 'incoming', refresh, isCurrent)));
      if (!result.data.length) {
        list.append(element('p', requestId ? 'Request not found.' : 'No ' + box + ' requests yet.', 'empty'));
      }
      if (requestId && result.data[0]?.status === 'accepted' && !result.data[0].proposal) {
        list.querySelector('.booking details').open = true;
      }
      if (requestId && !byId('requests').hidden) {
        const heading = list.querySelector('h3');
        if (heading) {
          heading.tabIndex = -1;
          heading.focus({ preventScroll: true });
          byId('requests').scrollIntoView({ block: 'start' });
        }
      }
      paginate(list, result.pagination, load);
      status('request-status', notice);
      notice = '';
    } catch (error) {
      if (version !== generation) return;
      list.replaceChildren();
      fail('request-status', error);
    } finally {
      if (version === generation) {
        for (const control of controls) control.disabled = false;
      }
    }
  }

  for (const tab of tabs) tab.addEventListener('click', () => {
    location.hash = tab.dataset.box === 'sent' ? 'requests-sent' : 'requests';
  });
  byId('refresh-requests').addEventListener('click', () => load());
  return {
    open(hash, id) {
      box = hash === '#requests-sent' ? 'sent' : 'incoming';
      requestId = id;
      byId('all-requests').hidden = !id;
      byId('all-requests').href = hash;
      byId('mailboxes').hidden = Boolean(id);
      list.replaceChildren();
      load();
    },
    sent(count) {
      notice = count === 1 ? '1 request sent' : count + ' requests sent';
      location.hash = 'requests-sent';
    }
  };
}

function problem(item, draft, user) {
  if (!item || !item.formats.length || !(item.pricing.rate > 0)) return 'Platform unavailable. Remove it to continue.';
  if (item.user_id === user.id) return 'This is your own platform.';
  if (!draft) return '';
  if (draft.requested.includes(item.id)) return 'Already requested for this campaign.';
  if (item.pricing.currency !== draft.currency) return 'Select a campaign in ' + item.pricing.currency + '.';
  if (item.pricing.minimum_budget > Number(draft.budget_total)) return 'Minimum budget is ' + item.pricing.minimum_budget + ' ' + draft.currency;
  return '';
}

export function setupCampaigns(user) {
  const inbox = setupInbox();
  const compare = setupComparison();
  let ids = new Set();
  const editor = byId('campaign-form');
  const picker = byId('campaign-picker');
  const form = byId('placement-form');
  const chosen = byId('chosen');
  const formats = new Map();
  let editing = null;
  let changedFields = false;
  let campaigns = [];
  let catalog = new Map();
  let busy = false;

  let generation = 0;
  async function checkPeriods(draft, hints, blocked, version) {
    try {
      const { data } = await post('drafts/' + draft.id + '/availability', {
        platforms: [...hints.keys()], draft_version: draft.draft_version
      });
      if (version !== generation) return;
      for (const option of data) {
        const hint = hints.get(option.id);
        const reason = option.currency && option.currency !== draft.currency
          ? 'Currency changed. Refresh the selection.'
          : option.budget_status === 'insufficient'
            ? option.minimum_budget
              ? 'Minimum ' + option.minimum_budget + ' ' + option.currency +
                ' exceeds the budget left after accepted placements. Remove this platform to continue.'
              : exhaustedBudget
            : '';
        const valid = option.slot && !reason;
        if (!valid) blocked = true;
        hint.className = valid ? 'notes' : 'issue';
        hint.textContent = reason || periodHint(option);
        if (valid && option.budget_status === 'reserved') {
          hint.textContent += ' Booking requires releasing another reserve. Negotiations reserve neither dates nor budget.';
        }
      }
      byId('send').disabled = blocked || data.length !== hints.size;
    } catch (error) {
      if (version !== generation) return;
      for (const hint of hints.values()) hint.textContent = 'Could not check dates. Try again.';
      fail('send-status', error);
    }
  }

  const current = () => campaigns.find(item => item.id === Number(picker.value));

  const refreshArchive = archivePanel(changeState);
  async function changeState(draft,action) {
    if (busy) return;
    let problem;
    await run('campaign-status',async ()=>{
      try {
        await post('drafts/'+draft.id+'/lifecycle',{action,draft_version:draft.draft_version});
      } catch (error) { problem = error; }
    });
    // Re-read after a lost response. Never replay a transition from this form.
    if (action==='restore' && !problem && (editor.hidden || (!editing && !changedFields && !ids.size))) {
      editor.hidden = true;
      rememberCampaign(user,draft.id);
      picker.value = '';
    }
    await load();
    if (action==='archive' || action==='restore') await refreshArchive();
    if (problem) fail('campaign-status',problem);
  }

  function updateChoice(draft, change) {
    return run('send-status', async () => {
      try {
        await changeSelection(draft, change);
      } catch (error) {
        render();
        throw error;
      }
      restore(draft);
      render();
      return 'Selection saved';
    });
  }

  function restore(draft) {
    formats.clear();
    ids = draft ? new Set(draft.selection.items.map(item => item.id)) : selected(user);
    for (const item of draft?.selection.items || []) formats.set(item.id,item.format);
  }

  async function refreshCatalog(draft, resumeNew = false) {
    // A picker value may still refer to the campaign under an open editor.
    // Keep unsaved formats local to that editor across account section changes.
    const next = draft ? draft.selection.items.map(item => item.id) : [...selected(user)];
    const unsaved = resumeNew ? new Map(formats) : null;
    const result = next.length ? await auth.fetch('/api/platforms/search?limit=20&ids=' + next.join(',')) : {data:[]};
    restore(draft);
    if (unsaved) for (const id of ids) {
      if (unsaved.has(id)) formats.set(id,unsaved.get(id));
    }
    catalog = new Map(result.data.map(item => [item.id,item]));
  }

  function render() {
    const version = ++generation;
    const hints = new Map();
    const draft = editor.hidden ? current() : null;
    const stopped = !!draft && (draft.expired || draft.settled_at || ['paused','closing'].includes(draft.status));
    byId('new-campaign').hidden = !editor.hidden;
    byId('cancel-campaign').hidden = !campaigns.length;
    byId('campaign-choice').hidden = !draft;
    compare(draft);
    objectEditor(draft, run, render, load);
    if (draft) {
      const locked = draft.status!=='draft' || draft.requested.length > 0;
      byId('edit-campaign').hidden = locked;
      byId('edit-rule').textContent = draft.settled_at ? 'This campaign is final.' :
        locked ? 'Details locked after the first request. A new approved object applies only to new requests.' :
        'Editable until the first request.';
      const summary = [draft.objective.replaceAll('_', ' '), draft.budget_total + ' ' + draft.currency, dates(draft)];
      const brief = byId('campaign-brief');
      brief.replaceChildren(element('strong', summary.join(' · ')));
      const accepted = draft.accepted_total ?? '0.00';
      const reserved = draft.reserved_total ?? '0.00';
      const remaining = draft.budget_remaining ?? draft.budget_total;
      brief.append(element('p', 'Accepted ' + accepted + ' ' + draft.currency +
        ' · Reserved ' + reserved + ' ' + draft.currency + ' · Remaining ' + remaining + ' ' + draft.currency, 'budget'));
      brief.append(lifecycle(draft, changeState));
      if (draft.placements?.length || draft.can_close) brief.append(campaignOutcomes(draft, load));
      if (draft.replacements?.length) brief.append(replacementHistory(draft,load,() => byId('new-campaign').click()));
      if (draft.results) brief.append(campaignResults(draft.results));
      if (draft.description) brief.append(element('p', draft.description));
      if (draft.expired && !draft.settled_at) brief.append(element('p', locked ?
        'Campaign dates have passed. Existing obligations remain in effect.' : 'Campaign dates have passed. Edit the dates to continue.'));
    }
    chosen.replaceChildren();
    const guide = byId('selection-guide');
    const exhausted = draft && Number(draft.accepted_total) >= Number(draft.budget_total);
    guide.textContent = !draft ? 'Create a campaign to save your selection across devices.'
      : draft.settled_at ? 'This campaign is closed.'
      : draft.expired ? 'Choose a campaign with upcoming dates.'
      : draft.status==='paused' ? 'Resume the campaign before choosing platforms or sending requests.'
      : draft.status==='closing' ? 'New requests are closed for this campaign.'
      : exhausted ? exhaustedBudget
      : !user.email_verified ? 'Verify your email in Profile before sending requests.'
      : !draft.ad_object ? 'Submit the advertising object for review. You can choose platforms now.'
      : draft.ad_object.page_review ? 'Check the reported page before sending new requests.'
      : draft.ad_object.status === 'pending' ? 'Selection saved. Awaiting independent review of the object.'
      : draft.ad_object.status !== 'approved' ? 'See the review above and correct the object before sending.'
      : !ids.size ? 'Your object is approved. Choose a platform in the catalog.'
      : 'Selection saved. Review the current address, price, format and available dates below.';
    let blocked = stopped || exhausted || !user.email_verified ||
      draft?.ad_object?.status !== 'approved' || !!draft?.ad_object?.page_review;
    if (!ids.size && !exhausted && !stopped) chosen.append(element('p', 'Choose one or more platforms in the catalog.', 'empty'));
    for (const id of ids) {
      const item = catalog.get(id);
      const card = element('article', null, 'listing');
      const top = element('div', null, 'row');
      const remove = button('Remove', () => {
        if (draft) return updateChoice(draft, {remove:id});
        ids.delete(id);
        saveSelection(user, ids);
        status('send-status');
        render();
      });
      top.append(element('h4', item?.name || 'Platform #' + id));
      if (!stopped && (draft || !editing)) top.append(remove);
      card.append(top);
      if (item) card.append(element('p', item.url),
        element('p', 'Verified access applies to this platform only.', 'notes'),
        element('p', terms(item) + ' · Minimum ' + (item.pricing.minimum_budget ?? 0) + ' ' + item.pricing.currency, 'metrics'),
        reputationSummary(item.reputation));
      const saved = draft?.selection.items.find(entry => entry.id === id);
      if (saved && item && saved.pricing.minimum_budget !== item.pricing.minimum_budget) {
        card.append(element('p', 'Minimum changed · ' + (saved.pricing.minimum_budget ?? 0) + ' ' + saved.pricing.currency +
          ' → ' + (item.pricing.minimum_budget ?? 0) + ' ' + item.pricing.currency, 'issue'));
      }
      const reason = problem(item, draft, user);
      if (reason) {
        blocked = true;
        card.append(element('p', reason, 'issue'));
      } else if (changed(saved,item)) {
        blocked = true;
        card.append(element('p','Listing or terms changed. Previously saved · ' + saved.url +
          ' · ' + rate({...saved.pricing,unit_price:saved.pricing.rate,metric_rate:saved.pricing.metricRate}) + ' · ' + saved.format, 'issue'));
        if (!stopped) card.append(button('Use current listing', () =>
          updateChoice(draft,{add:[choice(item,item.formats.includes(saved.format) ? saved.format : item.formats[0])]})));
      } else {
        const label = element('label', 'Ad format');
        const select = element('select');
        for (const name of item.formats) select.add(new Option(name, name));
        if (item.formats.includes(formats.get(id))) select.value = formats.get(id);
        formats.set(id, select.value);
        select.disabled = stopped || (!draft && !!editing);
        select.addEventListener('change', () => {
          if (draft) return updateChoice(draft,{add:[choice(item,select.value)]});
          formats.set(id,select.value);
        });
        label.append(select);
        if (draft && !stopped) {
          const hint = element('p', 'Checking available dates…', 'notes');
          hint.setAttribute('role', 'status');
          hints.set(id, hint);
          card.append(hint);
        }
        card.append(label);
      }
      chosen.append(card);
    }
    byId('send-panel').hidden = !draft || stopped || !ids.size;
    byId('send').disabled = true;
    if (hints.size) checkPeriods(draft, hints, blocked, version);
    byId('send').textContent = ids.size === 1 ? 'Send request' : 'Send ' + ids.size + ' requests';
  }

  function newDraft(draft = null) {
    editing = draft;
    status('campaign-status');
    editor.reset();
    changedFields = false;
    byId('save-campaign').textContent = draft ? 'Save campaign' : 'Create campaign';
    editor.hidden = false;
    editor.elements.start_date.min = new Date().toISOString().slice(0, 10);
    const first = catalog.values().next().value;
    if (draft) {
      for (const field of editor.querySelectorAll('[name]')) field.value = draft[field.name] ?? '';
    } else if (first) editor.elements.currency.value = first.pricing.currency;
    render();
  }

  async function run(statusId, action) {
    if (busy) return;
    busy = true;
    const panel = byId('campaigns');
    panel.inert = true;
    status(statusId, 'Working…');
    try {
      const result = await action();
      status(statusId, result);
    } catch (error) {
      if (statusId === 'send-status' && error.status === 409) {
        const draft = current();
        try {
          const fresh = (await auth.fetch(base + 'drafts')).data.find(d => d.id === draft.id);
          if (fresh && fresh.draft_version === draft.draft_version) {
            Object.assign(draft, fresh);
            await refreshCatalog(draft);
          }
        } catch { /* Retain the selection and show the original conflict. */ }
        render();
      }
      fail(statusId, error);
    } finally {
      panel.inert = false;
      busy = false;
    }
  }

  function load() {
    return run('campaign-status', async () => {
      // A failed refresh must not leave the previous campaign's send button
      // or object editor attached to a different campaign in the picker.
      ++generation;
      byId('send').disabled = true;
      byId('retry-campaigns').hidden = true;
      const resumeNew = !editor.hidden && !editing;
      const previous = editing && !editor.hidden ? editing.id : picker.value || chosenCampaign(user);
      let creating;
      try {
        const { data } = await auth.fetch(base + 'drafts');
        const target = data.find(c => c.id === Number(previous)) || data[0];
        creating = resumeNew || !target || (previous === 'new' && selected(user).size);
        await refreshCatalog(creating ? null : target, resumeNew);
        campaigns = data;
        picker.replaceChildren(...campaigns.map(item => new Option(item.title, item.id)));
        if (target) picker.value = target.id;
        form.hidden = false;
      } catch (error) {
        byId('campaign-choice').hidden = form.hidden = true;
        byId('retry-campaigns').hidden = false;
        throw error;
      }
      if (creating && editor.hidden) newDraft();
      else {
        if (editor.hidden) rememberCampaign(user,picker.value);
        render();
      }
    });
  }

  byId('retry-campaigns').addEventListener('click',load);
  byId('recheck-dates').addEventListener('click', () => {
    status('send-status');
    load();
  });
  editor.addEventListener('input', () => {
    changedFields = true;
    status('campaign-status');
  });
  picker.addEventListener('change', () => {
    rememberCampaign(user, picker.value);
    status('send-status');
    form.reset();
    load();
  });
  byId('edit-campaign').addEventListener('click', () => {
    newDraft(current());
    editor.elements.title.focus();
  });
  byId('new-campaign').addEventListener('click', async () => {
    await run('campaign-status',async () => {
      await refreshCatalog(null);
      rememberCampaign(user,'new');
      newDraft();
    });
    // The form cannot receive focus while run() keeps the panel inert.
    if (!editor.hidden) editor.elements.title.focus();
  });
  byId('cancel-campaign').addEventListener('click', () => {
    editor.hidden = true;
    rememberCampaign(user,picker.value);
    status('campaign-status');
    load();
  });
  editor.addEventListener('submit', event => {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(editor));
    fields.budget_total = Number(fields.budget_total);
    run('campaign-status', async () => {
      if (!editing && ids.size) {
        fields.selection = [...ids].map(id => {
          const item = catalog.get(id);
          if (!item || !item.formats.length) throw new Error('Remove unavailable platforms before creating a campaign.');
          return choice(item,formats.get(id));
        });
      }
      const { data } = editing
        ? await auth.fetch(base + 'drafts/' + editing.id, {
          method: 'PUT', body: JSON.stringify({ ...fields, draft_version: editing.draft_version })
        })
        : await post('drafts', fields);
      const saved = { ...data, ad_object: editing?.ad_object, requested: [],
        selection: editing?.selection || data.selection || {revision:0,items:[]} };
      if (!editing) saveSelection(user,new Set());
      restore(saved);
      if (editing) {
        campaigns[campaigns.findIndex(item => item.id === data.id)] = saved;
        picker.querySelector('option[value="' + data.id + '"]').textContent = data.title;
      } else {
        campaigns.unshift(saved);
        picker.prepend(new Option(data.title, data.id));
      }
      picker.value = data.id;
      rememberCampaign(user, data.id);
      editor.hidden = true;
      form.reset();
      render();
      return editing ? 'Campaign updated' : 'Campaign created';
    });
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (byId('send').disabled) return;
    const platforms = [...ids].map(id => {
      const { model, rate, currency, period, metric, metricRate, minimum_budget } = catalog.get(id).pricing;
      return { id, platform_version: catalog.get(id).platform_version, format: formats.get(id),
        model, rate, currency, period, metric, metricRate, minimum_budget };
    });
    run('send-status', async () => {
      const { data } = await post('requests', {
        campaignId: current().id, selection_revision: current().selection.revision, object_version: current().ad_object.version, draft_version: current().draft_version, platforms, message: form.elements.message.value
      });
      ids.clear();
      current().selection.items = [];
      current().status = 'active';
      current().requested.push(...platforms.map(item=>item.id));
      form.reset();
      render();
      inbox.sent(data.length);
    });
  });
  return (hash, id) => hash === '#campaigns' ? load() : inbox.open(hash, id);
}
