import auth from './authManager.js';
import { button, element } from './listing.js';

// Keep editable text on this page only. A stale form must not be submitted
// against the new version, even if the original response never arrived.
function previousInput(article) {
  const values = [];
  for (const input of article.querySelectorAll('form textarea, form input')) {
    if (input.readOnly || input.type === 'hidden' || !input.value || input.value === input.defaultValue) continue;
    const value = input.type === 'file' ? input.files[0]?.name : input.value;
    const name = input.closest('label')?.firstChild?.textContent || 'Value';
    if (value) values.push(name + ' · ' + value);
  }
  if (!values.length) return;
  const panel = element('details', null, 'previous-input');
  panel.append(element('summary', 'Previous form values'),
    element('p', 'Check the current booking before reusing these values. Select any files again.'));
  for (const value of values) panel.append(element('p', value, 'notes'));
  return panel;
}

export function resumeBooking(id, section) {
  sessionStorage.setItem('adnexus.resume', '#bookings/' + id + '/' + section);
  location.replace('login.html');
}

export function bookingRecovery(article, id, render) {
  let reading = false;
  return async function recover(error, section) {
    if (!article.isConnected) return true;
    if (error.status === 401) {
      resumeBooking(id, section);
      return true;
    }
    if (error.status && error.status !== 409 && error.status < 500) return false;
    if (reading) return true;
    reading = true;
    const values = previousInput(article);
    const status = element('div', null, 'notes');
    status.setAttribute('role','status');
    article.before(status);
    article.inert = true;
    await read();
    return true;

    async function read() {
      status.textContent = 'Checking the latest booking…';
      let current;
      try {
        const { data } = await auth.fetch('/api/campaigns/bookings?id=' + id);
        current = data[0];
      } catch (failure) {
        if (!article.isConnected) return;
        if (failure.status === 401) return resumeBooking(id,section);
        status.replaceChildren(element('p','Could not check the booking.'),
          button('Retry update',read));
        status.scrollIntoView({block:'nearest'});
        return;
      }
      if (!article.isConnected) return;
      if (!current) {
        article.remove();
        status.textContent = 'Booking no longer available.';
        return;
      }
      const updated = render(current, section);
      const note = error.status === 409 ? error.message :
        'Connection interrupted. Check the current booking before trying again.';
      const latest = section === 'change' && current.latest_change_status
        ? ' Latest change · ' + current.latest_change_status + '.' : '';
      status.textContent = note + latest + ' Current booking shown below.';
      if (values) status.append(values);
      article.replaceWith(updated);
      updated.prepend(status);
      status.scrollIntoView({block:'nearest'});
    }
  };
}
