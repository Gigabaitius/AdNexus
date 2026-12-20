/**
 * @file Контроллер аутентификации
 * @module controllers/authController
 */
const RefreshTokenModel = require('../models/user/userRefreshTokenModel');
const { UAParser } = require('ua-parser-js');
const AuthService = require('../services/user/authService');
const logger = require('../utils/logger');
const { HTTP_STATUS } = require('../constants');
const { AuthenticationError } = require('../utils/errors');
const { readRefreshToken, sendSession, clearSession, clientInfo } = require('./sessionResponse');

class AuthController {
  static async login(req, res) {
    const { usernameOrEmail, password } = req.body;
    try {
      const session = await AuthService.login(usernameOrEmail, password, clientInfo(req));
      sendSession(req, res, session, 'Login successful');
    } catch (error) {
      if (!(error instanceof AuthenticationError)) throw error;
      res.status(401).json({ success: false, error: 'Invalid email or password' });
    }
  }

  static async refreshToken(req, res) {
    try {
      const session = await AuthService.refreshAccessToken(readRefreshToken(req));
      sendSession(req, res, session, 'Session refreshed');
    } catch (error) {
      if (!(error instanceof AuthenticationError)) throw error;
      res.status(401).json({ success: false, error: 'Invalid or expired session' });
    }
  }

  static async logout(req, res) {
    const token = readRefreshToken(req);
    if (typeof token === 'string') await AuthService.logout(token);
    clearSession(req, res);
    res.json({ success: true, message: 'Logout successful' });
  }

  static async sessions(req, res) {
    const rows = await RefreshTokenModel.getUserSessions(req.user.id);
    const sessions = rows.map(row => {
      const ua = new UAParser(row.deviceInfo?.userAgent || '').getResult();
      return {
        id: row.id,
        current: row.id === req.sessionId,
        browser: ua.browser.name || 'Unknown browser',
        os: ua.os.name || 'Unknown device',
        createdAt: row.createdAt,
        lastUsedAt: row.lastUsedAt
      };
    });
    res.set('Cache-Control', 'no-store').json({ success: true, sessions });
  }

  static async endSession(req, res) {
    const id = req.params.sessionId;
    if (id === req.sessionId) {
      return res.status(400).json({ success: false, error: 'Use Log out on this device.' });
    }
    await RefreshTokenModel.revokeSession(req.user.id, id);
    res.json({ success: true });
  }

  static async revokeAllSessions(req, res) {
    await AuthService.logoutFromAllDevices(req.user.id);
    clearSession(req, res);
    res.json({ success: true, message: 'All sessions revoked' });
  }

  /**
   * Send verification email
   * @route POST /api/users/:id/verify-email/send
   */
  static async sendVerificationEmail(req, res) {
    try {
      const userId = parseInt(req.params.id);
      
      // Check permissions
      if (req.user.id !== userId && !req.user.is_admin) {
        return res.status(HTTP_STATUS.FORBIDDEN).json({
          success: false,
          error: 'Insufficient permissions'
        });
      }
      
      const token = await AuthService.createVerificationToken(userId, 'email');
      
      // В продакшене здесь будет отправка email
      logger.info('Verification email sent', { userId });
      
      res.json({
        success: true,
        message: 'Verification email sent'
      });
    } catch (error) {
      logger.error('Send verification email error:', error);
      res.status(HTTP_STATUS.BAD_REQUEST).json({
        success: false,
        error: error.message
      });
    }
  }

  /**
   * Verify email
   * @route POST /api/verify-email/:token
   */
  static async verifyEmail(req, res) {
    try {
      const { token } = req.params;
      const user = await AuthService.verifyEmail(token);
      
      res.json({
        success: true,
        message: 'Email verified successfully',
        user
      });
    } catch (error) {
      logger.error('Email verification error:', error);
      res.status(HTTP_STATUS.BAD_REQUEST).json({
        success: false,
        error: 'Invalid or expired verification token'
      });
    }
  }

  /**
   * Initiate password reset
   * @route POST /api/forgot-password
   */
  static async forgotPassword(req, res) {
    try {
      const { email } = req.body;
      const result = await AuthService.requestPasswordReset(email);
      
      res.json({
        success: true,
        message: result.message
      });
    } catch (error) {
      logger.error('Password reset request error:', error);
      res.status(HTTP_STATUS.BAD_REQUEST).json({
        success: false,
        error: error.message
      });
    }
  }

  /**
   * Reset password
   * @route POST /api/reset-password/:token
   */
  static async resetPassword(req, res) {
    try {
      const { token } = req.params;
      const { password } = req.body;
      
      await AuthService.resetPassword(token, password);
      
      res.json({
        success: true,
        message: 'Password reset successfully'
      });
    } catch (error) {
      logger.error('Password reset error:', error);
      res.status(HTTP_STATUS.BAD_REQUEST).json({
        success: false,
        error: error.message
      });
    }
  }
}

module.exports = AuthController;


