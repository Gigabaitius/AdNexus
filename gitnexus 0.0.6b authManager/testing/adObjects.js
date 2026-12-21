const assert = require('node:assert/strict');
const { password } = require('./marketplace');

const details = {
  previous_version: 0, name: 'City guide', offer: 'Walking tours and city routes',
  kind: 'service', destination: 'https://example.com/guide', represented_by: 'self', principal: 'City Tours'
};
const approval = { decision: 'approved', reachable: true, matches: true, authorized: true, version: 1 };

async function approveObject(api, token, id, destination = details.destination) {
  const path = 'campaigns/objects/' + id;
  const submitted = await api(path, token, { ...details, destination });
  assert.equal(submitted.status, 201, submitted.message);
  const admin = await api('users/login', null, { usernameOrEmail: 'DemoAdmin', password });
  const result = await api(path + '/review', admin.accessToken, approval);
  assert.equal(result.status, 200, result.message);
}

module.exports = { approveObject, details, approval };
