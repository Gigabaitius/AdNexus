import auth from './authManager.js';
import { selected, limit, saveSelection, rememberCampaign } from './selection.js';

async function loadPartial(id) {
  const response = await fetch('partials/' + id + '.html');
  if (!response.ok) throw new Error('Unable to load ' + id);
  document.getElementById(id).innerHTML = await response.text();
}

function showError(error) {
  const message = document.getElementById('form-error') || document.getElementById('site-error');
  message.textContent = error.status ? error.message : 'Cannot reach the service. Please try again.';
}

const form = document.querySelector('form[data-auth]');
if (form) {
  const id = Number(new URLSearchParams(location.search).get('platform'));
  const fromCatalog = Number.isInteger(id) && id > 0 && id <= 2147483647;
  if (sessionStorage.getItem('adnexus.passwordChanged') && form.dataset.auth === 'login') {
    sessionStorage.removeItem('adnexus.passwordChanged');
    const info = document.createElement('p');
    info.textContent = 'Password changed. Log in with your new password.';
    form.before(info);
  }
  if (fromCatalog) document.querySelector('.panel a[href="register.html"], .panel a[href="login.html"]').search = '?platform=' + id;
  if (form.dataset.auth === 'login' && sessionStorage.getItem('adnexus.emailChanged')) {
    sessionStorage.removeItem('adnexus.emailChanged');
    const info = document.createElement('p');
    info.textContent = 'Email changed. Log in with your new email or username.';
    form.before(info);
  }
  const include = document.createElement('input');
  if (fromCatalog) {
    include.type = 'checkbox';
    include.autocomplete = 'off';
    const label = document.createElement('label');
    label.className = 'catalog-consent';
    include.disabled = true;
    const listing = document.createElement('small');
    listing.textContent = 'Checking the selected listing…';
    fetch('/api/platforms/search?ids=' + id).then(response => response.json()).then(({data}) => {
      const offer = data?.find(item => item.id === id);
      if (!offer) throw new Error();
      listing.textContent = offer.name + ' · ' + offer.url;
      include.disabled = false;
    }).catch(() => { listing.textContent = 'Listing unavailable. You can still continue without it.'; });
    label.append(include, ' Add platform #' + id + ' to my selection for a new campaign');
    document.getElementById('form-error').before(label,listing);
  }
  const submit = form.querySelector('button');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    document.getElementById('form-error').textContent = '';
    try {
      const user = await auth.authenticate(form.dataset.auth, Object.fromEntries(new FormData(form)));
      const resume = sessionStorage.getItem('adnexus.resume');
      sessionStorage.removeItem('adnexus.resume');
      if (fromCatalog && !include.disabled && include.checked) {
        rememberCampaign(user, 'new');
        const ids = selected(user);
        if (ids.size < limit) saveSelection(user, ids.add(id));
        location.replace('account.html#campaigns');
      } else {
        if (resume?.startsWith('#')) return location.replace('account.html' + resume);
        location.replace(user.is_admin ? 'admin.html' : 'account.html');
      }
    } catch (error) {
      include.checked = false;
      showError(error);
      submit.disabled = false;
    }
  });
  submit.disabled = false;
}

function navigation(user) {
  const menu = document.getElementById('nav-links');
  const burger = document.getElementById('burger');
  const toggle = open => {
    menu.classList.toggle('active', open);
    burger.setAttribute('aria-expanded', String(open));
  };
  burger.addEventListener('click', () => toggle(!menu.classList.contains('active')));
  document.addEventListener('click', e => {
    if (!burger.contains(e.target) && !menu.contains(e.target)) toggle(false);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') toggle(false);
  });
  for (const item of document.querySelectorAll('[data-visibility]')) {
    const visible = { guest: !user, member: !!user, admin: !!user?.is_admin };
    item.hidden = !visible[item.dataset.visibility];
  }
  document.getElementById('logout').addEventListener('click', async () => {
    try {
      await auth.logout();
      saveSelection(user, new Set());
      rememberCampaign(user, null);
      location.replace('index.html');
    } catch (error) {
      showError(error);
    }
  });
}

async function start() {
  const [user] = await Promise.all([auth.init(), loadPartial('header'), loadPartial('footer')]);
  navigation(user);
  if (document.getElementById('catalog')) {
    const { mountCatalog } = await import('./catalog.js');
    await mountCatalog(user);
  }
  const account = document.getElementById('account');
  if (account) {
    if (!user) {
      if (location.hash) sessionStorage.setItem('adnexus.resume', location.hash);
      return location.replace('login.html');
    }
    const { mountDashboard } = await import('./dashboard.js');
    mountDashboard(user);
    account.hidden = false;
  }
}

const notice = document.createElement('p');
notice.id = 'site-error';
notice.setAttribute('role', 'alert');
document.getElementById('header').after(notice);
start().catch(showError);
