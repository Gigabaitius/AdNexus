const nodemailer = require('nodemailer');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID, createHash } = require('node:crypto');

function origin() {
  const env = process.env;
  const production = env.NODE_ENV === 'production';
  const base = new URL(env.APP_URL);
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password ||
      (production && base.protocol !== 'https:')) throw new Error('Invalid APP_URL');
  return base.origin;
}

async function send(to, type, token) {
  const reset = type === 'password_reset';
  const action = reset ? 'Reset your password' : 'Verify your email';
  const link = origin() + '/pages/access.html#' + (reset ? 'reset' : 'verify') + '=' + token;
  return deliver(to, action, [action, '', link, '', 'This link expires in ' + (reset ? '30 minutes.' : '24 hours.'),
    'If you did not request this, ignore this email.'].join('\n'));
}

async function deadline(to, subject, due, section, key, timing) {
  // A retry after an ambiguous SMTP disconnect should carry the same Message-ID.
  const base = origin();
  const id = createHash('sha256').update(JSON.stringify([base, to, key])).digest('hex');
  const messageId = '<' + id + '@' + new URL(base).hostname + '>';
  return deliver(to, subject, [subject, timing || 'Due by the end of ' + due + ' UTC.',
    base + '/pages/account.html#' + section].join('\n'), messageId);
}

async function deliver(to, subject, text, messageId) {
  const env = process.env;
  const production = env.NODE_ENV === 'production';
  const message = {
    from: env.MAIL_FROM || 'AdNexus <no-reply@localhost>',
    to: { address: to }, subject: 'AdNexus · ' + subject, text, messageId
  };
  if (env.NODE_ENV === 'development' && env.MAIL_MODE === 'file') {
    const folder = path.resolve(__dirname, '../../local-mail');
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    const file = path.join(folder, Date.now() + '-' + randomUUID() + '.txt');
    await fs.writeFile(file, 'To: ' + to + '\n' + message.text, { mode: 0o600, flag: 'wx' });
    return;
  }
  if (!env.SMTP_HOST || !env.MAIL_FROM || env.MAIL_MODE !== 'smtp') throw new Error('SMTP not configured');
  const port = Number(env.SMTP_PORT || 587);
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST, port, secure: port === 465, requireTLS: production && port !== 465,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } : undefined,
    connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 10000,
    disableFileAccess: true, disableUrlAccess: true
  });
  await transport.sendMail(message);
}

function changeCode(to, code) {
  return deliver(to, 'Confirm your new email address', [
    'Enter this code in your AdNexus profile within 30 minutes.', '', code, '',
    'If you did not request this change, ignore this email. Do not share the code.'
  ].join('\n'));
}

module.exports = { send, deadline, changeCode };
