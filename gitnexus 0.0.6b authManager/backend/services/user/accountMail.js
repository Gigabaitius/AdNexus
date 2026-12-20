const nodemailer = require('nodemailer');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');

async function send(to, type, token) {
  const env = process.env;
  const production = env.NODE_ENV === 'production';
  const base = new URL(env.APP_URL);
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password ||
      (production && base.protocol !== 'https:')) throw new Error('Invalid APP_URL');
  const reset = type === 'password_reset';
  const action = reset ? 'Reset your password' : 'Verify your email';
  const link = base.origin + '/pages/access.html#' + (reset ? 'reset' : 'verify') + '=' + token;
  const message = {
    from: env.MAIL_FROM || 'AdNexus <no-reply@localhost>',
    to: { address: to },
    subject: 'AdNexus · ' + action,
    text: [action, '', link, '', 'This link expires in ' + (reset ? '30 minutes.' : '24 hours.'),
      'If you did not request this, ignore this email.'].join('\n')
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

module.exports = { send };
