/**
 * @file Сервис модерации площадок
 * @module services/platform/platformModerationService
 */

const PlatformModel = require('../../models/platform/platformModel');
const PlatformModerationModel = require('../../models/platform/platformModerationModel');
const PlatformVerificationModel = require('../../models/platform/platformVerificationModel');
const NotificationService = require('../notification/notificationService');
const { BusinessError, NotFoundError } = require('../../utils/errors');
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
  static async submitForModeration(platformId) {
    const platform = await PlatformModel.findById(platformId);
    
    if (!platform) {
      throw new NotFoundError('Platform not found');
    }

    if (platform.status !== 'draft') {
      throw new BusinessError('Only draft platforms can be submitted for moderation');
    }

    // Выполняем автоматические проверки
    const autoCheckResult = await this.performAutomaticChecks(platformId);

    if (autoCheckResult.status === 'rejected') {
      // Автоматически отклоняем
      await PlatformModerationModel.updateStatus(
        platformId,
        'rejected',
        null,
        autoCheckResult.reasons.join('; ')
      );

      return {
        status: 'rejected',
        automatic: true,
        reasons: autoCheckResult.reasons
      };
    }

    // Обновляем статус на pending_review
    await PlatformModel.updateStatus(platformId, 'pending_review');
    await PlatformModerationModel.updateStatus(platformId, 'pending', null);

    // Устанавливаем приоритет модерации
    if (autoCheckResult.warnings.length > 0 || autoCheckResult.requiresManualReview) {
      await PlatformModerationModel.update(platformId, {
        moderation_priority: 'high',
        moderation_notes: `Auto-check warnings: ${autoCheckResult.warnings.join('; ')}`
      });
    }

    logger.info('Platform submitted for moderation', {
      platformId,
      warnings: autoCheckResult.warnings
    });

    return {
      status: 'pending',
      automatic: false,
      warnings: autoCheckResult.warnings
    };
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
   */
  static async moderatePlatform(platformId, moderatorId, decision, notes = null) {
    const platform = await PlatformModel.findById(platformId);
    
    if (!platform) {
      throw new NotFoundError('Platform not found');
    }

    const moderation = await PlatformModerationModel.findByPlatformId(platformId);
    if (!moderation || moderation.moderation_status !== 'pending') {
      throw new BusinessError('Platform is not pending moderation');
    }

    // Обновляем статус модерации
    await PlatformModerationModel.updateStatus(platformId, decision, moderatorId, notes);

    // Обновляем основной статус площадки
    if (decision === 'approved') {
      await PlatformModel.updateStatus(platformId, 'active');
      // Автоматически подтверждаем базовую верификацию
      await PlatformVerificationModel.verifyOwnership(platformId, true);
    } else if (decision === 'rejected') {
      await PlatformModel.updateStatus(platformId, 'rejected');
    }

    // Отправляем уведомление владельцу
    await NotificationService.sendPlatformModerationResult(
      platform.user_id,
      platformId,
      decision,
      notes
    );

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