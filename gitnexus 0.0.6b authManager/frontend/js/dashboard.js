import auth from './authManager.js';
import { setupNotifications } from './notifications.js';
import { setupPlatforms } from './platforms.js';
import { setupPlacementCalendar } from './placementCalendar.js';
import { setupTasks } from './tasks.js';
import { setupBookings } from './bookingManagement.js';
import { setupCampaigns } from './campaigns.js';

const byId = id => document.getElementById(id);

function report(element, message, error = false) {
  element.classList.toggle('error', error);
  element.textContent = message;
}

function fail(element, error) {
  if (error.status === 401) return location.replace('login.html');
  report(element, error.status ? error.message : 'Connection failed. Please try again.', true);
}

function profileEditor(user) {
  const form = byId('profile-form');
  const status = byId('save-status');
  const { timezone, bio } = form.elements;
  const zones = new Set(['UTC', ...(Intl.supportedValuesOf?.('timeZone') || []), user.profile?.timezone]);
  for (const zone of zones) if (zone) timezone.add(new Option(zone.replaceAll('_', ' '), zone));
  const controls = [...form.querySelectorAll('[name]')];
  let original;
  function changes() {
    return Object.fromEntries(controls.filter(el => el.value !== original[el.name]).map(el => [el.name, el.value]));
  }
  function update() {
    form.querySelector('.counter').textContent = bio.value.length + ' / 500';
    for (const button of form.querySelectorAll('button')) button.disabled = !Object.keys(changes()).length;
  }
  function populate(profile) {
    for (const field of controls) {
      field.value = profile?.[field.name] ?? (field.options ? field.options[0].value : '');
    }
    original = Object.fromEntries(new FormData(form));
    update();
  }
  populate(user.profile);
  form.addEventListener('input', () => {
    report(status, '');
    update();
  });
  form.addEventListener('reset', e => {
    e.preventDefault();
    populate(original);
    report(status, '');
  });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const fields = changes();
    if (!Object.keys(fields).length) return;
    for (const el of form.elements) el.disabled = true;
    report(status, 'Saving…');
    try {
      const result = await auth.fetch('/api/users/' + user.id + '/profile', {
        method: 'PUT', body: JSON.stringify(fields)
      });
      user.profile = result.profile;
      report(status, 'Changes saved');
    } catch (error) {
      fail(status, error);
      return;
    } finally {
      for (const el of form.elements) el.disabled = false;
      update();
    }
    populate(user.profile);
  });
}

async function sessions() {
  const list = byId('session-list');
  const status = byId('session-status');
  const reload = byId('reload-sessions');
  if (reload.disabled) return;
  reload.disabled = true;
  report(status, 'Loading…');
  try {
    const data = await auth.fetch('/api/users/sessions');
    list.replaceChildren();
    for (const item of data.sessions) {
      const row = document.createElement('li');
      const detail = document.createElement('div');
      const device = document.createElement('strong');
      device.textContent = item.browser + ' · ' + item.os;
      const date = document.createElement('p');
      date.textContent = 'Signed in ' + new Date(item.createdAt).toLocaleString();
      detail.append(device, date);
      const action = document.createElement(item.current ? 'span' : 'button');
      action.textContent = item.current ? 'This session' : 'End session';
      if (!item.current) {
        action.className = 'secondary';
        action.addEventListener('click', async () => {
          action.disabled = true;
          try {
            await auth.fetch('/api/users/sessions/' + encodeURIComponent(item.id), { method: 'DELETE' });
            row.remove();
            report(status, 'Session ended');
          } catch (error) {
            fail(status, error);
            action.disabled = false;
          }
        });
      }
      row.append(detail, action);
      list.append(row);
    }
    report(status, '');
  } catch (error) {
    fail(status, error);
  } finally {
    reload.disabled = false;
  }
}

export function mountDashboard(user) {
  byId('username').textContent = user.username;
  byId('email').textContent = user.email;
  byId('role').textContent = user.is_admin ? 'Administrator' : user.is_moderator ? 'Moderator' : 'Member';
  document.querySelector('.avatar').textContent = user.username.slice(0, 2).toUpperCase();
  profileEditor(user);
  accountAccess(user);
  emailChange(user);
  byId('reload-sessions').addEventListener('click', sessions);

  const showCalendar = setupPlacementCalendar();
  const showTasks = setupTasks();
  const showPlatforms = setupPlatforms(user.is_admin);
  const showCampaigns = setupCampaigns(user);
  const showBookings = setupBookings();
  const notifications = setupNotifications();
  document.querySelector('#sections a[href="#review"]').hidden = !(user.is_admin || user.is_moderator);
  const links = [...document.querySelectorAll('#sections a:not([hidden])')];
  function selectSection() {
    const booking = location.hash.match(/^#bookings\/([1-9]\d{0,9})(?:\/(change|creative|publication|report|execution|settlement))?$/);
    const request = location.hash.match(/^(#requests(?:-sent)?)(?:\/([1-9]\d{0,9}))?$/);
    const hash = booking ? '#bookings' : request ? '#requests' : location.hash;
    const fromCalendar = booking && !byId('calendar').hidden;
    const active = links.find(link => link.hash === hash) || links[0];
    for (const link of links) {
      byId(link.hash.slice(1)).hidden = active !== link;
      if (active === link) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    if (active.hash === '#sessions') sessions();
    if (active.hash === '#calendar') showCalendar();
    if (active.hash === '#tasks') showTasks();
    if (active.hash === '#campaigns' || active.hash === '#requests') {
      showCampaigns(request?.[1] || location.hash, request?.[2]);
    }
    if (active.hash === '#bookings') {
      byId('back-to-calendar').hidden = !fromCalendar;
      showBookings(booking?.[1], booking?.[2]);
      if (fromCalendar) {
        byId('back-to-calendar').focus({ preventScroll: true });
        byId('bookings').scrollIntoView({ block: 'start' });
      }
    }
    if (active.hash === '#notifications') notifications.load();
    else notifications.count();
    if (active.hash === '#platforms' || active.hash === '#review') showPlatforms(active.hash);
  }
  window.addEventListener('hashchange', selectSection);
  selectSection();
}

function accountAccess(user) {
  const resend = byId('resend-email');
  const message = byId('email-result');
  function verified() {
    user.email_verified = true;
    byId('first-order').hidden = false;
    byId('email-check').classList.add('verified');
    byId('email-state').textContent = 'Email verified';
    resend.hidden = byId('email-help').hidden = true;
    message.textContent = '';
  }
  if (user.email_verified) verified();
  const delivery = sessionStorage.getItem('adnexus.verification');
  sessionStorage.removeItem('adnexus.verification');
  if (delivery === 'unavailable' && !user.email_verified) {
    report(message, 'Email delivery failed. Please try again later.', true);
  }
  window.addEventListener('storage', async event => {
    if (event.key !== 'adnexus.verified' || user.email_verified) return;
    try {
      if ((await auth.fetch('/api/users/me')).email_verified) verified();
    } catch (error) { fail(message, error); }
  });
  resend.addEventListener('click', async () => {
    resend.disabled = true;
    report(message, 'Sending…');
    try {
      const result = await auth.fetch('/api/users/' + user.id + '/verify-email/send', { method: 'POST' });
      if (result.status === 'verified') verified();
      else report(message, 'Email sent. Use the newest link within 24 hours.');
    } catch (error) { fail(message, error); }
    finally { resend.disabled = false; }
  });
  const form = byId('change-password');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button');
    if (button.disabled) return;
    button.disabled = true;
    const status = byId('password-result');
    report(status, 'Updating…');
    try {
      await auth.fetch('/api/users/change-password', {
        method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form)))
      });
      form.reset();
      auth.endSession();
      sessionStorage.setItem('adnexus.passwordChanged', '1');
      location.replace('login.html');
    } catch (error) { fail(status, error); }
    finally { button.disabled = false; }
  });
}

function emailChange(user) {
  const form = byId('change-email');
  const { currentPassword, code } = form.elements;
  const toggle = byId('email-switch');
  const submit = form.querySelector('[type=submit]');
  const message = byId('change-email-result');
  function mode(confirming) {
    code.value = currentPassword.value = '';
    currentPassword.parentElement.hidden = currentPassword.disabled = confirming;
    code.parentElement.hidden = code.disabled = !confirming;
    toggle.textContent = confirming ? 'Request another code' : 'I have a code';
    submit.textContent = confirming ? 'Confirm new email' : 'Send code';
    report(message, confirming ? 'Enter the latest code sent to the new address. It expires in 30 minutes.' : '');
    if (confirming && form.elements.email.value) code.focus();
    else form.elements.email.focus();
  }
  toggle.addEventListener('click', () => mode(code.disabled));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const requesting = code.disabled;
    const body = JSON.stringify(Object.fromEntries(new FormData(form)));
    toggle.disabled = submit.disabled = true;
    form.elements.email.readOnly = true;
    report(message, requesting ? 'Sending…' : 'Confirming…');
    try {
      if (requesting) {
        const response = await auth.fetch('/api/users/' + user.id, { method: 'PUT', body });
        if (response.confirmationRequired) mode(true);
      } else {
        await auth.fetch('/api/users/confirm-email-change', { method: 'POST', body });
        form.reset();
        auth.endSession();
        sessionStorage.setItem('adnexus.emailChanged', '1');
        location.replace('login.html');
      }
    } catch (error) { fail(message, error); }
    finally {
      currentPassword.value = '';
      toggle.disabled = submit.disabled = form.elements.email.readOnly = false;
    }
  });
}
