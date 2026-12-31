const capacity = require('./capacity');
const resource = require('../../models/platform/resource');
const { bookingWindow } = require('../../models/platform/publicOffer');
const notifications = require('../notification/notificationService');
const { requireVerified } = require('../user/accountAccess');
const { database } = require('../../config/database');
/**
 * @file Основной сервис для работы с площадками
 * @module services/platform/platformService
 */

const PlatformModel = require('../../models/platform/platformModel');
const PlatformAudienceModel = require('../../models/platform/platformAudienceModel');
const PlatformPricingModel = require('../../models/platform/platformPricingModel');
const PlatformPerformanceModel = require('../../models/platform/platformPerformanceModel');
const PlatformModerationModel = require('../../models/platform/platformModerationModel');
const PlatformVerificationModel = require('../../models/platform/platformVerificationModel');
const PlatformAdFormatsModel = require('../../models/platform/platformAdFormatsModel');
const PlatformAvailabilityModel = require('../../models/platform/platformAvailabilityModel');

const platformValidationService = require('./platformValidationService');
const { AppError, ValidationError, NotFoundError, BusinessError } = require('../../utils/errors');
const logger = require('../../utils/logger');

class PlatformService {
  /**
   * Создает новую площадку со всеми связанными записями
   * @param {number} userId - ID пользователя
   * @param {Object} platformData - Данные площадки
   * @returns {Promise<Object>} Созданная площадка
   */
  static async createPlatform(userId, platformData) {
    // Валидация данных
    const validationResult = await platformValidationService.validatePlatformData(platformData);
    if (!validationResult.isValid) {
      throw new ValidationError('Invalid platform data', validationResult.errors);
    }
    return database.withTransaction(async () => this.insertDraft(userId, platformData));
  }

  static async insertDraft(userId, platformData) {
    // Serialize the per-owner count and insert, including concurrent submissions.
    await database.get('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
    // Проверка лимитов подписки
    const { count: platformCount } = await database.get(
      'SELECT count(*)::int AS count FROM platforms WHERE user_id = $1 AND deleted_at IS NULL', [userId]
    );
    const slots = capacity.summary(platformCount);

    if (!slots.platforms_remaining) {
      throw new BusinessError('Platform creation limit reached', {
        limit: slots.platforms_limit,
        current: slots.platforms_used
      });
    }

    // Создаем основную запись площадки
    const platform = await PlatformModel.create({
      user_id: userId,
      name: platformData.name,
      type: platformData.type,
      subtype: platformData.subtype,
      url: await resource.checkAddress(platformData.url, userId, null, platformData.claim),
      description: platformData.description,
      primary_category: platformData.primary_category,
      language: platformData.language || 'en',
      status: 'draft',
      visibility: 'public'
    });

    // Подготавливаем данные для связанных таблиц
    const audienceData = {
      audience_size: platformData.audience_size || 0
    };

    const pricingData = {
      pricing_model: platformData.pricing_model,
      currency: platformData.currency || 'USD',
      // Маппинг полей из frontend формата в формат БД
      price_cpm: platformData.pricing?.cpm || null,
      price_cpc: platformData.pricing?.cpc || null,
      price_cpa: platformData.pricing?.cpa || null,
      price_flat_daily: platformData.pricing?.flat_daily || null,
      price_flat_weekly: platformData.pricing?.flat_weekly || null,
      price_flat_monthly: platformData.pricing?.flat_monthly || null
    };
    // Создаем связанные записи
    await PlatformAudienceModel.create(platform.id, audienceData);
    await PlatformPricingModel.create(platform.id, pricingData);
    await PlatformPerformanceModel.create(platform.id);
    await PlatformModerationModel.create(platform.id);
    await PlatformVerificationModel.create(platform.id);
    await PlatformAdFormatsModel.create(platform.id, platformData.ad_formats || {});
    await PlatformAvailabilityModel.create(platform.id, platformData.availability || {});

    logger.info('Platform created', {
      platformId: platform.id,
      userId,
      type: platform.type
    });

    // Возвращаем полную информацию о площадке
    return await this.getPlatformById(platform.id, userId);
  }

  /**
   * Получает полную информацию о площадке
   * @param {number} platformId - ID площадки
   * @param {number} userId - ID пользователя (для проверки доступа)
   * @returns {Promise<Object>} Полные данные площадки
   */
  static async getPlatformById(platformId, userId = null) {
    const platform = await PlatformModel.findById(platformId);

    if (!platform || platform.deleted_at) {
      throw new NotFoundError('Platform not found');
    }

    // Проверка доступа (если указан userId)
    if (userId && platform.user_id !== userId) {
      throw new BusinessError('Access denied');
    }

    // Получаем все связанные данные
    const [audience, pricing, performance, moderation, verification, adFormats, availability] =
      await Promise.all([
        PlatformAudienceModel.findByPlatformId(platformId),
        PlatformPricingModel.findByPlatformId(platformId),
        PlatformPerformanceModel.findByPlatformId(platformId),
        PlatformModerationModel.findByPlatformId(platformId),
        PlatformVerificationModel.findByPlatformId(platformId),
        PlatformAdFormatsModel.findByPlatformId(platformId),
        PlatformAvailabilityModel.findByPlatformId(platformId)
      ]);

    return {
      ...platform,
      audience,
      pricing,
      performance,
      moderation,
      verification: verification && {
        verification_status: verification.verification_status,
        verification_level: verification.verification_level,
        ownership_verified: verification.ownership_verified,
        analytics_verified: verification.analytics_verified,
        audience_verified: verification.audience_verified,
        payment_verified: verification.payment_verified
      },
      ad_formats: adFormats,
      availability
    };
  }

  /**
 * Получает все площадки для админов/модераторов
 * @param {Object} filters - Фильтры поиска
 * @param {Object} options - Опции пагинации
 * @returns {Promise<Object>} Результаты с метаданными
 */
  static async getAllPlatformsForAdmin(filters = {}, options = {}) {
    const {
      search,
      type,
      status,
      pricing_model,
      verification_status,
      audience_min,
      audience_max,
      include_deleted = false
    } = filters;

    const {
      page = 1,
      limit = 20
    } = options;

    // Получаем площадки с расширенными фильтрами
    const result = await PlatformModel.findAllForAdmin({
      search,
      type,
      status,
      pricing_model,
      verification_status,
      audience_min,
      audience_max,
      include_deleted,
      page,
      limit
    });

    // Обогащаем данные информацией из связанных таблиц
    const enrichedPlatforms = await Promise.all(
      result.data.map(async (platform) => {
        const [audience, pricing, performance, verification, moderation] = await Promise.all([
          PlatformAudienceModel.findByPlatformId(platform.id),
          PlatformPricingModel.findByPlatformId(platform.id),
          PlatformPerformanceModel.findByPlatformId(platform.id),
          PlatformVerificationModel.findByPlatformId(platform.id),
          PlatformModerationModel.findByPlatformId(platform.id)
        ]);

        return {
          ...platform,
          // Базовая информация об аудитории
          audience_size: audience?.audience_size || 0,
          audience_verified: audience?.audience_verified || false,

          // Информация о ценах
          pricing_model: pricing?.pricing_model || null,
          currency: pricing?.currency || 'USD',
          price_range: pricing?.price_range || 'medium',

          // Метрики производительности
          quality_score: performance?.quality_score || 0,
          trust_score: performance?.trust_score || 0,
          rating: performance?.rating || 0,
          total_campaigns: performance?.total_campaigns || 0,
          total_revenue: performance?.total_revenue || 0,

          // Статус верификации
          verification_status: verification?.verification_status || 'unverified',
          verification_level: verification?.verification_level || 0,

          // Информация о модерации
          moderation_status: moderation?.moderation_status || 'pending',
          total_reports: moderation?.total_reports || 0,
          moderation_priority: moderation?.moderation_priority || 'normal'
        };
      })
    );

    // Получаем общую статистику
    const stats = await this.getAdminPlatformStatistics(filters);

    return {
      platforms: enrichedPlatforms,
      pagination: result.pagination,
      stats
    };
  }

  /**
   * Получает статистику площадок для админов
   * @param {Object} filters - Текущие фильтры
   * @returns {Promise<Object>} Статистика
   */
  static async getAdminPlatformStatistics(filters = {}) {
    const baseStats = await PlatformModel.getAdminStatistics(filters);

    return {
      total: baseStats.total || 0,
      by_status: baseStats.by_status || {},
      by_type: baseStats.by_type || {},
      by_verification: baseStats.by_verification || {},
      moderation: baseStats.moderation || {},
      totals: {
        total_audience: baseStats.total_audience || 0,
        total_revenue: baseStats.total_revenue || 0,
        verified_count: baseStats.verified_count || 0
      }
    };
  }

  /**
   * Обновляет площадку
   * @param {number} platformId - ID площадки
   * @param {number} userId - ID пользователя
   * @param {Object} updates - Обновления
   * @returns {Promise<Object>} Обновленная площадка
   */
  static async updatePlatform(platformId, userId, updates) {
    return database.withTransaction(() => this.saveChanges(platformId, userId, updates));
  }

  // Validate the combined tariff and calendar after both partial writes, before commit.
  static async checkBookingWindow(platformId) {
    const window = await database.get(`SELECT ${bookingWindow}
      FROM platform_pricing pp JOIN platform_availability av USING (platform_id)
      WHERE pp.platform_id = $1`, [platformId]);
    if (!window || window.required_days > window.maximum_days) {
      throw new ValidationError('The minimum duration rounded up to full billing periods exceeds the maximum.');
    }
  }

  static async updatePricing(platformId, userId, data) {
    return database.withTransaction(async () => {
      const row = await database.get(
        'SELECT user_id, status FROM platforms WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [platformId]);
      if (!row) throw new NotFoundError('Platform not found');
      if (row.user_id !== userId) throw new BusinessError('Access denied');
      if (row.status === 'pending_review') throw new AppError('Wait for review before changing the rates.', 409);
      await PlatformPricingModel.update(platformId, data);
      // A price-only change also invalidates an open listing removal confirmation.
      await database.run('UPDATE platforms SET updated_at=clock_timestamp() WHERE id=$1', [platformId]);
      await this.checkBookingWindow(platformId);
      return PlatformPricingModel.findByPlatformId(platformId);
    });
  }

  static async saveChanges(platformId, userId, updates) {
    const platform = await database.get(
      'SELECT * FROM platforms WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [platformId]
    );

    if (!platform) {
      throw new NotFoundError('Platform not found');
    }

    if (platform.user_id !== userId) {
      throw new BusinessError('Access denied');
    }

    if (!['draft', 'rejected'].includes(platform.status)) throw new BusinessError('Only drafts and rejected listings can be edited');
    if (updates.url && updates.url !== platform.url) {
      updates.url = await resource.checkAddress(updates.url, userId, platformId);
    }
    const changesResource = ['url', 'type'].some(key => updates[key] !== undefined && updates[key] !== platform[key]);
    if (changesResource && await database.get(`SELECT 1 FROM campaign_platforms b WHERE b.platform_id = $1
      AND ${resource.openBooking} LIMIT 1`, [platformId])) {
      throw new BusinessError('Complete or cancel outstanding bookings before changing this platform address or type');
    }
    if (updates.ad_formats && !Object.values(updates.ad_formats).some(Boolean)) {
      throw new ValidationError('Choose an ad format');
    }
    // Валидация обновлений
    const validationResult = await platformValidationService.validatePlatformUpdate(platform, updates);
    if (!validationResult.isValid) {
      throw new ValidationError('Invalid update data', validationResult.errors);
    }

    // Обновляем основную таблицу
    const platformUpdates = platform.status === 'rejected' ? { status: 'draft' } : {};
    const allowedFields = ['name', 'description', 'type', 'url', 'primary_category', 'language'];

    allowedFields.forEach(field => {
      if (updates[field] !== undefined) {
        platformUpdates[field] = updates[field];
      }
    });

    if (Object.keys(platformUpdates).length > 0) {
      await PlatformModel.update(platformId, platformUpdates);
    } else {
      // A child-table edit must also invalidate an open draft removal prompt.
      await database.run('UPDATE platforms SET updated_at=clock_timestamp() WHERE id=$1', [platformId]);
    }

    // Обновляем связанные таблицы

    // Обновление аудитории
    if (updates.audience_size !== undefined) {
      await PlatformAudienceModel.update(platformId, { audience_size: updates.audience_size });
    }

    // Обновление ценообразования
    if (updates.pricing_model || updates.currency || updates.pricing) {
      const pricingUpdates = { pricing_revision: updates.pricing_revision };

      if (updates.pricing_model) {
        pricingUpdates.pricing_model = updates.pricing_model;
      }

      if (updates.currency) {
        pricingUpdates.currency = updates.currency;
      }

      for (const [key, price] of Object.entries(updates.pricing || {})) {
        pricingUpdates['price_' + key] = price;
      }

      await PlatformPricingModel.update(platformId, pricingUpdates);
    }

    if (updates.ad_formats) {
      await PlatformAdFormatsModel.update(platformId, updates.ad_formats);
    }

    if (updates.availability) {
      await PlatformAvailabilityModel.update(platformId, updates.availability);
    }
    if (updates.availability || updates.pricing || updates.pricing_model) {
      await this.checkBookingWindow(platformId);
    }

    return await this.getPlatformById(platformId, userId);
  }

  /**
   * Публикует площадку
   * @param {number} platformId - ID площадки
   * @param {number} userId - ID пользователя
   * @returns {Promise<boolean>} Успешность операции
   */
  static async publishPlatform(platformId, userId) {
    const platform = await this.getPlatformById(platformId, userId);

    // Проверки перед публикацией
    if (platform.status !== 'draft') {
      throw new BusinessError('Only draft platforms can be published');
    }

    if (platform.moderation?.moderation_status !== 'approved') {
      throw new BusinessError('Platform must be approved before publishing');
    }

    // Проверка заполненности данных
    if (!platform.audience?.audience_size || platform.audience.audience_size === 0) {
      throw new BusinessError('Audience size must be specified');
    }

    if (!platform.pricing?.pricing_model) {
      throw new BusinessError('Pricing must be configured');
    }

    // Обновляем статус
    await database.withTransaction(async () => {
      await requireVerified(userId);
      await PlatformModel.updateStatus(platformId, 'active');
    });

    return true;
  }

  /** Управляет приёмом новых заказов без снятия действующих броней
   * @param {number} platformId - ID площадки
   * @param {number} userId - ID пользователя
   * @returns {Promise<boolean>} Успешность операции
   */
  static async changeIntake(platformId, userId, action) {
    return database.withTransaction(async () => {
      const row = await database.get(`SELECT id, name, access_lost FROM platforms
        WHERE id = $1 AND user_id = $2 AND status = 'active' AND deleted_at IS NULL FOR UPDATE`,
      [platformId, userId]);
      if (!row) throw new BusinessError('An active platform of your own is required');
      if (action === 'resume') {
        await requireVerified(userId);
        const proof = await database.get(`SELECT v.ownership_verified FROM current_platform_verification v
          JOIN platform_moderation m USING (platform_id) WHERE platform_id = $1
          AND m.moderation_status = 'approved'`, [platformId]);
        if (row.access_lost || !proof?.ownership_verified) throw new BusinessError('Verify ownership before resuming orders');
      }
      if (action === 'report_loss') {
        if (row.access_lost) throw new BusinessError('Loss already reported');
        await database.run('INSERT INTO platform_access_interruptions(platform_id) VALUES ($1)', [platformId]);
        await database.run(`UPDATE platform_verification SET verification_status = 'failed',
          ownership_verified = false, verification_code = NULL, challenge_id = NULL, expires_at = NULL,
          proof_submitted_at = NULL, proof_expires_at = NULL, verification_level = 0, renewal_method = NULL,
          proof_note = 'Request independent review once access is restored.' WHERE platform_id = $1`, [platformId]);
        const affected = await database.all(`SELECT b.id, c.user_id FROM campaign_platforms b
          JOIN campaigns c ON c.id = b.campaign_id WHERE b.platform_id = $1 AND ${resource.openBooking}`, [platformId]);
        for (const booking of affected) {
          await notifications.send(booking.user_id, 'platform_access_lost', 'Publisher reported loss of access',
            row.name + ' · Booking #' + booking.id + ' requires review.', 'bookings/' + booking.id);
        }
      }
      await database.run(`UPDATE platforms SET orders_paused = $2, access_lost = access_lost OR $3
        WHERE id = $1`, [platformId, action !== 'resume', action === 'report_loss']);
      return true;
    });
  }

  static async deletePlatform(platformId, userId, revision = null, status = 'draft') {
    return database.withTransaction(async () => {
      const row = await database.get(`SELECT id, status, updated_at::text AS revision FROM platforms
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL FOR UPDATE`, [platformId, userId]);
      if (!row) throw new NotFoundError('Platform not found');
      if (revision !== null && (row.status !== status || revision !== row.revision)) {
        if (status === 'active') throw new AppError('Listing changed. Refresh your platforms before retiring it.', 409);
        throw new BusinessError('Draft changed. Refresh your platforms before removing it.');
      }
      const open = await database.all(`SELECT b.id FROM campaign_platforms b WHERE b.platform_id = $1
        AND ${resource.openBooking} ORDER BY b.id`, [platformId]);
      if (open.length) {
        const ids = open.map(b => '#' + b.id).join(', ');
        throw new BusinessError('Resolve outstanding bookings ' + ids + ' before removing this platform.');
      }
      await PlatformModel.softDelete(platformId);
      return true;
    });
  }

  /** Получает список площадок пользователя
   * @param {number} userId - ID пользователя
   * @param {Object} options - Опции фильтрации
   * @returns {Promise<Object>} Список площадок с пагинацией
   */
  static async getUserPlatforms(userId, options = {}) {
    const result = await PlatformModel.findByUserId(userId, options);
    const stats = await PlatformModel.countByStatus(userId);
    return { platforms: result.data, pagination: result.pagination, stats, capacity: capacity.fromStats(stats) };
  }

  /** Поиск площадок
   * @param {Object} filters - Фильтры поиска
   * @param {Object} options - Опции
   * @returns {Promise<Object>} Результаты поиска
   */
  static async searchPlatforms(filters, options = {}) {
    const { data, pagination } = await PlatformModel.search(filters, options);
    await require('../campaign/reputation').attachPlatforms(data);
    return { platforms: data, pagination };
  }

  /** Клонирует площадку
   * @param {number} platformId - ID исходной площадки
   * @param {number} userId - ID пользователя
   * @param {Object} overrides - Поля для переопределения
   * @returns {Promise<Object>} Новая площадка
   */
  static async clonePlatform(platformId, userId, overrides = {}) {
    const originalPlatform = await this.getPlatformById(platformId, userId);

    // Подготавливаем данные для клонирования
    const cloneData = {
      name: overrides.name || `${originalPlatform.name} (Copy)`,
      type: originalPlatform.type,
      subtype: originalPlatform.subtype,
      url: overrides.url || originalPlatform.url,
      description: overrides.description || originalPlatform.description,
      primary_category: originalPlatform.primary_category,
      language: originalPlatform.language,
      audience: originalPlatform.audience,
      pricing: originalPlatform.pricing,
      ad_formats: originalPlatform.ad_formats,
      availability: originalPlatform.availability
    };

    return await this.createPlatform(userId, cloneData);
  }

  /** Получает статистику площадок пользователя
   * @param {number} userId - ID пользователя
   * @returns {Promise<Object>} Статистика
   */
  static async getUserPlatformStatistics(userId) {
    const platforms = await PlatformModel.findByUserId(userId, { limit: 1000 });

    let totalRevenue = 0;
    let totalImpressions = 0;
    let totalCampaigns = 0;
    let verifiedCount = 0;

    for (const platform of platforms.data) {
      const performance = await PlatformPerformanceModel.findByPlatformId(platform.id);
      if (performance) {
        totalRevenue += performance.total_revenue || 0;
        totalImpressions += performance.total_impressions || 0;
        totalCampaigns += performance.total_campaigns || 0;
      }

      const verification = await PlatformVerificationModel.findByPlatformId(platform.id);
      if (verification?.verification_status === 'verified') {
        verifiedCount++;
      }
    }

    return {
      total_platforms: platforms.data.length,
      verified_platforms: verifiedCount,
      total_revenue: totalRevenue,
      total_impressions: totalImpressions,
      total_campaigns: totalCampaigns,
      average_revenue_per_platform: platforms.data.length > 0 ?
        (totalRevenue / platforms.data.length).toFixed(2) : 0
    };
  }
}

module.exports = PlatformService;