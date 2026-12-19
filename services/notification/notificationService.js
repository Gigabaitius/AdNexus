/**
 * @file Сервис уведомлений (заглушка)
 * @module services/notification/notificationService
 */

const logger = require('../../utils/logger');

class NotificationService {
  /**
   * Отправляет уведомление о результате модерации площадки
   * @param {number} userId - ID пользователя
   * @param {number} platformId - ID площадки
   * @param {string} decision - Решение модерации
   * @param {string} notes - Примечания
   * @returns {Promise<void>}
   */
  static async sendPlatformModerationResult(userId, platformId, decision, notes) {
    logger.info('Notification sent (stub)', {
      type: 'platform_moderation',
      userId,
      platformId,
      decision,
      notes
    });
    // В реальном приложении здесь была бы отправка email/push уведомлений
  }

  /**
   * Отправляет уведомление о результате модерации кампании
   * @param {number} userId - ID пользователя
   * @param {number} campaignId - ID кампании
   * @param {string} decision - Решение модерации
   * @param {string} notes - Примечания
   * @returns {Promise<void>}
   */
  static async sendCampaignModerationResult(userId, campaignId, decision, notes) {
    logger.info('Notification sent (stub)', {
      type: 'campaign_moderation',
      userId,
      campaignId,
      decision,
      notes
    });
  }
}

module.exports = NotificationService;