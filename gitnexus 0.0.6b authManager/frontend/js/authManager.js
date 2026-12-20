const sessionKey = 'adnexus.session';

// The browser owns the HttpOnly refresh cookie. Store no tokens or profile in localStorage.
async function request(path, options = {}, token) {
  const headers = new Headers(options.headers);
  if (options.body && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', 'Bearer ' + token);
  headers.set('X-Session-Mode', 'cookie');
  const { responseType, ...init } = options;
  const response = await fetch(path, { ...init, headers, credentials: 'same-origin' });
  if (response.ok && responseType === 'blob') return response.blob();
  const data = await response.json();
  if (!response.ok || data.success === false) {
    const message = data.error?.message || data.error || data.message || 'Request failed';
    throw Object.assign(new Error(message), { status: response.status });
  }
  return data;
}

// Rotate cookies sequentially, including across tabs when Web Locks are available.
function withSessionLock(operation) {
  return navigator.locks ? navigator.locks.request(sessionKey, operation) : operation();
}

class AuthManager {
  #access = null;
  #refreshing = null;
  #initializing = null;
  user = null;

  init() {
    this.#initializing ??= this.#restore().finally(() => { this.#initializing = null; });
    return this.#initializing;
  }

  async #restore() {
    if (this.user || !localStorage.getItem(sessionKey)) return this.user;
    try {
      await this.#refresh();
      const { success, ...user } = await this.fetch('/api/users/me');
      this.user = user;
      return user;
    } catch (error) {
      if (error.status !== 401) throw error;
      return null;
    }
  }

  async authenticate(action, fields) {
    return withSessionLock(async () => {
      const session = await request('/api/users/' + action, {
        method: 'POST', body: JSON.stringify(fields)
      });
      this.#access = session.accessToken;
      this.user = session.user;
      if (session.verification) sessionStorage.setItem('adnexus.verification', session.verification);
      localStorage.setItem(sessionKey, String(Date.now()));
      return this.user;
    });
  }

  #refresh() {
    this.#refreshing ??= withSessionLock(async () => {
      const session = await request('/api/users/refresh', { method: 'POST' });
      this.#access = session.accessToken;
    }).catch(error => {
      if (error.status === 401) {
        if (location.pathname.endsWith('/account.html') && location.hash) {
          sessionStorage.setItem('adnexus.resume', location.hash);
        }
        this.#clear();
      }
      throw error;
    }).finally(() => { this.#refreshing = null; });
    return this.#refreshing;
  }

  async fetch(path, options = {}) {
    const token = this.#access;
    try {
      return await request(path, options, token);
    } catch (error) {
      if (error.status !== 401) throw error;
      if (token === this.#access) await this.#refresh();
      return request(path, options, this.#access);
    }
  }

  #clear() {
    this.#access = null;
    this.user = null;
    localStorage.removeItem(sessionKey);
  }

  endSession() {
    this.#clear();
  }

  async logout() {
    return withSessionLock(async () => {
      await request('/api/users/logout', { method: 'POST' });
      this.#clear();
    });
  }
}

// Remove legacy credentials once users open the updated frontend.
for (const key of ['token', 'refreshToken', 'user']) localStorage.removeItem(key);
window.addEventListener('storage', event => {
  if (event.key === sessionKey) location.reload();
});
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload();
});

export default new AuthManager();
