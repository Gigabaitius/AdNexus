/**
 * *project*\backend\services\user\authService.js
 * Authentication Service - handles user authentication and registration
 */

const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const logger = require('../../utils/logger');
const { ValidationError, AuthenticationError, BusinessError } = require('../../utils/errors');
const UserModel = require('../../models/user/userModel');
const UserProfileModel = require('../../models/user/userProfileModel');
const UserFinanceModel = require('../../models/user/userFinanceModel');
const UserLoyaltyModel = require('../../models/user/userLoyaltyModel');
const UserVerificationModel = require('../../models/user/userVerificationModel');
const RefreshTokenModel = require('../../models/user/userRefreshTokenModel');
const { SYSTEM } = require('../../constants');

class AuthService {

  /** Register new user
   * @param {Object} userData - Registration data
   * @returns {Promise<Object>} Created user data
   */
  static async register(userData) {
    const { username, email, password, is_admin = false, is_moderator = false } = userData;

    try {
      // Проверяем существование пользователя ДО начала транзакции
      const existingByEmail = await UserModel.findByEmail(email);
      if (existingByEmail) {
        throw new ValidationError('Email already registered');
      }

      const existingByUsername = await UserModel.findByUsername(username);
      if (existingByUsername) {
        throw new ValidationError('Username already taken');
      }

      // Создаем пользователя
      const user = await UserModel.create({
        username,
        email,
        password,
        is_admin,
        is_moderator
      });

      try {
        // Создаем связанные записи
        await Promise.all([
          UserProfileModel.create({ user_id: user.id }),
          UserFinanceModel.create(user.id),
          UserLoyaltyModel.create({
            user_id: user.id,
            referral_code: this.generateReferralCode(username)
          })
        ]);
      } catch (error) {
        // Если не удалось создать связанные записи, удаляем пользователя
        logger.error('Failed to create related records, rolling back user creation', {
          userId: user.id,
          error: error.message
        });

        // Удаляем пользователя
        try {
          await UserModel.delete(user.id);
        } catch (deleteError) {
          logger.error('Failed to rollback user creation', {
            userId: user.id,
            error: deleteError.message
          });
        }

        throw new Error('Failed to create user profile. Please try again.');
      }
      // Создаем токен подтверждения email
      let verificationToken;
      try {
        verificationToken = await UserVerificationModel.createToken(
          user.id,
          'email'
        );
      } catch (error) {
        logger.warn('Failed to create verification token', {
          userId: user.id,
          error: error.message
        });
      }

      // Генерируем JWT токен
      const tokens = this.generateTokens(user);

      return {
        success: true,
        user: UserModel.sanitizeUser(user),
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        verificationToken: verificationToken?.token
      };
    } catch (error) {
      logger.error('Registration error:', error);
      throw error;
    }
  }

  /** Login user
   * @param {string} email - Email
   * @param {string} password - Password
   * @returns {Promise<Object>} Login result with tokens
   */
  static async login(usernameOrEmail, password, clientInfo = {}) {
    try {
      const isEmail = usernameOrEmail.includes('@'); //проверка, введён email или username
      let user;
      if (isEmail) {
        user = await UserModel.findByEmail(usernameOrEmail);
      }
      else {
        user = await UserModel.findByUsername(usernameOrEmail);
      }
      if (!user) {
        logger.warn('Login attempt with unknown credentials', { usernameOrEmail });
        throw new AuthenticationError('Invalid credentials');
      }
      if (user.status === 'banned') {
        logger.warn('Login attempt by banned user', { userId: user.id });
        throw new BusinessError('Account is banned', {
          reason: user.ban_reason,
          until: user.banned_until
        });
      }
      const isValidPassword = await UserModel.verifyPassword(user, password);
      if (!isValidPassword) {
        logger.warn('Login attempt with wrong password', { userId: user.id });
        throw new AuthenticationError('Invalid credentials');
      }

      //TODO: сбор информации о клиенте

      // Токены, access token возвращается во фронтенд, вместе с ним идет uniqueRefreshTokenId для последующего опознания, refresh token хэшированный в БД
      const tokens = this.generateTokens(user); //return { accessToken, refreshToken };
      const refreshTokenData = await RefreshTokenModel.createRefreshToken(user.id, tokens.refreshToken, clientInfo);
      
      // Обновляем последний вход
      await UserModel.updateLastLogin(user.id);
      logger.info('User logged in', {
        userId: user.id,
        username: user.username,
        token: refreshTokenData.refreshToken
      });

      return {
        user: this.sanitizeUser(user),
        accessToken: tokens.accessToken, 
        refreshToken: refreshTokenData.refreshToken
      };
    } catch (error) {
      if (error instanceof AuthenticationError || error instanceof BusinessError) {
        throw error;
      }
      logger.error('Login error', { usernameOrEmail, error: error.message });
      throw new Error('Login failed');
    }
  }

  /** Refresh access token
   * @param {string} refreshToken - Current refresh token
   * @returns depending on  SYSTEM.ENABLE_TOKEN_ROTATION state
   * @returns {Promise<Object>} Access + refresh tokens || Access token
   */
  static async refreshAccessToken(refreshToken, clientInfo = {}) { //TODO: сбор информации о клиенте
    try {
      
      let decoded;
      try {
        decoded = jwt.verify(refreshToken, SYSTEM.JWT_REFRESH_SECRET);
      } catch (jwtError) {
        // 💡 Специфичные ошибки JWT
        if (jwtError.name === 'TokenExpiredError') {
          throw new AuthenticationError('Refresh token expired');
        }
        if (jwtError.name === 'JsonWebTokenError') {
          throw new AuthenticationError('Invalid refresh token');
        }
        throw jwtError;
      }

      const tokenRecord = await RefreshTokenModel.findByToken(refreshToken);
      if (!tokenRecord) {
        logger.warn('Valid JWT but not in database', { userId: decoded.id });
        throw new AuthenticationError('Token not found');
      }

      const user = await UserModel.findById(decoded.id);
      if (!user) {
        throw new Error('User not found');
      }
      if (user.status !== 'active') {
        throw new Error('Account not active');
      }

      if (SYSTEM.ENABLE_TOKEN_ROTATION) { //TODO: запилить отправку ID при ротации
        
        const newTokens = this.generateTokens(user); // Генерируем НОВУЮ пару токенов

        const newRefreshTokenRecord = await RefreshTokenModel.rotateToken( // Ротация: создаём новый refresh token и инвалидируем старый
          refreshToken,
          newTokens.refreshToken,
          clientInfo
        );

        await RefreshTokenModel.markAsUsed(tokenRecord.token_unique_id); // Обновляем last_used_at для старого токена перед ротацией

        logger.info('Tokens refreshed with rotation', {
          userId: user.id,
          oldTokenId: tokenRecord.token_unique_id
        });

        return {
          accessToken: newTokens.accessToken,
          refreshToken: newTokens.refreshToken
        };

      } else {
        // Простое обновление: только новый access token
        const newAccessToken = this.generateAccessToken(user);

        // Отмечаем использование refresh токена
        await RefreshTokenModel.markAsUsed(tokenRecord.token);

        logger.info('Access token refreshed', { userId: user.id });

        return {
          accessToken: newAccessToken,
          refreshToken: refreshToken
        };
      }

    } catch (error) {
      // 🎓 Логируем для безопасности
      logger.error('Token refresh failed', {
        error: error.message,
        type: error.constructor.name
      });

      // Пробрасываем правильную ошибку
      if (error instanceof AuthenticationError) {
        throw error;
      }

      throw new AuthenticationError('Token refresh failed');
    }
  }

  static async logout(refreshToken) {
    try {
      // Инвалидируем refresh token
      await RefreshTokenModel.revoke(refreshToken);

      logger.info('User logged out successfully');
      return true;
    } catch (error) {
      logger.error('Logout error:', error);
      // Даже если ошибка - считаем logout успешным
      return true;
    }
  }

  static async logoutFromAllDevices(refreshToken) {
    try {
      // инвалидировать ВСЕ токены пользователя
      const decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);
      await RefreshTokenModel.revokeAllUserTokens(decoded.id);

      logger.info('User logged out successfully');
      return true;
    } catch (error) {
      logger.error('Logout error:', error);
      // Даже если ошибка - считаем logout успешным
      return true;
    }
  }

  /** Generate access token
   * @param {Object} user - User data
   * @returns {string} JWT access token
   */
  static generateAccessToken(user) {
    console.log(`Access token expires in ${SYSTEM.JWT_ACCESS_EXPIRY}`);
    return jwt.sign(
      {
        id: parseInt(user.id),
        username: user.username,
        email: user.email,
        is_admin: Boolean(user.is_admin),
        is_moderator: Boolean(user.is_moderator)
      },
      process.env.SECRET_KEY,
      { expiresIn: SYSTEM.JWT_ACCESS_EXPIRY }
    );
  }

  /** Generate refresh token
   * @param {Object} user - User data
   * @returns {string} JWT refresh token
   */
  static generateRefreshToken(user) {
    return jwt.sign(
      { id: parseInt(user.id) },
      process.env.JWT_REFRESH_SECRET || process.env.SECRET_KEY,
      { expiresIn: SYSTEM.JWT_REFRESH_EXPIRY }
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

  /** Generate tokens
   * @param {Object} user - User object
   * @returns {Object} Access and refresh tokens
   */
  static generateTokens(user) {
    const accessToken = this.generateAccessToken(user);
    const refreshToken = this.generateRefreshToken(user);
    return { accessToken, refreshToken };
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