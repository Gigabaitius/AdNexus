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
const { ValidationError, NotFoundError, BusinessError } = require('../../utils/errors');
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
    console.log(`platformService.js createPlatform VALIDATION COMPLETE`); //DEBUG
    console.log(`platformService.js createPlatform pricingData:`, platformData); //DEBUG
    // Проверка лимитов подписки
    const platformCount = await PlatformModel.count({ user_id: userId, deleted_at: null });
    const subscriptionCheck = await this.checkSubscriptionLimits(userId, platformCount);

    if (!subscriptionCheck.canCreate) {
      throw new BusinessError('Platform creation limit reached', {
        limit: subscriptionCheck.limit,
        current: platformCount
      });
    }

    // Используем транзакцию для атомарности операции
    return await PlatformModel.transaction(async () => {
      // Создаем основную запись площадки
      const platform = await PlatformModel.create({
        user_id: userId,
        name: platformData.name,
        type: platformData.type,
        subtype: platformData.subtype,
        url: platformData.url,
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
      console.log(`platformService.js createPlatform pricingData:`, pricingData);
      // Создаем связанные записи
      await Promise.all([
        PlatformAudienceModel.create(platform.id, audienceData),
        PlatformPricingModel.create(platform.id, pricingData),
        PlatformPerformanceModel.create(platform.id),
        PlatformModerationModel.create(platform.id),
        PlatformVerificationModel.create(platform.id),
        PlatformAdFormatsModel.create(platform.id, platformData.ad_formats || {}),
        PlatformAvailabilityModel.create(platform.id, platformData.availability || {})
      ]);

      logger.info('Platform created', {
        platformId: platform.id,
        userId,
        type: platform.type
      });

      // Возвращаем полную информацию о площадке
      return await this.getPlatformById(platform.id, userId);
    });
  }

  /**
   * Получает полную информацию о площадке
   * @param {number} platformId - ID площадки
   * @param {number} userId - ID пользователя (для проверки доступа)
   * @returns {Promise<Object>} Полные данные площадки
   */
  static async getPlatformById(platformId, userId = null) {
    const platform = await PlatformModel.findById(platformId);

    if (!platform) {
      throw new NotFoundError('Platform not found');
    }

    // Проверка доступа (если указан userId)
    if (userId && platform.user_id !== userId && platform.visibility === 'private') {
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
      verification,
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
    const platform = await PlatformModel.findById(platformId);

    if (!platform) {
      throw new NotFoundError('Platform not found');
    }

    if (platform.user_id !== userId) {
      throw new BusinessError('Access denied');
    }

    // Валидация обновлений
    const validationResult = await platformValidationService.validatePlatformUpdate(platform, updates);
    if (!validationResult.isValid) {
      throw new ValidationError('Invalid update data', validationResult.errors);
    }

    // Обновляем основную таблицу
    const platformUpdates = {};
    const allowedFields = ['name', 'description', 'type', 'url', 'primary_category', 'language'];

    allowedFields.forEach(field => {
      if (updates[field] !== undefined) {
        platformUpdates[field] = updates[field];
      }
    });

    if (Object.keys(platformUpdates).length > 0) {
      await PlatformModel.update(platformId, platformUpdates);
    }

    // Обновляем связанные таблицы
    const updatePromises = [];

    // Обновление аудитории
    if (updates.audience_size !== undefined) {
      updatePromises.push(
        PlatformAudienceModel.update(platformId, {
          audience_size: updates.audience_size
        })
      );
    }

    // Обновление ценообразования
    if (updates.pricing_model || updates.currency || updates.pricing) {
      const pricingUpdates = {};

      if (updates.pricing_model) {
        pricingUpdates.pricing_model = updates.pricing_model;
      }

      if (updates.currency) {
        pricingUpdates.currency = updates.currency;
      }

      // Маппинг полей pricing
      if (updates.pricing) {
        if (updates.pricing.cpm !== undefined) {
          pricingUpdates.price_cpm = updates.pricing.cpm;
        }
        if (updates.pricing.cpc !== undefined) {
          pricingUpdates.price_cpc = updates.pricing.cpc;
        }
        if (updates.pricing.cpa !== undefined) {
          pricingUpdates.price_cpa = updates.pricing.cpa;
        }
        if (updates.pricing.flat_daily !== undefined) {
          pricingUpdates.price_flat_daily = updates.pricing.flat_daily;
        }
        if (updates.pricing.flat_weekly !== undefined) {
          pricingUpdates.price_flat_weekly = updates.pricing.flat_weekly;
        }
        if (updates.pricing.flat_monthly !== undefined) {
          pricingUpdates.price_flat_monthly = updates.pricing.flat_monthly;
        }
      }

      updatePromises.push(PlatformPricingModel.update(platformId, pricingUpdates));
    }

    if (updates.ad_formats) {
      updatePromises.push(PlatformAdFormatsModel.update(platformId, updates.ad_formats));
    }

    if (updates.availability) {
      updatePromises.push(PlatformAvailabilityModel.update(platformId, updates.availability));
    }

    await Promise.all(updatePromises);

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
    await PlatformModel.updateStatus(platformId, 'active');

    return true;
  }

  /** Приостанавливает площадку
   * @param {number} platformId - ID площадки
   * @param {number} userId - ID пользователя
   * @returns {Promise<boolean>} Успешность операции
   */
  static async pausePlatform(platformId, userId) {
    const platform = await this.getPlatformById(platformId, userId);

    if (platform.status !== 'active') {
      throw new BusinessError('Only active platforms can be paused');
    }

    await PlatformModel.updateStatus(platformId, 'paused');

    return true;
  }

  /** Возобновляет площадку
   * @param {number} platformId - ID площадки
   * @param {number} userId - ID пользователя
   * @returns {Promise<boolean>} Успешность операции
   */
  static async resumePlatform(platformId, userId) {
    const platform = await this.getPlatformById(platformId, userId);

    if (platform.status !== 'paused') {
      throw new BusinessError('Only paused platforms can be resumed');
    }

    await PlatformModel.updateStatus(platformId, 'active');

    return true;
  }

  /** Удаляет площадку (мягкое удаление)
   * @param {number} platformId - ID площадки
   * @param {number} userId - ID пользователя
   * @returns {Promise<boolean>} Успешность операции
   */
  static async deletePlatform(platformId, userId) {
    const platform = await this.getPlatformById(platformId, userId);

    // Активные площадки с активными кампаниями нельзя удалять
    if (platform.status === 'active' && platform.performance?.active_campaigns_count > 0) {
      throw new BusinessError('Cannot delete platform with active campaigns');
    }

    await PlatformModel.softDelete(platformId);
    return true;
  }



  /** Получает список площадок пользователя
   * @param {number} userId - ID пользователя
   * @param {Object} options - Опции фильтрации
   * @returns {Promise<Object>} Список площадок с пагинацией
   */
  static async getUserPlatforms(userId, options = {}) {
    const {
      page = 1,
      limit = 20,
      status = null,
      type = null,
      search = null
    } = options;

    // Получаем площадки
    const result = await PlatformModel.findByUserId(userId, {
      status,
      search,
      page,
      limit
    });

    // Обогащаем данные базовыми метриками
    const enrichedPlatforms = await Promise.all(
      result.data.map(async (platform) => {
        const [audience, performance, verification] = await Promise.all([
          PlatformAudienceModel.findByPlatformId(platform.id),
          PlatformPerformanceModel.findByPlatformId(platform.id),
          PlatformVerificationModel.findByPlatformId(platform.id)
        ]);

        return {
          ...platform,
          metrics: {
            audience_size: audience?.audience_size || 0,
            engagement_rate: audience?.engagement_rate || 0,
            quality_score: performance?.quality_score || 0,
            active_campaigns: performance?.active_campaigns_count || 0,
            rating: performance?.rating || 0
          },
          is_verified: verification?.verification_status === 'verified'
        };
      })
    );

    // Получаем статистику
    const stats = await PlatformModel.countByStatus(userId);

    return {
      platforms: enrichedPlatforms,
      pagination: result.pagination,
      stats
    };
  }

  /** Поиск площадок
   * @param {Object} filters - Фильтры поиска
   * @param {Object} options - Опции
   * @returns {Promise<Object>} Результаты поиска
   */
  static async searchPlatforms(filters, options = {}) {
    const result = await PlatformModel.search(filters, options);

    // Обогащаем данные
    const enrichedPlatforms = await Promise.all(
      result.data.map(async (platform) => {
        const [audience, pricing, performance] = await Promise.all([
          PlatformAudienceModel.findByPlatformId(platform.id),
          PlatformPricingModel.findByPlatformId(platform.id),
          PlatformPerformanceModel.findByPlatformId(platform.id)
        ]);

        return {
          ...platform,
          audience: {
            size: audience?.audience_size || 0,
            demographics: {
              age: audience?.demographics_age || {},
              gender: audience?.demographics_gender || {},
              location: audience?.demographics_location || {}
            }
          },
          pricing: {
            model: pricing?.pricing_model,
            currency: pricing?.currency,
            cpm: pricing?.price_cpm,
            cpc: pricing?.price_cpc,
            range: pricing?.price_range
          },
          metrics: {
            quality_score: performance?.quality_score || 0,
            trust_score: performance?.trust_score || 0,
            rating: performance?.rating || 0,
            reviews_count: performance?.total_reviews || 0
          }
        };
      })
    );

    return {
      platforms: enrichedPlatforms,
      pagination: result.pagination
    };
  }

  /** Проверяет лимиты подписки
   * @private
   * @param {number} userId - ID пользователя
   * @param {number} currentCount - Текущее количество площадок
   * @returns {Promise<Object>} Результат проверки
   */
  static async checkSubscriptionLimits(userId, currentCount) {
    // В реальном приложении здесь была бы проверка подписки
    const limits = {
      free: 3,
      standard: 20,
      premium: -1 // unlimited
    };

    const subscription = 'free'; // Заглушка
    const limit = limits[subscription];

    return {
      canCreate: limit === -1 || currentCount < limit,
      limit,
      current: currentCount
    };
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