const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

const password = 'Temporary7!';
const unique = prefix => prefix + randomUUID().replaceAll('-', '').slice(0, 10);
const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

function marketplace(origin) {
  async function api(path, token, body, method) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const response = await fetch(origin + '/api/' + path, {
      method: method || (body ? 'POST' : 'GET'), headers, body: JSON.stringify(body)
    });
    return { status: response.status, ...await response.json() };
  }

  async function member(prefix) {
    const username = unique(prefix);
    const result = await api('users/register', null, { username, email: username + '@example.com', password });
    assert.equal(result.status, 201, result.message);
    const link = require('./mailbox').link(username + '@example.com');
    assert.ok(link, 'Expected a verification email');
    const verified = await api('users/verify-email', null, { token: link.split('=')[1] });
    assert.equal(verified.status, 200);
    return { username, token: result.accessToken, id: result.user.id };
  }

  async function publish(owner, overrides = {}) {
    const admin = await api('users/login', null, { usernameOrEmail: 'DemoAdmin', password });
    const name = unique('News');
    const result = await api('platforms', owner.token, {
      name, type: 'website', url: 'https://example.com/' + name,
      pricing_model: 'cpm', pricing: { cpm: 10 }, currency: 'EUR', audience_size: 2000,
      ad_formats: { supports_native: true, supports_banner: true }, ...overrides
    });
    assert.equal(result.status, 201, result.error);
    const id = result.data.id;
    assert.equal((await api('platforms/' + id + '/submit-moderation', owner.token, {})).status, 200);
    const approved = await api('platforms/moderation/' + id, admin.accessToken, { decision: 'approved' });
    assert.equal(approved.status, 200, approved.message);
    return result.data;
  }

  return { api, member, publish };
}

module.exports = { marketplace, day, unique, password };
