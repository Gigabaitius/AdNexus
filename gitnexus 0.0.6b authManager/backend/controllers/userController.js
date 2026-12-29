const { ValidationError } = require('../utils/errors');
const { clientInfo, sendSession } = require('./sessionResponse');
// *project*\backend/controllers/userController.js
const UserService = require('../services/user/userService');
const AuthService = require('../services/user/authService');
const accountAccess = require('../services/user/accountAccess');
const ProfileService = require('../services/user/profileService');
const FinanceService = require('../services/user/financeService');
const LoyaltyService = require('../services/user/loyaltyService');
const SubscriptionService = require('../services/user/subscriptionService');
const logger = require('../utils/logger');
const { HTTP_STATUS, PAGINATION } = require('../constants');

class UserController {
  /**
   * Get all users with pagination and filters
   * @route GET /api/users
   */
  static async getAll(req, res) {
    try {
      const filters = {
        page: parseInt(req.query.page) || PAGINATION.DEFAULT_PAGE,
        limit: parseInt(req.query.limit) || PAGINATION.LIMITS.SMALL,
        search: req.query.search,
        role: req.query.role,
        status: req.query.status,
        subscription: req.query.subscription,
        sortBy: req.query.sortBy || 'created_at',
        sortOrder: req.query.sortOrder || 'DESC'
      };

      const result = await UserService.getAllUsers(filters);
      res.json(result);
    } catch (error) {
      logger.error('Error in getAll users:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ error: error.message });
    }
  }

  /**
   * Get user by ID with full info
   * @route GET /api/users/:id
   */
  static async getById(req, res) {
    try {
      const userId = parseInt(req.params.id);
      const includeFinance = req.query.includeFinance === 'true';
      const includeLoyalty = req.query.includeLoyalty === 'true';
      if (req.user.id !== userId && !req.user.is_admin) {
        return res.status(403).json({ success: false, error: 'Insufficient permissions' });
      }
      const user = await UserService.getUserById(userId, {
        includeFinance,
        includeLoyalty
      });

      if (!user) {
        return res.status(HTTP_STATUS.NOT_FOUND).json({ error: 'User not found' });
      }

      res.json(user);
    } catch (error) {
      logger.error(`Error getting user ${req.params.id}:`, error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ error: error.message });
    }
  }

  /**
 * Get current authenticated user
 * @route GET /api/me
 */
  static async getCurrentUser(req, res) {
    try {
      // Используем ID из токена
      const userId = req.user.id;
      if (!userId) {
        return res.status(HTTP_STATUS.UNAUTHORIZED).json({
          success: false,
          error: 'User not authenticated'
        });
      }

      const user = await UserService.getUserById(userId, {
        includeFinance: false,
        includeLoyalty: false
      });

      if (!user) {
        return res.status(HTTP_STATUS.NOT_FOUND).json({
          success: false,
          error: 'User not found'
        });
      }

      res.json({
        success: true,
        ...user
      });
    } catch (error) {
      logger.error('Error getting current user:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        error: error.message
      });
    }
  }

  /**
   * Create new user (registration)
   * @route POST /api/users
   */
  static async create(req, res) {
    try {
      const result = await AuthService.register(req.body, clientInfo(req), !req.user);
      if (!req.user) result.verification = await accountAccess.deliver(result.user.id, 'email');
      sendSession(req, res, result, 'User created successfully', HTTP_STATUS.CREATED);
    } catch (error) {
      if (error.code === '23505' || error instanceof ValidationError) {
        return res.status(409).json({ success: false, error: 'Username or email already registered' });
      }
      throw error;
    }
  }

  /**
   * Update user
   * @route PUT /api/users/:id
   */
  static async update(req, res) {
    try {
      const userId = parseInt(req.params.id);
      const updates = req.body;
      if (!req.user.is_admin) {
        delete updates.is_admin;
        delete updates.is_moderator;
        delete updates.status;
      }

      // Check permissions
      if (req.user.id !== userId && !req.user.is_admin) {
        return res.status(HTTP_STATUS.FORBIDDEN).json({ error: 'Insufficient permissions' });
      }

      if (updates.email) {
        if (req.user.id !== userId) return res.status(403).json({ error: 'Change only your own email.' });
        if (Object.keys(updates).length !== 2) return res.status(400).json({ error: 'Change your email separately.' });
        const status = await accountAccess.requestEmailChange(userId, updates);
        if (status === 'incorrect') return res.status(400).json({ error: 'Incorrect current password.' });
        if (status === 'unchanged') return res.status(400).json({ error: 'Enter a different email address.' });
        if (status === 'taken') return res.status(409).json({ error: 'Email unavailable.' });
        if (status === 'limited') return res.status(429).json({ error: 'Email limit reached. Try again in an hour.' });
        if (status !== 'sent') return res.status(503).json({ error: 'Delivery failed. Your email has not changed.' });
        return res.status(202).json({ success: true, confirmationRequired: true });
      }

      const updatedUser = await UserService.updateUser(userId, updates);
      res.json({
        message: 'User updated successfully',
        user: updatedUser
      });
    } catch (error) {
      logger.error(`Error updating user ${req.params.id}:`, error);
      res.status(HTTP_STATUS.BAD_REQUEST).json({ error: error.message });
    }
  }

  /**
   * Delete user (soft delete)
   * @route DELETE /api/users/:id
   */
  static async delete(req, res) {
    try {
      const userId = parseInt(req.params.id);

      // Only admins can delete users
      if (!req.user.is_admin) {
        return res.status(403).json({ error: 'Admin access required' });
      }

      await UserService.deleteUser(userId);
      res.json({ message: 'User deleted successfully' });
    } catch (error) {
      logger.error(`Error deleting user ${req.params.id}:`, error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ error: error.message });
    }
  }

  /**
   * Update user profile
   * @route PUT /api/users/:id/profile
   */
  static async updateProfile(req, res) {
    try {
      const userId = parseInt(req.params.id);

      // Check permissions
      if (req.user.id !== userId && !req.user.is_admin) {
        return res.status(HTTP_STATUS.FORBIDDEN).json({ error: 'Insufficient permissions' });
      }

      const profileData = req.body;
      const updatedProfile = await ProfileService.updateProfile(userId, profileData);

      res.json({
        success: true,
        message: 'Profile updated successfully',
        profile: updatedProfile
      });
    } catch (error) {
      logger.error(`Error updating profile for user ${req.params.id}:`, error);
      res.status(HTTP_STATUS.BAD_REQUEST).json({ error: error.message });
    }
  }

  /**
   * Get user balance
   * @route GET /api/users/:id/balance
   */
  static async getBalance(req, res) {
    try {
      const userId = parseInt(req.params.id);

      // Check permissions
      if (req.user.id !== userId && !req.user.is_admin) {
        return res.status(HTTP_STATUS.FORBIDDEN).json({ error: 'Insufficient permissions' });
      }

      const balance = await FinanceService.getBalance(userId);
      res.json(balance);
    } catch (error) {
      logger.error(`Error getting balance for user ${req.params.id}:`, error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ error: error.message });
    }
  }

  /**
   * Add funds to user balance
   * @route POST /api/users/:id/add-funds
   */
  static async addFunds(req, res) {
    try {
      const userId = parseInt(req.params.id);
      const { amount, description } = req.body;

      // Only admins can add funds directly
      if (!req.user.is_admin) {
        return res.status(403).json({ error: 'Admin access required' });
      }

      const result = await FinanceService.addFunds(userId, amount, description);
      res.json({
        message: 'Funds added successfully',
        balance: result
      });
    } catch (error) {
      logger.error(`Error adding funds for user ${req.params.id}:`, error);
      res.status(HTTP_STATUS.BAD_REQUEST).json({ error: error.message });
    }
  }

  /**
   * Transfer funds between users
   * @route POST /api/users/transfer
   */
  static async transferFunds(req, res) {
    try {
      const { fromUserId, toUserId, amount, description } = req.body;

      // Check permissions
      if (req.user.id !== fromUserId && !req.user.is_admin) {
        return res.status(HTTP_STATUS.FORBIDDEN).json({ error: 'Insufficient permissions' });
      }

      const result = await FinanceService.transfer(
        fromUserId,
        toUserId,
        amount,
        description
      );

      res.json({
        message: 'Transfer completed successfully',
        transaction: result
      });
    } catch (error) {
      logger.error('Error transferring funds:', error);
      res.status(HTTP_STATUS.BAD_REQUEST).json({ error: error.message });
    }
  }

  /**
   * Get user loyalty info
   * @route GET /api/users/:id/loyalty
   */
  static async getLoyalty(req, res) {
    try {
      const userId = parseInt(req.params.id);

      // Check permissions
      if (req.user.id !== userId && !req.user.is_admin) {
        return res.status(HTTP_STATUS.FORBIDDEN).json({ error: 'Insufficient permissions' });
      }

      const loyaltyInfo = await LoyaltyService.getUserLoyalty(userId);
      res.json(loyaltyInfo);
    } catch (error) {
      logger.error(`Error getting loyalty for user ${req.params.id}:`, error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ error: error.message });
    }
  }

  /**
   * Add loyalty points
   * @route POST /api/users/:id/add-points
   */
  static async addPoints(req, res) {
    try {
      const userId = parseInt(req.params.id);
      const { points, reason } = req.body;

      // Only admins can add points directly
      if (!req.user.is_admin) {
        return res.status(403).json({ error: 'Admin access required' });
      }

      const result = await LoyaltyService.addPoints(userId, points, reason);
      res.json({
        message: 'Points added successfully',
        loyalty: result
      });
    } catch (error) {
      logger.error(`Error adding points for user ${req.params.id}:`, error);
      res.status(HTTP_STATUS.BAD_REQUEST).json({ error: error.message });
    }
  }

  /**
   * Update user subscription
   * @route PUT /api/users/:id/subscription
   */
  static async updateSubscription(req, res) {
    try {
      const userId = parseInt(req.params.id);
      const { plan, duration } = req.body;

      // Check permissions
      if (req.user.id !== userId && !req.user.is_admin) {
        return res.status(HTTP_STATUS.FORBIDDEN).json({ error: 'Insufficient permissions' });
      }

      const result = await SubscriptionService.updateSubscription(
        userId,
        plan,
        duration
      );

      res.json({
        message: 'Subscription updated successfully',
        subscription: result
      });
    } catch (error) {
      logger.error(`Error updating subscription for user ${req.params.id}:`, error);
      res.status(HTTP_STATUS.BAD_REQUEST).json({ error: error.message });
    }
  }

  /**
   * Check subscription features
   * @route GET /api/users/:id/subscription/features
   */
  static async getSubscriptionFeatures(req, res) {
    try {
      res.set('Cache-Control', 'private, no-store');
      if (!/^[1-9][0-9]{0,9}$/.test(req.params.id) || Number(req.params.id) > 2147483647) {
        return res.status(400).json({ error: 'Invalid account' });
      }
      if (Number(req.params.id) !== req.user.id) {
        return res.status(403).json({ error: 'Insufficient permissions' });
      }
      const features = await SubscriptionService.getAvailableFeatures(req.user.id);
      res.json(features);
    } catch (error) {
      logger.error('Failed to read platform limits', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ error: 'Could not load platform limits' });
    }
  }

  /**
   * Ban/unban user
   * @route POST /api/users/:id/ban
   */
  static async banUser(req, res) {
    try {
      const userId = parseInt(req.params.id);
      const { reason, duration } = req.body;

      // Only admins can ban users
      if (!req.user.is_admin) {
        return res.status(403).json({ error: 'Admin access required' });
      }

      const result = await UserService.banUser(userId, reason, duration);
      res.json({
        message: 'User banned successfully',
        user: result
      });
    } catch (error) {
      logger.error(`Error banning user ${req.params.id}:`, error);
      res.status(HTTP_STATUS.BAD_REQUEST).json({ error: error.message });
    }
  }

  /**
   * Unban user
   * @route POST /api/users/:id/unban
   */
  static async unbanUser(req, res) {
    try {
      const userId = parseInt(req.params.id);

      // Only admins can unban users
      if (!req.user.is_admin) {
        return res.status(403).json({ error: 'Admin access required' });
      }

      const result = await UserService.unbanUser(userId);
      res.json({
        message: 'User unbanned successfully',
        user: result
      });
    } catch (error) {
      logger.error(`Error unbanning user ${req.params.id}:`, error);
      res.status(HTTP_STATUS.BAD_REQUEST).json({ error: error.message });
    }
  }

  /**
   * Get user statistics
   * @route GET /api/users/:id/stats
   */
  static async getUserStats(req, res) {
    try {
      const userId = parseInt(req.params.id);

      // Check permissions
      if (req.user.id !== userId && !req.user.is_admin) {
        return res.status(HTTP_STATUS.FORBIDDEN).json({ error: 'Insufficient permissions' });
      }

      const stats = await UserService.getUserStatistics(userId);
      res.json(stats);
    } catch (error) {
      logger.error(`Error getting stats for user ${req.params.id}:`, error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ error: error.message });
    }
  }

  /** promoteUser
   * Назначает роль пользователю (админ/модератор)
   * @route POST /api/users/:id/promote
   * @example
   * // Использование в admin.js при назначении прав
   * await apiFetch(`/api/users/${userId}/promote`, { method: 'POST', body: JSON.stringify({ role: 'moderator' }) })
   */
  static async promoteUser(req, res) {
    try {
      const userId = parseInt(req.params.id);
      const { role } = req.body;

      // Only admins can promote users
      if (!req.user.is_admin) {
        return res.status(HTTP_STATUS.FORBIDDEN).json({
          error: 'Only administrators can assign roles'
        });
      }

      // Cannot promote yourself
      if (req.user.id === userId) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          error: 'Cannot change your own role'
        });
      }

      await UserService.promoteToRole(userId, role);

      logger.info('User promoted', {
        targetUserId: userId,
        role: role,
        promotedBy: req.user.id
      });

      res.json({
        success: true,
        message: `User successfully promoted to ${role}`
      });
    } catch (error) {
      logger.error(`Error promoting user ${req.params.id}:`, error);

      if (error.message === 'Invalid role') {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: error.message });
      }

      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ error: error.message });
    }
  }

  /** revokeRole
   * Отзывает роль у пользователя
   * @route POST /api/users/:id/revoke
   * @example
   * // Использование в admin.js при отзыве прав
   * await apiFetch(`/api/users/${userId}/revoke`, { method: 'POST', body: JSON.stringify({ role: 'moderator' }) })
   */
  static async revokeRole(req, res) {
    try {
      const userId = parseInt(req.params.id);
      const { role } = req.body;

      // Only admins can revoke roles
      if (!req.user.is_admin) {
        return res.status(HTTP_STATUS.FORBIDDEN).json({
          error: 'Only administrators can revoke roles'
        });
      }

      // Cannot revoke your own role
      if (req.user.id === userId) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          error: 'Cannot change your own role'
        });
      }

      await UserService.revokeRole(userId, role);

      logger.info('User role revoked', {
        targetUserId: userId,
        role: role,
        revokedBy: req.user.id
      });

      res.json({
        success: true,
        message: `${role} role successfully revoked`
      });
    } catch (error) {
      logger.error(`Error revoking role for user ${req.params.id}:`, error);

      if (error.message === 'Invalid role') {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: error.message });
      }

      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ error: error.message });
    }
  }
}

module.exports = UserController;
