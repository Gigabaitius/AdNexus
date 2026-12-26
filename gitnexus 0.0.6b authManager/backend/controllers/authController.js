/**
 * @file Контроллер аутентификации
 * @module controllers/authController
 */
const RefreshTokenModel = require('../models/user/userRefreshTokenModel');
const { UAParser } = require('ua-parser-js');
const AuthService = require('../services/user/authService');
const logger = require('../utils/logger');
const access = require('../services/user/accountAccess');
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

  static async sendVerificationEmail(req, res) {
    if (String(req.user.id) !== req.params.id) return res.status(403).json({ error: 'Access denied' });
    const status = await access.deliver(req.user.id, 'email');
    if (status === 'limited') return res.status(429).json({ error: 'Email limit reached. Try again in an hour.' });
    if (status === 'unavailable') return res.status(503).json({ error: 'Email delivery failed. Please try again later.' });
    res.json({ success: true, status });
  }

  static forgotPassword(req, res) {
    // Reply before looking up the address. Do not expose delivery status or latency.
    res.status(202).json({ success: true, message: 'If this address is registered, check your email for a reset link.' });
    access.forgot(req.body.email).catch(() => logger.warn('Password recovery unavailable'));
  }

  static async verifyEmail(req, res) {
    const ok = await access.redeem(req.body.token, 'email');
    if (!ok) return res.status(400).json({ error: 'Invalid or expired link. Request another email from your profile.' });
    res.json({ success: true });
  }

  static async resetPassword(req, res) {
    const ok = await access.redeem(req.body.token, 'password_reset', req.body.password);
    if (!ok) return res.status(400).json({ error: 'Invalid or expired link. Request another reset email.' });
    res.json({ success: true });
  }

  static async confirmEmailChange(req, res) {
    try {
      if (!await access.confirmEmailChange(req.user.id, req.body)) {
        return res.status(400).json({ error: 'Invalid or expired code. Check the email and use the newest code.' });
      }
      clearSession(req, res);
      res.json({ success: true });
    } catch (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'Email unavailable.' });
      throw error;
    }
  }

  static async changePassword(req, res) {
    const ok = await access.change(req.user.id, req.body.currentPassword, req.body.password);
    if (!ok) return res.status(400).json({ error: 'Incorrect current password.' });
    clearSession(req, res);
    res.json({ success: true });
  }
}

module.exports = AuthController;
