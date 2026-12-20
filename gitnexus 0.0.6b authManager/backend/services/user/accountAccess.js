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

async function issue(id, type, expectedEmail) {
  // Lock the account first for all issuance, redemption and password changes.
  return database.withTransaction(async () => {
    const user = await lock(id);
    if (!user || (expectedEmail && user.email !== expectedEmail)) return { status: 'unavailable' };
    if (type === 'email' && user.email_verified) return { status: 'verified' };
    const recent = await database.get(`SELECT count(*)::int AS n FROM user_verification_tokens
      WHERE user_id=$1 AND type=$2 AND created_at > ${now} - interval '1 hour'`, [id, type]);
    if (recent.n >= 5) return { status: 'limited' };
    const token = id + '.' + randomBytes(32).toString('hex');
    await database.run(`UPDATE user_verification_tokens SET used_at=${now}
      WHERE user_id=$1 AND type=$2 AND used_at IS NULL`, [id, type]);
    await database.run(`INSERT INTO user_verification_tokens (user_id,type,token,created_at,expires_at)
      VALUES ($1,$2,$3,${now},${now} + $4::interval)`,
    [id, type, digest(token, user, type), type === 'email' ? '24 hours' : '30 minutes']);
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

async function forgot(email) {
  const user = await database.get("SELECT id FROM users WHERE email=$1 AND status='active'", [email]);
  if (user) await deliver(user.id, 'password_reset', email);
}

async function replacePassword(id, password) {
  await User.updatePassword(id, password);
  await database.run(`UPDATE user_verification_tokens SET used_at=${now}
    WHERE user_id=$1 AND type='password_reset' AND used_at IS NULL`, [id]);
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

module.exports = { requireVerified, deliver, forgot, redeem, change };
