const { requireVerified } = require('../user/accountAccess');
const { lockReviewer } = require('../user/reviewerAccess');
const { database } = require('../../config/database');
const PlatformAudienceModel = require('../../models/platform/platformAudienceModel');
const PlatformPricingModel = require('../../models/platform/platformPricingModel');
/**
 * @file Сервис модерации площадок
 * @module services/platform/platformModerationService
 */

const PlatformModel = require('../../models/platform/platformModel');
const PlatformModerationModel = require('../../models/platform/platformModerationModel');
const PlatformVerificationModel = require('../../models/platform/platformVerificationModel');
const NotificationService = require('../notification/notificationService');
const { AppError, BusinessError, NotFoundError } = require('../../utils/errors');
const logger = require('../../utils/logger');

class PlatformModerationService {
  // Запрещенные слова и фразы
  static PROHIBITED_CONTENT = [
    'illegal', 'drugs', 'weapons', 'violence', 'hate speech',
    'adult content', 'gambling', 'scam', 'fraud'
  ];

  // Категории, требующие дополнительной проверки
  static SENSITIVE_CATEGORIES = [
    'finance', 'health', 'politics', 'religion', 'dating'
  ];

  /**
   * Отправляет площадку на модерацию
   * @param {number} platformId - ID площадки
   * @returns {Promise<Object>} Результат отправки
   */
  static async submitForModeration(platformId, userId) {
    return database.withTransaction(async () => {
      const row = await database.get(
        'SELECT status, name FROM platforms WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL FOR UPDATE',
        [platformId, userId]
      );
      if (!row) throw new NotFoundError('Platform not found');
      if (row.status !== 'draft') throw new BusinessError('Only drafts can be submitted');
      await requireVerified(userId);
      const checks = await this.performAutomaticChecks(platformId);
      if (checks.status === 'rejected') {
        await PlatformModerationModel.updateStatus(platformId, 'requires_changes', null, checks.reasons.join('; '));
        await NotificationService.moderation(userId, row.name, 'requires_changes', checks.reasons.join('; '));
        return { status: 'rejected', automatic: true, reasons: checks.reasons };
      }
      await PlatformModel.updateStatus(platformId, 'pending_review');
      await PlatformModerationModel.updateStatus(platformId, 'pending', null, checks.warnings.join('; ') || null);
      const { review_round } = await database.get(`UPDATE platform_moderation
        SET moderation_priority = $1, review_round = review_round + 1
        WHERE platform_id = $2 RETURNING review_round`, [checks.warnings.length ? 'high' : 'normal', platformId]);
      return { status: 'pending', review_round, automatic: false, warnings: checks.warnings };
    });
  }

  /**
   * Выполняет автоматические проверки площадки
   * @param {number} platformId - ID площадки
   * * @returns {Promise<Object>} Результат проверок
   */
  static async performAutomaticChecks(platformId) {
    const platform = await PlatformModel.findById(platformId);
    const reasons = [];
    const warnings = [];
    let requiresManualReview = false;

    // Проверка на запрещенный контент
    const contentToCheck = `${platform.name} ${platform.description || ''}`.toLowerCase();
    
    for (const prohibited of this.PROHIBITED_CONTENT) {
      if (contentToCheck.includes(prohibited)) {
        reasons.push(`Prohibited content detected: "${prohibited}"`);
      }
    }

    // Проверка URL
    try {
      const url = new URL(platform.url);
      if (!['http:', 'https:'].includes(url.protocol)) {
        reasons.push('Platform URL must use HTTP or HTTPS protocol');
      }
    } catch (error) {
      reasons.push('Invalid platform URL');
    }

    // Проверка чувствительных категорий
    if (platform.primary_category && 
        this.SENSITIVE_CATEGORIES.includes(platform.primary_category)) {
      warnings.push(`Platform in sensitive category: ${platform.primary_category}`);
      requiresManualReview = true;
    }

    // Проверка аудитории
    const audience = await PlatformAudienceModel.findByPlatformId(platformId);
    if (!audience || audience.audience_size === 0) {
      warnings.push('No audience data provided');
    }

    // Проверка цен
    const pricing = await PlatformPricingModel.findByPlatformId(platformId);
    if (!pricing || !pricing.pricing_model) {
      warnings.push('Pricing not configured');
    }

    return {
      status: reasons.length > 0 ? 'rejected' : 'passed',
      reasons,
      warnings,
      requiresManualReview
    };
  }

  /**
   * Модерирует площадку
   * @param {number} platformId - ID площадки
   * @param {number} moderatorId - ID модератора
   * @param {string} decision - Решение
   * @param {string} notes - Примечания
   * @returns {Promise<Object>} Результат модерации
   * @param {number} reviewRound Submission displayed to the reviewer
   */
  static async moderatePlatform(platformId, moderatorId, decision, notes, reviewRound) {
    await database.withTransaction(async () => {
      const row = await database.get(
        'SELECT user_id, status, name FROM platforms WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [platformId]
      );
      if (!row) throw new NotFoundError('Platform not found');
      await lockReviewer(moderatorId);
      if (row.user_id === moderatorId) throw new BusinessError('A different moderator must review your platform');
      if (row.status !== 'pending_review') throw new BusinessError('Platform is not pending moderation');
      const submission = await database.get(
        'SELECT review_round FROM platform_moderation WHERE platform_id = $1 FOR UPDATE', [platformId]);
      if (submission?.review_round !== reviewRound) {
        throw new AppError('Submission changed. Review the current listing before deciding.', 409);
      }
      if (decision === 'approved') await requireVerified(row.user_id);
      const status = { approved: 'active', rejected: 'rejected', requires_changes: 'draft' }[decision];
      await PlatformModerationModel.updateStatus(platformId, decision, moderatorId, notes);
      await PlatformModel.updateStatus(platformId, status);
      await NotificationService.moderation(row.user_id, row.name, decision, notes);
    });

    logger.info('Platform moderated', {
      platformId,
      moderatorId,
      decision
    });

    return {
      platformId,
      decision,
      moderatedBy: moderatorId,
      notes
    };
  }

  /**
   * Получает площадки для модерации
   * @param {Object} options - Опции
   * @returns {Promise<Object>} Список площадок
   */
  static async getPlatformsForModeration(options = {}) {
    return await PlatformModerationModel.findPendingModeration(options);
  }

  /**
   * Регистрирует жалобу на площадку
   * @param {number} platformId - ID площадки
   * @param {number} reporterId - ID жалобщика
   * @param {string} reason - Причина жалобы
   * @param {string} details - Детали
   * @returns {Promise<Object>} Результат
   */
  static async reportPlatform(platformId, reporterId, reason, details) {
    const platform = await PlatformModel.findById(platformId);
    
    if (!platform) {
      throw new NotFoundError('Platform not found');
    }

    // Добавляем жалобу
    const moderation = await PlatformModerationModel.addReport(platformId, {
      reporter_id: reporterId,
      reason,
      details
    });

    // Если много жалоб, автоматически приостанавливаем
    if (moderation.total_reports >= 10 && platform.status === 'active') {
      await PlatformModel.updateStatus(platformId, 'suspended');
      
      // Создаем задачу для срочной модерации
      await PlatformModerationModel.update(platformId, {
        moderation_priority: 'urgent',
        moderation_status: 'in_review'
      });
    }

    return {
      reported: true,
      totalReports: moderation.total_reports,
      actionTaken: moderation.total_reports >= 10 ? 'suspended' : null
    };
  }

  /**
   * Проверяет соответствие площадки политикам
   * @param {number} platformId - ID площадки
   * @returns {Promise<Object>} Результат проверки
   */
  static async checkCompliance(platformId) {
    const platform = await PlatformModel.findById(platformId);
    const issues = [];
    const warnings = [];

    // Проверка верификации
    const verification = await PlatformVerificationModel.findByPlatformId(platformId);
    if (verification?.verification_status === 'expired') {
      issues.push({
        type: 'verification_expired',
        message: 'Platform verification has expired',
        severity: 'high'
      });
    }

    // Проверка контента
    const adFormats = await PlatformAdFormatsModel.findByPlatformId(platformId);
    if (adFormats?.prohibited_industries?.length > 5) {
      warnings.push({
        type: 'too_restrictive',
        message: 'Platform has many content restrictions',
        severity: 'medium'
      });
    }

    // Проверка производительности
    const performance = await PlatformPerformanceModel.findByPlatformId(platformId);
    if (performance?.quality_score < 3) {
      issues.push({
        type: 'low_quality',
        message: 'Platform quality score is below acceptable threshold',
        severity: 'medium'
      });
    }

    return {
      compliant: issues.length === 0,
      issues,
      warnings
    };
  }

  /**
   * Генерирует отчет модерации
   * @param {Object} options - Опции отчета
   * @returns {Promise<Object>} Отчет
   */
  static async generateModerationReport(options = {}) {
    const stats = await PlatformModerationModel.getStatistics();
    
    return {
      period: {
        start: options.startDate || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
        end: options.endDate || new Date()
      },
      statistics: stats,
      topIssues: [
        { issue: 'Incomplete profile', count: 0 },
        { issue: 'Suspicious activity', count: 0 },
        { issue: 'Content violations', count: 0 }
      ]
    };
  }
}

module.exports = PlatformModerationService;