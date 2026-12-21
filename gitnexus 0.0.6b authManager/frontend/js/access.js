// A second email opened in this tab changes only the fragment. Rebuild the form.
window.addEventListener('hashchange', () => location.reload());
// Do not consume a link on GET. Mail readers can open links before the recipient.
const form = document.getElementById('access-form');
const button = form.querySelector('button');
const error = document.getElementById('form-error');
const result = document.getElementById('result');
const next = document.getElementById('next');
const params = new URLSearchParams(location.hash.slice(1));
const verify = params.has('verify');
const reset = params.has('reset');
const action = verify ? 'verify-email' : reset ? 'reset-password' : 'forgot-password';

if (verify || reset) {
  history.replaceState(null, '', location.pathname);
  form.elements.email.disabled = true;
  document.getElementById('address').hidden = true;
  document.querySelector('h1').textContent = verify ? 'Verify your email' : 'Set a new password';
  document.getElementById('instructions').textContent = verify
    ? 'Confirm this email address for your AdNexus account.'
    : 'Changing your password will sign you out on all devices.';
  button.textContent = verify ? 'Confirm email' : 'Reset password';
  if (reset) {
    for (const field of form.querySelectorAll('input[type=password]')) {
      field.disabled = false;
      field.parentElement.hidden = false;
    }
    form.querySelector('small').hidden = false;
  }
}
button.disabled = false;
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (button.disabled) return;
  error.textContent = '';
  button.disabled = true;
  const body = Object.fromEntries(new FormData(form));
  if (verify || reset) body.token = params.get(verify ? 'verify' : 'reset');
  try {
    const response = await fetch('/api/users/' + action, {
      method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const data = await response.json();
    if (!response.ok) {
      error.textContent = data.error || 'Unable to continue. Try again.';
      document.getElementById('retry').hidden = !reset;
      if (verify) {
        next.href = 'account.html#profile';
        next.textContent = 'Request a new link in Profile';
      }
      return;
    }
    form.reset();
    form.hidden = true;
    if (verify) {
      result.textContent = 'Email verified. You can now submit platforms and send placement requests.';
      next.href = 'account.html';
      next.textContent = 'Go to my account';
      localStorage.setItem('adnexus.verified', String(Date.now()));
    } else {
      result.textContent = reset ? 'Password reset. Log in with your new password.' : data.message;
    }
  } catch {
    error.textContent = 'Cannot reach the service. Please try again.';
  } finally { button.disabled = false; }
});
