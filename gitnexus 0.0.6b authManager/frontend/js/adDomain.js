import auth from './authManager.js';
import { button, element } from './listing.js';

const utc = value => new Date(value).toUTCString();
const reasons = {
  missing: 'Matching TXT record not found.',
  unavailable: 'DNS lookup unavailable.',
  checking: 'A DNS lookup was started.'
};

export function describeDomain(proof) {
  if (!proof?.verified) return 'No matching DNS proof. Check authority separately.';
  const source = proof.source === 'platform_dns' ? 'Platform DNS' : 'Advertiser DNS';
  return source + ' · ' + proof.host + ' · verified ' + utc(proof.verified_at) +
    ' · expires ' + utc(proof.valid_until) + '. Confirms domain control only.';
}

export function domainPanel(id, version) {
  const panel = element('details');
  const body = element('div');
  const status = element('p');
  status.setAttribute('role', 'status');
  panel.append(element('summary', 'Verify advertising domain'), element('p',
    'Optional. Independent review is available without DNS. A moderator checks the page, offer and authority in either case.', 'notes'),
  status, body);
  const path = '/api/campaigns/objects/' + id + '/domain';
  let generation = 0;
  async function load(action, challenge_id) {
    const current = ++generation;
    body.replaceChildren();
    status.textContent = 'Checking…';
    let failure = '';
    try {
      let response;
      if (action) {
        try {
          response = await auth.fetch(path + (action === 'check' ? '/check' : ''), {
            method:'POST', body:JSON.stringify({ version, challenge_id })
          });
        } catch (error) {
          failure = error.message;
        }
      }
      if (!response) response = await auth.fetch(path + '?version=' + version);
      if (current !== generation || !panel.isConnected) return;
      status.textContent = failure;
      const state = response.data;
      if (state.verified) body.append(element('p', describeDomain(state), 'owner-verified'));
      else body.append(element('p', state.host + ' · No current proof of control.'));
      const pending = state.pending;
      if (pending) {
        body.append(element('p', 'Publish this TXT record'), element('code', pending.record, 'proof-code'),
          element('p', 'TXT value'), element('code', pending.code, 'proof-code'),
          element('p', 'Code expires ' + utc(pending.challenge_until)));
        if (pending.result) body.append(element('p', reasons[pending.result] + ' Retry from ' + utc(pending.retry_at)));
        body.append(button('Check TXT', () => load('check', pending.challenge_id), 'primary'));
      } else if (state.can_start) {
        body.append(button(state.verified ? 'Renew DNS proof' : 'Get TXT code', () => load('issue')));
      } else if (!state.verified) {
        body.append(element('p', 'Use independent review for this address.'));
      }
    } catch (error) {
      if (current === generation) status.textContent = error.message;
    }
  }
  panel.ontoggle = () => {
    if (panel.open) return load();
    generation++;
    body.replaceChildren();
    status.textContent = '';
  };
  return panel;
}
