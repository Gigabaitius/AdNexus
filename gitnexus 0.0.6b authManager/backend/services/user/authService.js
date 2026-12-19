/**
 * *project*\backend\services\user\authService.js
 * Authentication Service - handles user authentication and registration
 */

const { database } = require('../../config/database');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { ValidationError, AuthenticationError, BusinessError } = require('../../utils/errors');
const UserModel = require('../../models/user/userModel');
const UserProfileModel = require('../../models/user/userProfileModel');
const UserFinanceModel = require('../../models/user/userFinanceModel');
const UserLoyaltyModel = require('../../models/user/userLoyaltyModel');
const UserVerificationModel = require('../../models/user/userVerificationModel');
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
      await UserVerificationModel.createToken(user.id, 'email');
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

  /** Create verification token
   * @param {number} userId - User ID
   * @param {string} type - Token type
   * @returns {Promise<string>} Verification token
   */
  static async createVerificationToken(userId, type) {
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

    await UserVerificationModel.create({
      user_id: userId,
      token,
      type,
      expires_at: expiresAt.toISOString()
    });

    return token;
  }

  /** Verify email
   * @param {string} token - Verification token
   * @returns {Promise<boolean>} Success status
   */
  static async verifyEmail(token) {
    const tokenData = await UserVerificationModel.verifyAndUseToken(token, 'email');
    const user = await UserModel.verifyEmail(tokenData.user_id);

    return this.sanitizeUser(user);
  }

  /** Request password reset
   * @param {string} email - User email
   * @returns {Promise<string>} Reset token
   */
  static async requestPasswordReset(email) {
    const user = await UserModel.findByEmail(email);

    if (!user) {
      // Не раскрываем, существует ли email
      return { message: 'If email exists, reset link will be sent' };
    }

    // Проверяем rate limit
    const canRequest = await UserVerificationModel.canRequestToken(user.id, 'password_reset');
    if (!canRequest.canRequest) {
      throw new BusinessError(canRequest.reason, { retryAfter: canRequest.retryAfter });
    }

    const token = await UserVerificationModel.createToken(user.id, 'password_reset');

    // Здесь должна быть отправка email

    return { message: 'Password reset link sent' };
  }

  /** Reset password
   * @param {string} token - Reset token
   * @param {string} newPassword - New password
   * @returns {Promise<boolean>} Success status
   */
  static async resetPassword(token, newPassword) {
    // Find token
    const tokenData = await UserVerificationModel.findByToken(token, 'password_reset');
    if (!tokenData) {
      throw new Error('Invalid reset token');
    }

    // Check if already used
    if (tokenData.used_at) {
      throw new Error('Token already used');
    }

    // Check if expired
    if (new Date(tokenData.expires_at) < new Date()) {
      throw new Error('Token expired');
    }

    // Hash new password
    const passwordHash = await bcrypt.hash(newPassword, 10);

    // Update user password
    await UserModel.update(tokenData.user_id, { password_hash: passwordHash });

    // Mark token as used
    await UserVerificationModel.markAsUsed(token);

    // Delete all password reset tokens for this user
    await UserVerificationModel.deleteForUser(tokenData.user_id, 'password_reset');

    return true;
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