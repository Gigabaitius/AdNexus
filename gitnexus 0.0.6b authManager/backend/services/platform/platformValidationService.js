/**
 * @file Сервис валидации данных площадок
 * @module services/platform/platformValidationService
 */

const Joi = require('joi');
const { ValidationError } = require('../../utils/errors');

class PlatformValidationService {
  /**
   * Схема валидации для создания площадки
   */
  static platformCreateSchema = Joi.object({
    // Основная информация
    name: Joi.string()
      .min(3)
      .max(100)
      .trim()
      .required()
      .messages({
        'string.min': 'Platform name must be at least 3 characters',
        'string.max': 'Platform name cannot exceed 100 characters',
        'any.required': 'Platform name is required'
      }),

    type: Joi.string()
      .valid(
        'website', 'telegram_channel', 'telegram_group', 'instagram',
        'youtube', 'tiktok', 'facebook', 'vk', 'email_newsletter',
        'mobile_app', 'podcast', 'other'
      )
      .required()
      .messages({
        'any.only': 'Invalid platform type',
        'any.required': 'Platform type is required'
      }),

    subtype: Joi.string()
      .max(50)
      .allow(null, ''),

    url: Joi.string()
      .uri()
      .required()
      .messages({
        'string.uri': 'Invalid URL format',
        'any.required': 'Platform URL is required'
      }),

    description: Joi.string()
      .max(1000)
      .allow('', null),

    primary_category: Joi.string()
      .max(50)
      .allow(null, ''),

    language: Joi.string()
      .length(2)
      .default('en'),

    // Аудитория на верхнем уровне
    audience_size: Joi.number()
      .integer()
      .min(0)
      .default(0),

    // Ценообразование на верхнем уровне
    pricing_model: Joi.string()
      .valid('cpm', 'cpc', 'cpa', 'flat_rate', 'hybrid')
      .required()
      .messages({
        'any.required': 'Pricing model is required'
      }),

    currency: Joi.string()
      .length(3)
      .uppercase()
      .default('USD'),

    // Объект с ценами
    pricing: Joi.object({
      cpm: Joi.number().min(0).precision(2),
      cpc: Joi.number().min(0).precision(2),
      cpa: Joi.number().min(0).precision(2),
      flat_daily: Joi.number().min(0).precision(2),
      flat_weekly: Joi.number().min(0).precision(2),
      flat_monthly: Joi.number().min(0).precision(2)
    }).default({}),

    // Форматы рекламы (опционально)
    ad_formats: Joi.object({
      supports_banner: Joi.boolean().default(false),
      supports_native: Joi.boolean().default(false),
      supports_video: Joi.boolean().default(false),
      supports_carousel: Joi.boolean().default(false),
      supports_stories: Joi.boolean().default(false),
      supports_audio: Joi.boolean().default(false)
    }).default({}),

    // Доступность (опционально)
    availability: Joi.object({
      availability_type: Joi.string()
        .valid('always', 'scheduled', 'seasonal')
        .default('always'),
      instant_booking_enabled: Joi.boolean().default(false)
    }).default({})
  });

  /**
   * Валидирует данные для создания площадки
   * @param {Object} platformData - Данные площадки
   * @returns {Promise<Object>} Результат валидации
   */
  static async validatePlatformData(platformData) {
    console.log(`platformValidationService.js createPlatform BEGIN`); //DEBUG
    try {
      const validated = await this.platformCreateSchema.validateAsync(platformData, {
        abortEarly: false,
        stripUnknown: true
      });
      
      // Дополнительная бизнес-валидация
      const businessErrors = await this.validateBusinessRules(validated);

      if (businessErrors.length > 0) {
        return {
          isValid: false,
          errors: businessErrors,
          data: validated
        };
      }

      return {
        isValid: true,
        errors: [],
        data: validated
      };
    } catch (error) {
      if (error.isJoi) {
        return {
          isValid: false,
          errors: error.details.map(detail => ({
            field: detail.path.join('.'),
            message: detail.message
          })),
          data: null
        };
      }
      throw error;
    }
  }

  /**
   * Валидирует обновление площадки
   * @param {Object} currentPlatform - Текущие данные площадки
   * @param {Object} updates - Обновления
   * @returns {Promise<Object>} Результат валидации
   */
  static async validatePlatformUpdate(currentPlatform, updates) {
    const errors = [];

    // Нельзя изменять некоторые поля активной площадки
    if (currentPlatform.status === 'active') {
      const restrictedFields = ['type', 'url'];
      const attemptedChanges = Object.keys(updates.platform || {})
        .filter(field => restrictedFields.includes(field));

      if (attemptedChanges.length > 0) {
        errors.push({
          field: attemptedChanges.join(', '),
          message: 'Cannot modify these fields for active platform'
        });
      }
    }

    // Валидация изменения цен
    if (updates.pricing) {
      const activeCampaigns = currentPlatform.performance?.active_campaigns_count || 0;
      if (activeCampaigns > 0 && updates.pricing.pricing_model) {
        errors.push({
          field: 'pricing_model',
          message: 'Cannot change pricing model while campaigns are active'
        });
      }
    }

    return {
      isValid: errors.length === 0,
      errors
    };
  }

  /**
   * Валидирует бизнес-правила
   * @param {Object} platformData - Данные площадки
   * @returns {Promise<Array>} Массив ошибок
   */
  static async validateBusinessRules(platformData) {
    const errors = [];

    // Проверка минимальной аудитории для определенных типов
    if (platformData.audience?.audience_size < 100 &&
      platformData.pricing?.pricing_model !== 'request_only') {
      errors.push({
        field: 'audience.audience_size',
        message: 'Minimum audience size is 100 for public platforms'
      });
    }

    // Проверка согласованности цен
    if (platformData.pricing) {
      const { pricing_model, price_flat_daily, price_flat_weekly, price_flat_monthly } = platformData.pricing;

      if (pricing_model === 'flat_rate') {
        const hasAnyPrice = price_flat_daily || price_flat_weekly || price_flat_monthly;
        if (!hasAnyPrice) {
          errors.push({
            field: 'pricing',
            message: 'At least one flat rate price must be specified'
          });
        }

        // Проверка логичности цен
        if (price_flat_weekly && price_flat_daily && price_flat_weekly > price_flat_daily * 7) {
          errors.push({
            field: 'pricing.price_flat_weekly',
            message: 'Weekly price should offer discount compared to daily rate'
          });
        }
      }
    }

    // Проверка форматов рекламы
    if (platformData.ad_formats) {
      const supportedFormats = Object.entries(platformData.ad_formats)
        .filter(([key, value]) => key.startsWith('supports_') && value === true);

      if (supportedFormats.length === 0) {
        errors.push({
          field: 'ad_formats',
          message: 'At least one ad format must be supported'
        });
      }
    }

    return errors;
  }

  /**
   * Валидирует URL площадки
   * @param {string} url - URL для проверки
   * @param {string} type - Тип площадки
   * @returns {Object} Результат валидации
   */
  static validatePlatformUrl(url, type) {
    try {
      const urlObj = new URL(url);

      // Проверка соответствия типу
      const urlPatterns = {
        website: /^https?:\/\//,
        telegram_channel: /^https?:\/\/(t\.me|telegram\.me)\//,
        instagram: /^https?:\/\/(www\.)?instagram\.com\//,
        youtube: /^https?:\/\/(www\.)?(youtube\.com|youtu\.be)\//,
        tiktok: /^https?:\/\/(www\.)?tiktok\.com\//,
        facebook: /^https?:\/\/(www\.)?facebook\.com\//,
        vk: /^https?:\/\/vk\.com\//
      };

      const pattern = urlPatterns[type];
      if (pattern && !pattern.test(url)) {
        return {
          isValid: false,
          error: `URL does not match expected pattern for ${type}`
        };
      }

      return { isValid: true };
    } catch (error) {
      return {
        isValid: false,
        error: 'Invalid URL format'
      };
    }
  }
}

module.exports = PlatformValidationService;