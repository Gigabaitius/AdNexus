import auth from './authManager.js';
import { button, element } from './listing.js';
import { adPreview } from './adPreview.js';

const labels = { empty: 'Not submitted', draft: 'Private draft', submitted: 'In review',
  changes_requested: 'Changes requested', approved: 'Approved' };
const formats = { native: 'Optional image', banner: 'Banner image', stories: 'Story image',
  carousel: 'Carousel images (2–5)', audio: 'Audio file', video: 'Video file' };
const types = { 'image/jpeg': 'JPEG', 'image/png': 'PNG', 'image/webp': 'WebP', 'audio/mpeg': 'MP3',
  'audio/wav': 'WAV', 'video/mp4': 'MP4', 'video/webm': 'WebM' };

// The Windows file picker may omit the MIME type or report a WAV alias.
// These hints are only for preview. The server checks the uploaded bytes.
const extensions = { 'image/jpeg': ['.jpeg', '.jpg'], 'image/png': ['.png'], 'image/webp': ['.webp'],
  'audio/mpeg': ['.mp3'], 'audio/wav': ['.wav'], 'video/mp4': ['.mp4'], 'video/webm': ['.webm'] };

function previewFile(file, allowed) {
  if (allowed.includes(file.type)) return file;
  const name = file.name.toLowerCase();
  const type = allowed.find(mime => extensions[mime].some(ext => name.endsWith(ext)));
  return type ? new File([file], file.name, { type }) : file;
}

function field(container, caption, control, attributes) {
  const label = element('label', caption);
  Object.assign(control, attributes);
  label.append(control);
  container.append(label);
  return control;
}

function feedback(version) {
  const note = element('div', null, 'ad-feedback');
  note.append(element('strong', 'Publisher feedback · Version ' + version.version),
    element('p', version.review_comment));
  return note;
}

function editor(result, version, url, send) {
  const { spec, format } = result;
  const form = element('form', null, 'ad-editor');
  const grid = element('div', null, 'creative-grid');
  const controls = element('div');
  const preview = adPreview(format, url, version);
  const headline = field(controls, 'Headline', element('input'), {
    name: 'headline', maxLength: 120, value: version?.headline || '', required: true
  });
  const body = field(controls, 'Ad text', element('textarea'), {
    name: 'body', rows: 4, maxLength: 2000, value: version?.body || ''
  });
  const cta = field(controls, 'Button text', element('input'), {
    name: 'cta', maxLength: 40, value: version?.cta ?? 'Learn more'
  });
  const destination = field(controls, 'Destination URL', element('input'), {
    name: 'landing_url', type: 'url', maxLength: 2048, placeholder: 'https://example.com', value: result.destination || version?.landing_url || '', readOnly: !!result.destination
  });
  const picker = field(controls, formats[format], element('input'), {
    type: 'file', accept: spec.types.flatMap(type => [type, ...extensions[type]]).join(','), multiple: spec.max > 1
  });
  const hint = spec.types.map(type => types[type]).join(', ') + ' · Up to ' + spec.megabytes + ' MB per file';
  controls.append(element('small', hint));
  const saved = version?.files || [];
  const files = element('div', null, 'ad-file-actions');
  controls.append(files);
  let mode = 'keep';

  function updateMedia(action) {
    mode = action;
    if (action !== 'replace') picker.value = '';
    picker.setCustomValidity('');
    const selected = action === 'replace' ? Array.from(picker.files, file => previewFile(file, spec.types))
      : action === 'keep' ? saved : [];
    let error = '';
    if (selected.length > spec.max) error = 'Choose up to ' + spec.max + ' files.';
    if (action === 'replace' && selected.some(file => !spec.types.includes(file.type) || file.size > spec.megabytes * 1048576)) {
      error = 'Check the file type and size.';
    }
    picker.setCustomValidity(error);
    files.replaceChildren();
    if (error) files.append(element('span', error, 'issue'));
    if (selected.length) files.append(button('Remove media', () => updateMedia('remove')));
    if (action !== 'keep' && saved.length) files.append(button('Restore saved media', () => updateMedia('keep')));
    preview.setFiles(error ? [] : selected);
  }
  picker.addEventListener('change', () => updateMedia(picker.files.length ? 'replace' : 'keep'));
  updateMedia('keep');
  form.addEventListener('input', () => {
    preview.setText({ headline: headline.value, body: body.value, cta: cta.value, landing_url: destination.value });
    for (const control of [body, cta, destination]) control.setCustomValidity('');
  });
  const display = element('div', null, 'creative-display');
  display.append(element('h4', 'Live preview'), preview.panel);
  grid.append(controls, display);
  const actions = element('div', null, 'listing-actions');
  const draft = element('button', 'Save ad draft', 'secondary');
  const submit = element('button', 'Send for review', 'primary');
  draft.addEventListener('click', () => {
    for (const control of [body, cta, destination]) control.setCustomValidity('');
  });
  actions.append(draft, submit);
  form.append(grid, element('p', 'Only you can see your draft. Sending locks this version for publisher review.'), actions);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const sending = event.submitter === submit;
    if (sending) {
      const missing = [body, cta, destination].find(input => !input.value.trim());
      if (missing) {
        missing.setCustomValidity('Complete this field before sending.');
        missing.reportValidity();
        return;
      }
    }
    const data = new FormData(form);
    data.set('action', sending ? 'submit' : 'draft');
    data.set('revision', version?.revision ?? 0);
    data.set('media', mode);
    if (mode === 'replace') for (const file of picker.files) data.append('files', file);
    send('', { method: 'PUT', body: data }, sending ? 'Sent for review' : 'Draft saved');
  });
  return form;
}

function reviewForm(version, send) {
  const form = element('form', null, 'ad-review');
  const comment = field(form, 'Review comment', element('textarea'), {
    rows: 3, maxLength: 1000, placeholder: 'Required when requesting changes'
  });
  const actions = element('div', null, 'listing-actions');
  const revise = element('button', 'Request changes', 'secondary');
  const approve = element('button', 'Approve ad', 'primary');
  approve.addEventListener('click', () => comment.setCustomValidity(''));
  actions.append(revise, approve);
  form.append(actions);
  comment.addEventListener('input', () => comment.setCustomValidity(''));
  form.addEventListener('submit', event => {
    event.preventDefault();
    const approving = event.submitter === approve;
    if (!approving && !comment.value.trim()) {
      comment.setCustomValidity('Describe the changes you need.');
      comment.reportValidity();
      return;
    }
    const decision = approving ? 'approved' : 'changes_requested';
    send('/review', { method: 'POST', body: JSON.stringify({
      revision: version.revision, decision, comment: comment.value
    }) }, approving ? 'Ad approved' : 'Changes requested');
  });
  return form;
}

function versionHistory(result, url) {
  const history = element('details', null, 'ad-history');
  history.append(element('summary', 'Version history'));
  const list = element('div');
  const more = button('Earlier versions', async () => {
    more.disabled = true;
    try {
      const next = await auth.fetch(url + '?page=' + (page + 1));
      append(next.data);
      page++;
      more.hidden = page >= next.pagination.totalPages;
    } catch (error) {
      more.textContent = 'Retry earlier versions';
    } finally {
      more.disabled = false;
    }
  });
  let page = 1;
  more.hidden = result.pagination.totalPages <= 1;
  history.append(list, more);

  function append(versions) {
    for (const version of versions) {
      const entry = element('details');
      const time = new Date(version.submitted_at).toLocaleString();
      entry.append(element('summary', 'Version ' + version.version + ' · ' + labels[version.status] + ' · ' + time));
      entry.addEventListener('toggle', () => {
        if (!entry.open) return;
        entry.append(adPreview(result.format, url, version).panel);
        if (version.review_comment) entry.append(feedback(version));
      }, { once: true });
      list.append(entry);
    }
  }
  append(result.data.filter(ad => ad.status !== 'draft'));
  history.hidden = !list.childElementCount;
  return history;
}

export function creativePanel(item, onApproved) {
  const url = '/api/campaigns/bookings/' + item.id + '/creative';
  const panel = element('details', null, 'creative');
  const summary = element('summary');
  const state = element('span');
  const content = element('div');
  const message = element('p');
  message.setAttribute('role', 'status');
  summary.append(element('strong', 'Ad creative'), state);
  panel.append(summary, content, message);
  let loaded = false;
  let busy = false;

  function setState(value) {
    state.className = 'ad-state ' + value;
    state.textContent = labels[value];
  }
  function report(text, failed = false) {
    message.classList.toggle('error', failed);
    message.textContent = text;
    if (failed) message.scrollIntoView({ block: 'nearest' });
  }
  async function send(path, options, notice) {
    if (busy) return;
    busy = true;
    const controls = content.querySelectorAll(':enabled');
    controls.forEach(input => { input.disabled = true; });
    report('Saving…');
    try {
      await auth.fetch(url + path, options);
      await load(notice);
    } catch (error) {
      if (error.status === 401) return location.replace('login.html');
      report(error.message, true);
    } finally {
      controls.forEach(input => { input.disabled = false; });
      busy = false;
    }
  }

  async function load(notice = '') {
    loaded = true;
    content.replaceChildren();
    report('Loading…');
    try {
      const result = await auth.fetch(url);
      const current = result.data[0];
      setState(current?.status || 'empty');
      if (current?.status === 'approved' && item.creative_status !== 'approved') onApproved();
      const advertiser = result.role === 'advertiser';
      const editable = !result.locked && advertiser &&
        (!current || ['draft', 'changes_requested'].includes(current.status));
      if (result.locked) content.append(element('p', result.locked));
      if (current) {
        const version = current.version + Number(editable && current.status === 'changes_requested');
        content.append(element('h4', 'Version ' + version, 'ad-version'));
        const reviewed = current.status === 'draft' ? result.data[1] : current;
        if (reviewed?.review_comment) content.append(feedback(reviewed));
      }
      if (editable) content.append(editor(result, current, url, send));
      else if (current) {
        content.append(adPreview(result.format, url, current).panel);
        if (!advertiser && !result.locked && current.status === 'submitted') {
          content.append(element('p', 'Compare this version with the reviewed object and the placement terms before approval.', 'notes'));
          content.append(reviewForm(current, send));
        }
      } else if (!result.locked) content.append(element('p', 'Waiting for the advertiser to submit an ad.'));
      content.append(versionHistory(result, url));
      report(notice);
    } catch (error) {
      if (error.status === 401) return location.replace('login.html');
      loaded = false;
      report(error.message + ' Reopen Ad creative to retry.', true);
    }
  }

  setState(item.creative_status);
  panel.addEventListener('toggle', () => { if (panel.open && !loaded) load(); });
  return panel;
}
