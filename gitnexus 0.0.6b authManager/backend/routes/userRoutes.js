// *project*/backend/routes/userRoutes.js
// Routes - определяют, какой контроллер обрабатывает какой URL

const express = require('express');
const router = express.Router();
const { registration } = require('../middleware/pilot');
const UserController = require('../controllers/userController');
const AuthService = require('../services/user/authService');
const AuthController = require('../controllers/authController');
const { authMiddleware, requireAdmin, preventRoleEscalation } = require('../middleware/authMiddleware');
const {
  createUserSchema,
  updateUserSchema,
  updateProfileSchema,
  addFundsSchema,
  transferSchema,
  addPointsSchema,
  updateSubscriptionSchema,
  banUserSchema,
  promoteUserSchema,
  revokeRoleSchema,
  paginationSchema,
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema, verifyEmailSchema, confirmEmailChangeSchema, changePasswordSchema,
  twoFactorSchema,
  createApiKeySchema
} = require('../validation/userSchemas');
const validate = require('../middleware/validate');
const { HTTP_STATUS } = require('../constants');

const limit = require('../middleware/accessLimit');
const attempts = () => limit(15, { failuresOnly: true });

router.post('/verify-email', attempts(), validate(verifyEmailSchema), AuthController.verifyEmail);
router.post('/forgot-password', limit(20), validate(forgotPasswordSchema), AuthController.forgotPassword);
router.post('/reset-password', attempts(), validate(resetPasswordSchema), AuthController.resetPassword);

// Public routes
router.post('/register', registration, limit(100), validate(createUserSchema), preventRoleEscalation, UserController.create);
router.post('/login', attempts(), validate(loginSchema), AuthController.login);
router.post('/refresh', AuthController.refreshToken);
router.post('/logout', AuthController.logout);

// Protected routes
router.use(authMiddleware);

// Current user route
router.get('/me', UserController.getCurrentUser);

// Session management routes
router.get('/sessions', AuthController.sessions);
router.delete('/sessions/:sessionId', AuthController.endSession);
router.post('/revoke-all', AuthController.revokeAllSessions); 

// User management routes
router.post('/', requireAdmin, registration, validate(createUserSchema), UserController.create);
router.get('/all', requireAdmin, validate(paginationSchema, 'query'), UserController.getAll);
router.get('/:id', UserController.getById);
router.put('/:id', attempts(), validate(updateUserSchema), UserController.update);
router.delete('/:id', requireAdmin, UserController.delete);

// Profile routes
router.get('/:id/profile', UserController.getById); // Same as getById but can be extended
router.put('/:id/profile', validate(updateProfileSchema), UserController.updateProfile);

// Finance routes
router.get('/:id/balance', UserController.getBalance);
router.post('/:id/add-funds', requireAdmin, validate(addFundsSchema), UserController.addFunds);
router.post('/transfer', validate(transferSchema), UserController.transferFunds);

// Loyalty routes
router.get('/:id/loyalty', UserController.getLoyalty);
router.post('/:id/add-points', requireAdmin, validate(addPointsSchema), UserController.addPoints);

// Subscription routes
router.get('/:id/subscription', UserController.getById); // Subscription info included in user data
router.put('/:id/subscription', validate(updateSubscriptionSchema), UserController.updateSubscription);
router.get('/:id/subscription/features', UserController.getSubscriptionFeatures);

// Admin routes
router.post('/:id/ban', requireAdmin, validate(banUserSchema), UserController.banUser);
router.post('/:id/unban', requireAdmin, UserController.unbanUser);

// Role management routes
router.post('/:id/promote', requireAdmin, validate(promoteUserSchema), UserController.promoteUser);
router.post('/:id/revoke', requireAdmin, validate(revokeRoleSchema), UserController.revokeRole);

// Statistics
router.get('/:id/stats', UserController.getUserStats);

router.post('/:id/verify-email/send', limit(20), AuthController.sendVerificationEmail);
router.post('/confirm-email-change', attempts(), validate(confirmEmailChangeSchema), AuthController.confirmEmailChange);
router.post('/change-password', attempts(), validate(changePasswordSchema), AuthController.changePassword);

// Two-factor authentication routes (not realised yet)
router.post('/:id/2fa/enable', async (req, res) => {
  try {
    const userId = parseInt(req.params.id);

    // Check permissions
    if (req.user.id !== userId) {
      return res.status(HTTP_STATUS.FORBIDDEN).json({ error: 'Can only enable 2FA for your own account' });
    }

    const result = await AuthService.enableTwoFactor(userId);
    res.json(result);
  } catch (error) {
    res.status(HTTP_STATUS.BAD_REQUEST).json({ error: error.message });
  }
});

router.post('/:id/2fa/disable', validate(twoFactorSchema), async (req, res) => {
  try {
    const userId = parseInt(req.params.id);
    const { code } = req.body;

    // Check permissions
    if (req.user.id !== userId) {
      return res.status(403).json({ error: 'Can only disable 2FA for your own account' });
    }

    await AuthService.disableTwoFactor(userId, code);
    res.json({ message: '2FA disabled successfully' });
  } catch (error) {
    res.status(HTTP_STATUS.BAD_REQUEST).json({ error: error.message });
  }
});

router.post('/:id/2fa/verify', validate(twoFactorSchema), async (req, res) => {
  try {
    const userId = parseInt(req.params.id);
    const { code } = req.body;

    const isValid = await AuthService.verifyTwoFactorCode(userId, code);
    res.json({ valid: isValid });
  } catch (error) {
    res.status(HTTP_STATUS.BAD_REQUEST).json({ error: error.message });
  }
});

// API key management routes
router.get('/:id/api-keys', async (req, res) => {
  try {
    const userId = parseInt(req.params.id);

    // Check permissions
    if (req.user.id !== userId && !req.user.is_admin) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }

    const keys = await AuthService.getUserApiKeys(userId);
    res.json(keys);
  } catch (error) {
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ error: error.message });
  }
});

router.post('/:id/api-keys', validate(createApiKeySchema), async (req, res) => {
  try {
    const userId = parseInt(req.params.id);
    const { name, permissions } = req.body;

    // Check permissions
    if (req.user.id !== userId && !req.user.is_admin) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }

    const apiKey = await AuthService.createApiKey(userId, name, permissions);
    res.json(apiKey);
  } catch (error) {
    res.status(HTTP_STATUS.BAD_REQUEST).json({ error: error.message });
  }
});

router.delete('/:id/api-keys/:keyId', async (req, res) => {
  try {
    const userId = parseInt(req.params.id);
    const keyId = parseInt(req.params.keyId);

    // Check permissions
    if (req.user.id !== userId && !req.user.is_admin) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }

    await AuthService.revokeApiKey(keyId, userId);
    res.json({ message: 'API key revoked successfully' });
  } catch (error) {
    res.status(HTTP_STATUS.BAD_REQUEST).json({ error: error.message });
  }
});

module.exports = router;
