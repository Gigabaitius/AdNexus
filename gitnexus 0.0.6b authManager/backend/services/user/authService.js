/**
 * *project*\backend\services\user\authService.js
 * Authentication Service - handles user authentication and registration
 */

const { database } = require('../../config/database');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { AuthenticationError } = require('../../utils/errors');
const UserModel = require('../../models/user/userModel');
const UserProfileModel = require('../../models/user/userProfileModel');
const UserFinanceModel = require('../../models/user/userFinanceModel');
const UserLoyaltyModel = require('../../models/user/userLoyaltyModel');
const RefreshTokenModel = require('../../models/user/userRefreshTokenModel');
const { SYSTEM } = require('../../constants');

class AuthService {

  static async register({ username, email, password, is_admin, is_moderator }, info, signIn = true) {
    return database.withTransaction(async () => {
      const user = await UserModel.create({ username, email, password, is_admin, is_moderator });
      // The baseline trigger creates these records. Support databases without that trigger too.
      if (!await UserProfileModel.findByUserId(user.id)) await UserProfileModel.create({ user_id: user.id });
      if (!await UserFinanceModel.findByUserId(user.id)) await UserFinanceModel.create(user.id);
      if (!await UserLoyaltyModel.findByUserId(user.id)) {
        await UserLoyaltyModel.create({ user_id: user.id, referral_code: this.generateReferralCode(username) });
      }
      return signIn ? this.startSession(user, info) : { user };
    });
  }

  static async login(usernameOrEmail, password, info) {
    const user = usernameOrEmail.includes('@')
      ? await UserModel.findByEmail(usernameOrEmail)
      : await UserModel.findByUsername(usernameOrEmail);
    if (!user || user.status !== 'active' || !await UserModel.verifyPassword(user, password)) {
      throw new AuthenticationError('Invalid credentials');
    }
    return database.withTransaction(async () => {
      // A simultaneous reset must invalidate a login checked against the old password.
      const current = await database.get(
        "SELECT password_hash, email, username FROM users WHERE id=$1 AND status='active' FOR UPDATE", [user.id]);
      if (current?.password_hash !== user.password_hash || current.email !== user.email || current.username !== user.username) {
        throw new AuthenticationError('Invalid credentials');
      }
      const updated = await UserModel.updateLastLogin(user.id);
      return this.startSession(updated, info);
    });
  }

  static async startSession(user, info) {
    const refreshToken = this.generateRefreshToken(user);
    const session = await RefreshTokenModel.createRefreshToken(user.id, refreshToken, info);
    return {
      user: UserModel.sanitizeUser(user),
      accessToken: this.generateAccessToken(user, session.token_unique_id),
      refreshToken
    };
  }

  static async refreshAccessToken(refreshToken) {
    let decoded;
    try {
      decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET, { algorithms: ['HS256'] });
    } catch {
      throw new AuthenticationError('Invalid or expired session');
    }
    return database.withTransaction(async () => {
      const user = await UserModel.findById(decoded.id);
      if (!user || user.status !== 'active') throw new AuthenticationError('Account unavailable');
      const next = this.generateRefreshToken(user);
      const session = await RefreshTokenModel.rotateToken(user.id, refreshToken, next);
      if (!session) throw new AuthenticationError('Session expired');
      return {
        accessToken: this.generateAccessToken(user, session.token_unique_id),
        refreshToken: next
      };
    });
  }

  static async logout(refreshToken) {
    if (refreshToken) await RefreshTokenModel.revoke(refreshToken);
  }

  static async logoutFromAllDevices(userId) {
    await RefreshTokenModel.revokeAllUserTokens(userId);
  }

  /** Generate access token
   * @param {Object} user - User data
   * @returns {string} JWT access token
   */
  static generateAccessToken(user, sid) {
    return jwt.sign(
      {
        sid,
        id: parseInt(user.id),
        username: user.username,
        email: user.email,
        is_admin: Boolean(user.is_admin),
        is_moderator: Boolean(user.is_moderator)
      },
      process.env.SECRET_KEY,
      { expiresIn: SYSTEM.JWT_ACCESS_EXPIRY, jwtid: crypto.randomUUID() }
    );
  }

  /** Generate refresh token
   * @param {Object} user - User data
   * @returns {string} JWT refresh token
   */
  static generateRefreshToken(user) {
    return jwt.sign(
      { id: parseInt(user.id) },
      process.env.JWT_REFRESH_SECRET,
      { expiresIn: SYSTEM.JWT_REFRESH_EXPIRY, jwtid: crypto.randomUUID() }
    );
  }

  /** Generate referral code
   * @param {string} username - Username
   * @returns {string} Referral code
   */
  static generateReferralCode(username) {
    const randomPart = crypto.randomBytes(3).toString('hex');
    const userPart = username.substring(0, 3).toUpperCase();
    return `${userPart}${randomPart}`;
  }

  /** Sanitize user object
   * @param {Object} user - Raw user object
   * @returns {Object} Sanitized user object
   */
  static sanitizeUser(user) {
    const { password_hash, two_factor_secret, ...sanitized } = user;
    return sanitized;
  }

  static async enable2FA(userId) {
    const secret = speakeasy.generateSecret();
    await UserModel.update2FA(userId, true, secret.base32);
    return {
      secret: secret.base32,
      qrCode: secret.otpauth_url
    };
  }
}

module.exports = AuthService;
// TODO: login(usernameOrEmail, password) Реализовать сбор данных для создания info
// TODO: Переход на cookies