/**
 * @file Контроллер аутентификации
 * @module controllers/authController
 */
//TODO: сбор информации о клиенте
//TODO: Revoke
const AuthService = require('../services/user/authService.js');
const logger = require('../utils/logger');
const { HTTP_STATUS } = require('../constants');

class AuthController {
  /**
   * Login user
   * @route POST /api/login
   */
  static async login(req, res) {
    try {
      const { usernameOrEmail, password } = req.body;

      // 🎓 Собираем информацию о клиенте
      /*const clientInfo = {
        ipAddress: req.ip || req.connection.remoteAddress,
        userAgent: req.headers['user-agent'],
        // Можно добавить больше информации:
        origin: req.headers.origin,
        referer: req.headers.referer
      };*/

      const result = await AuthService.login(usernameOrEmail, password); //TODO: сбор информации о клиенте
      console.log(`Logging in as:`, result);
      res.json({
        success: true,
        message: 'Login successful',
        user: result.user,
        accessToken: result.accessToken,
        refreshToken: result.refreshToken
      });
    } catch (error) {
      logger.error('Login error:', error);
      
      if (error.message === 'Invalid credentials') {
        return res.status(HTTP_STATUS.UNAUTHORIZED).json({
          success: false,
          error: 'Invalid email or password'
        });
      }
      
      res.status(HTTP_STATUS.BAD_REQUEST).json({
        success: false,
        error: error.message
      });
    }
  }

  /**
   * Refresh token
   * @route POST /api/refresh
   */
  static async refreshToken(req, res) {
    try {
      const { refreshToken } = req.body;
      if (!refreshToken) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          success: false,
          error: 'Refresh token required'
        });
      }
      
      /*const clientInfo = {
        ipAddress: req.ip || req.connection.remoteAddress,
        userAgent: req.headers['user-agent'],
        // Можно добавить больше информации:
        origin: req.headers.origin,
        referer: req.headers.referer
      };*/

      const tokens = await AuthService.refreshAccessToken(refreshToken); //TODO: сбор информации о клиенте

      res.json({
        success: true,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken
      });
    } catch (error) {
      logger.error('Token refresh error:', error);
      
      // 🎓 Разные статусы для разных ошибок
      if (error instanceof AuthenticationError) {
        return res.status(HTTP_STATUS.UNAUTHORIZED).json({
          success: false,
          error: error.message
        });
      }
      
      res.status(HTTP_STATUS.BAD_REQUEST).json({
        success: false,
        error: 'Failed to refresh token'
      });
    }
  }

  /**
   * Logout user
   * @route POST /api/logout
   */
  static async logout(req, res) {
    try {
      const { refreshToken } = req.body;
      // ✅ Даже без токена logout успешен
      if (refreshToken) {
        await AuthService.logout(refreshToken);
      }
      
      res.json({
        success: true,
        message: 'Logout successful'
      });
    } catch (error) {
      logger.error('Logout error:', error);
      // ✅ Logout всегда успешен
      res.json({
        success: true,
        message: 'Logout successful'
      });
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        error: 'Logout failed'
      });
    }
  }

  /**
   * Revoke all sessions except current
   * @route POST /api/logout
   */
  static async revokeAllSessions(req, res) { //TODO: Revoke
    try {
      const { refreshToken } = req.body;
      // ✅ Даже без токена logout успешен
      if (refreshToken) {
        await AuthService.logout(refreshToken);
      }
      
      res.json({
        success: true,
        message: 'Logout successful'
      });
    } catch (error) {
      logger.error('Logout error:', error);
      // ✅ Logout всегда успешен
      res.json({
        success: true,
        message: 'Logout successful'
      });
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        error: 'Logout failed'
      });
    }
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


