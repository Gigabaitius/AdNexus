/**
 * *project*\backend/services/user/userService.js
 * Обновления для работы с новыми моделями
 */

const { database } = require('../../config/database');
const Sessions = require('../../models/user/userRefreshTokenModel');
const UserFinanceModel = require('../../models/user/userFinanceModel');
const UserProfileModel = require(`../../models/user/userProfileModel`)
const UserModel = require('../../models/user/userModel');
const ProfileService = require('./profileService');
const FinanceService = require('./financeService');
const LoyaltyService = require('./loyaltyService');
const SubscriptionService = require('./subscriptionService');
const { PAGINATION } = require('../../constants');
const { NotFoundError } = require('../../utils/errors');


class UserService {

  /**
  * Получает всех пользователей с пагинацией
  * @param {Object} filters - Фильтры и параметры пагинации
  * @returns {Promise<Object>} Пользователи и метаданные
  */
  static async getAllUsers(filters = {}) {
    const {
      page = PAGINATION.DEFAULT_PAGE,
      limit = PAGINATION.DEFAULT_LIMIT,
      search = null,
      role = null,
      status = null,
      sortBy = 'created_at',
      sortOrder = 'DESC'
    } = filters;

    // Используем метод search из UserModel
    const result = await UserModel.search({
      page,
      limit,
      search,
      status,
      role,
      orderBy: sortBy,
      orderDir: sortOrder
    });

    // Обогащаем данные пользователей
    const enrichedUsers = await Promise.all(
      result.data.map(async (user) => {
        return {
          id: user.id,
          username: user.username,
          email: user.email,
          email_verified: user.email_verified,
          is_admin: user.is_admin,
          is_moderator: user.is_moderator,
          status: user.status,
          created_at: user.created_at,
          last_login_at: user.last_login_at
        };
      })
    );

    return {
      data: enrichedUsers,
      pagination: result.pagination
    };
  }

  /**
 * Get complete user data
 * @param {number} userId - User ID
 * @returns {Promise<Object>} Complete user data
 */
  static async getCompleteUserData(userId) {
    const user = await UserModel.findById(userId);
    if (!user) {
      throw new Error('User not found');
    }

    // Get data from all services
    const [profile, balance, loyalty, subscription] = await Promise.all([
      ProfileService.getProfile(userId),
      FinanceService.getBalance(userId),
      LoyaltyService.getLoyaltyData(userId),
      SubscriptionService.getSubscription(userId)
    ]);

    return {
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        email_verified: user.email_verified,
        is_admin: user.is_admin,
        is_moderator: user.is_moderator,
        status: user.status
      },
      profile,
      finance: balance,
      loyalty,
      subscription
    };
  }

  // Обновить getUserById:
  static async getUserById(userId, options = {}) {
    const {
      includeProfile = true,
      includeFinance = false,
      includeLoyalty = false,
      includeApiKeys = false
    } = options;

    const user = await UserModel.findById(userId);

    if (!user) {
      throw new NotFoundError('User not found');
    }

    const result = { ...this.sanitizeUser(user) };

    // Параллельная загрузка связанных данных
    const promises = [];

    if (includeProfile) {
      promises.push(UserProfileModel.findByUserId(userId).then(profile => {
        result.profile = profile;
      }));
    }

    if (includeFinance) {
      promises.push(UserFinanceModel.findByUserId(userId).then(finance => {
        result.finance = finance;
      }));
    }

    if (includeLoyalty) {
      promises.push(UserLoyaltyModel.findByUserId(userId).then(loyalty => {
        result.loyalty = loyalty;
      }));
    }

    if (includeApiKeys) {
      promises.push(UserApiModel.findByUserId(userId).then(keys => {
        result.apiKeys = keys.map(key => ({
          ...key,
          api_secret_hash: undefined // Не возвращаем хеш
        }));
      }));
    }

    await Promise.all(promises);

    return result;
  }

  /**
 * Sanitize user object (remove sensitive data)
 * @param {Object} user - Raw user object
 * @returns {Object} Sanitized user object
 */
  static sanitizeUser(user) {
  if (!user) return null;
  
  // Создаем копию объекта без чувствительных данных
  const { 
    password_hash, 
    two_factor_secret,
    ban_reason,
    deleted_at,
    ...sanitized 
  } = user;
  
  // Преобразуем булевы значения из БД (0/1) в JavaScript boolean
  return {
    ...sanitized,
    is_admin: Boolean(sanitized.is_admin),
    is_moderator: Boolean(sanitized.is_moderator),
    email_verified: Boolean(sanitized.email_verified),
    two_factor_enabled: Boolean(sanitized.two_factor_enabled)
  };
  }

  // Добавить метод для связи с кампаниями:
  static async getUserCampaignStatistics(userId) {
    const [campaigns, platforms] = await Promise.all([
      CampaignModel.countByStatus(userId),
      // Когда будет PlatformModel
      // PlatformModel.countByStatus(userId)
    ]);

    const finance = await UserFinanceModel.findByUserId(userId);

    return {
      campaigns: {
        total: Object.values(campaigns).reduce((sum, count) => sum + count, 0),
        byStatus: campaigns
      },
      platforms: {
        // total: Object.values(platforms).reduce((sum, count) => sum + count, 0),
        // byStatus: platforms
      },
      spending: {
        totalSpent: finance?.total_spent || 0,
        currentBalance: finance?.balance || 0,
        onHold: finance?.balance_on_hold || 0
      }
    };
  }

  // Обновить updateUser для работы с профилем:
  static async updateUser(userId, updates) {
    const { profile, currentPassword, ...userUpdates } = updates;

    return database.withTransaction(async () => {
      if (userUpdates.email) {
        const user = await database.get('SELECT email, password_hash FROM users WHERE id=$1 FOR UPDATE', [userId]);
        if (!user || !await UserModel.verifyPassword(user, currentPassword)) throw new Error('Incorrect current password');
        if (userUpdates.email !== user.email) {
          userUpdates.email_verified = false;
          await database.run(`UPDATE user_verification_tokens SET used_at=now() AT TIME ZONE 'UTC'
            WHERE user_id=$1 AND type IN ('email','password_reset') AND used_at IS NULL`, [userId]);
          await Sessions.revokeAllUserTokens(userId);
        }
      }

      // Обновляем основную информацию
      if (Object.keys(userUpdates).length > 0) {
        await UserModel.update(userId, userUpdates);
      }

      // Обновляем профиль
      if (profile) {
        await UserProfileModel.updateByUserId(userId, profile);
      }

      return await this.getUserById(userId);
    });
  }
  /**
 * Search users
 * @param {Object} criteria - Search criteria
 * @param {Object} options - Search options
 * @returns {Promise<Object>} Search results
 */
  static async searchUsers(criteria, options = {}) {
    const {
      page = 1,
      limit = 10,
      sort = 'created_at',
      order = 'DESC'
    } = options;

    const offset = (page - 1) * limit;

    // Get users from model
    const users = await UserModel.findAll(criteria, limit, offset);
    const total = await UserModel.count(criteria);

    // Get additional data for each user if needed
    const enrichedUsers = await Promise.all(
      users.map(async (user) => {
        const profile = await ProfileService.getProfile(user.id);
        return {
          ...user,
          avatar_url: profile.avatar_url,
          company_name: profile.company_name
        };
      })
    );

    return {
      users: enrichedUsers,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    };
  }

  /**
   * Ban user
   * @param {number} userId - User ID to ban
   * @param {Object} banData - Ban details
   * @returns {Promise<boolean>} Success status
   */
  static async banUser(userId, banData) {
    const { reason, until, bannedBy } = banData;

    // Update user status
    await UserModel.update(userId, {
      status: until ? 'suspended' : 'banned',
      banned_until: until,
      ban_reason: reason
    });

    // In production, send notification email

    return true;
  }

  /**
   * Unban user
   * @param {number} userId - User ID to unban
   * @returns {Promise<boolean>} Success status
   */
  static async unbanUser(userId) {
    await UserModel.update(userId, {
      status: 'active',
      banned_until: null,
      ban_reason: null
    });

    return true;
  }

  /**
   * Delete user and all related data
   * @param {number} userId - User ID to delete
   * @returns {Promise<boolean>} Success status
   */
  static async deleteUser(userId) {
    // In production, this would be a soft delete
    // or archive the user data

    // Delete user (cascades to related tables)
    await UserModel.delete(userId);

    return true;
  }

  /**
   * Get user statistics
   * @param {number} userId - User ID
   * @returns {Promise<Object>} User statistics
   */
  static async getUserStatistics(userId) {
    // This would aggregate data from various sources
    // Campaigns, platforms, transactions, etc.

    const stats = {
      account_age_days: 0,
      total_campaigns: 0,
      active_campaigns: 0,
      total_platforms: 0,
      active_platforms: 0,
      total_transactions: 0,
      total_revenue: 0,
      total_spent: 0
    };

    // Calculate account age
    const user = await UserModel.findById(userId);
    if (user) {
      const createdAt = new Date(user.created_at);
      const now = new Date();
      stats.account_age_days = Math.floor((now - createdAt) / (1000 * 60 * 60 * 24));
    }

    return stats;
  }

  /**
   * Promote user to role
   * @param {number} userId - User ID
   * @param {string} role - Role to promote to
   * @returns {Promise<boolean>} Success status
   */
  static async promoteToRole(userId, role) {
    const updates = {};

    switch (role) {
      case 'moderator':
        updates.is_moderator = true;
        break;
      case 'admin':
        updates.is_admin = true;
        updates.is_moderator = true; // Admins are also moderators
        break;
      default:
        throw new Error('Invalid role');
    }

    await UserModel.update(userId, updates);
    return true;
  }

  /**
   * Revoke user role
   * @param {number} userId - User ID
   * @param {string} role - Role to revoke
   * @returns {Promise<boolean>} Success status
   */
  static async revokeRole(userId, role) {
    const updates = {};

    switch (role) {
      case 'moderator':
        updates.is_moderator = false;
        break;
      case 'admin':
        updates.is_admin = false;
        break;
      default:
        throw new Error('Invalid role');
    }

    await UserModel.update(userId, updates);
    return true;
  }
}

module.exports = UserService;