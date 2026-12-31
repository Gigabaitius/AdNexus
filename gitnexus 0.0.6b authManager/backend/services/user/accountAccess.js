const { createHash, randomBytes } = require('node:crypto');
const { database } = require('../../config/database');
const User = require('../../models/user/userModel');
const Sessions = require('../../models/user/userRefreshTokenModel');
const { BusinessError } = require('../../utils/errors');
const logger = require('../../utils/logger');
const mail = require('./accountMail');

const digest = (token, user, type) => createHash('sha256')
  .update(JSON.stringify([token, user.id, user.email, type])).digest('hex');
const lock = id => database.get("SELECT id, email, email_verified, password_hash FROM users WHERE id=$1 AND status='active' FOR UPDATE", [id]);
const now = "(clock_timestamp() AT TIME ZONE 'UTC')";

async function issue(id, type, expectedEmail, change) {
  // Lock the account first for all issuance, redemption and password changes.
  return database.withTransaction(async () => {
    const user = await lock(id);
    if (!user || (expectedEmail && user.email !== expectedEmail)) return { status: 'unavailable' };
    if (type === 'email' && user.email_verified) return { status: 'verified' };
    if (change) {
      if (!await User.verifyPassword(user, change.currentPassword)) return { status: 'incorrect' };
      const existing = await database.get('SELECT id FROM users WHERE account_email_key(email)=account_email_key($1)', [change.email]);
      if (existing) return { status: existing.id === id ? 'unchanged' : 'taken' };
    }
    const recent = await database.get(`SELECT count(*)::int AS n FROM user_verification_tokens
      WHERE user_id=$1 AND type=$2 AND created_at > ${now} - interval '1 hour'`, [id, type]);
    if (recent.n >= 5) return { status: 'limited' };
    const token = change ? randomBytes(8).toString('hex').toUpperCase() : id + '.' + randomBytes(32).toString('hex');
    await database.run(`UPDATE user_verification_tokens SET used_at=${now}
      WHERE user_id=$1 AND type=$2 AND used_at IS NULL`, [id, type]);
    await database.run(`INSERT INTO user_verification_tokens (user_id,type,token,created_at,expires_at)
      VALUES ($1,$2,$3,${now},${now} + $4::interval)`,
    [id, type, digest(token, user, change ? [type, change.email] : type), type === 'email' ? '24 hours' : '30 minutes']);
    return { token, email: user.email };
  });
}

// Never keep a database lock while contacting the mail server.
async function deliver(id, type, expectedEmail) {
  try {
    const link = await issue(id, type, expectedEmail);
    if (link.status) return link.status;
    await mail.send(link.email, type, link.token);
    return 'sent';
  } catch {
    logger.warn('Account email unavailable', { userId: id, type });
    return 'unavailable';
  }
}

async function requestEmailChange(id, change) {
  const { email } = await database.get('SELECT account_email_key($1) AS email', [change.email]);
  const issued = await issue(id, 'email_change', null, { ...change, email });
  if (issued.status) return issued.status;
  try {
    await mail.changeCode(change.email, issued.token);
    return 'sent';
  } catch {
    logger.warn('Email change delivery unavailable', { userId: id });
    return 'unavailable';
  }
}

async function confirmEmailChange(id, { email, code }) {
  // The pending address is bound to the code, never stored as a login or recovery address.
  return database.withTransaction(async () => {
    const user = await lock(id);
    if (!user) return false;
    const { key } = await database.get('SELECT account_email_key($1) AS key', [email]);
    // Older pending codes were bound to the exact spelling of the new address.
    const valid = await database.get(`UPDATE user_verification_tokens SET used_at=${now}
      WHERE user_id=$1 AND type='email_change' AND token IN ($2,$3) AND used_at IS NULL
        AND expires_at > ${now} RETURNING id`,
    [id, digest(code, user, ['email_change', key]), digest(code, user, ['email_change', email])]);
    if (!valid) return false;
    await database.run('UPDATE users SET email=$2, email_verified=true WHERE id=$1', [id, email]);
    await database.run(`UPDATE user_verification_tokens SET used_at=${now}
      WHERE user_id=$1 AND type IN ('email','password_reset','email_change') AND used_at IS NULL`, [id]);
    await Sessions.revokeAllUserTokens(id);
    return true;
  });
}

async function forgot(email) {
  const user = await database.get("SELECT id, email FROM users WHERE account_email_key(email)=account_email_key($1) AND status='active'", [email]);
  if (user) await deliver(user.id, 'password_reset', user.email);
}

async function replacePassword(id, password) {
  await User.updatePassword(id, password);
  await database.run(`UPDATE user_verification_tokens SET used_at=${now}
    WHERE user_id=$1 AND type IN ('password_reset','email_change') AND used_at IS NULL`, [id]);
  await Sessions.revokeAllUserTokens(id);
}

async function redeem(token, type, password) {
  const id = Number(token.split('.')[0]);
  if (id > 2147483647) return false;
  return database.withTransaction(async () => {
    const user = await lock(id);
    if (!user) return false;
    const valid = await database.get(`UPDATE user_verification_tokens SET used_at=${now}
      WHERE user_id=$1 AND token=$2 AND type=$3 AND used_at IS NULL AND expires_at > ${now}
      RETURNING id`, [id, digest(token, user, type), type]);
    if (!valid) return false;
    if (type === 'email') await User.verifyEmail(id);
    else await replacePassword(id, password);
    return true;
  });
}

async function change(id, current, password) {
  return database.withTransaction(async () => {
    const user = await lock(id);
    if (!user || !await User.verifyPassword(user, current)) return false;
    await replacePassword(id, password);
    return true;
  });
}

async function requireVerified(id) {
  const account = await database.get("SELECT email_verified FROM users WHERE id=$1 AND status='active' FOR SHARE", [id]);
  if (!account?.email_verified) throw new BusinessError('Verify your email in Profile before continuing.');
}

module.exports = { requestEmailChange, confirmEmailChange, requireVerified, deliver, forgot, redeem, change };
