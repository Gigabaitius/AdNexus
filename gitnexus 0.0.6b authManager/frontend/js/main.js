import auth from './authManager.js';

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
  const submit = form.querySelector('button');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    document.getElementById('form-error').textContent = '';
    try {
      const user = await auth.authenticate(form.dataset.auth, Object.fromEntries(new FormData(form)));
      location.replace(user.is_admin ? 'admin.html' : 'account.html');
    } catch (error) {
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
      location.replace('index.html');
    } catch (error) {
      showError(error);
    }
  });
}

async function start() {
  const [user] = await Promise.all([auth.init(), loadPartial('header'), loadPartial('footer')]);
  navigation(user);
  const account = document.getElementById('account');
  if (account) {
    if (!user) return location.replace('login.html');
    document.getElementById('username').textContent = user.username;
    document.getElementById('email').textContent = user.email;
    document.getElementById('role').textContent = user.is_admin ? 'Administrator' : user.is_moderator ? 'Moderator' : 'Member';
    account.hidden = false;
  }
}

const notice = document.createElement('p');
notice.id = 'site-error';
notice.setAttribute('role', 'alert');
document.getElementById('header').after(notice);
start().catch(showError);
