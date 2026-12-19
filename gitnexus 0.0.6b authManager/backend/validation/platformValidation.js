// *project*\backend\validation\platformValidation.js

const Joi = require('joi');
const { formats } = require('../models/platform/publicOffer');
const { MODEL_LIMITS, STATUS, PLATFORM_TYPES, PRICING_MODELS, CURRENCIES, PAGINATION } = require('../constants');

/**
 * Схемы валидации для операций с площадками
 * @module validators/platformValidation
 */
const platformValidation = {
  /** Схема валидации для создания площадки
   * @type {import('joi').ObjectSchema}
   */
  createPlatform: Joi.object({
    // Основные поля
    name: Joi.string()
      .min(MODEL_LIMITS.PLATFORM.NAME_MIN)
      .max(MODEL_LIMITS.PLATFORM.NAME_MAX)
      .trim()
      .required()
      .messages({
        'string.min': 'Platform name must be at least 3 characters long',
        'string.max': 'Platform name cannot exceed 100 characters',
        'any.required': 'Platform name is required'
      }),

    type: Joi.string()
      .valid(...Object.values(PLATFORM_TYPES))
      .required()
      .messages({
        'any.required': 'Platform type is required',
        'any.only': 'Invalid platform type'
      }),

    subtype: Joi.string()
      .max(50)
      .allow(null, ''),

    url: Joi.string()
      .uri({ scheme: ['http', 'https'] })
      .required()
      .messages({
        'string.uri': 'Please provide a valid URL',
        'any.required': 'Platform URL is required'
      }),

    description: Joi.string()
      .max(MODEL_LIMITS.PLATFORM.DESCRIPTION_MAX)
      .allow('', null),

    primary_category: Joi.string()
      .max(50)
      .allow(null, ''),

    language: Joi.string()
      .length(2)
      .lowercase()
      .default('en')
      .messages({
        'string.length': 'Language code must be 2 characters (e.g., "en", "es")'
      }),

    // Аудитория на верхнем уровне
    audience_size: Joi.number()
      .integer()
      .min(0)
      .max(MODEL_LIMITS.PLATFORM.AUDIENCE_SIZE_MAX)
      .default(0)
      .messages({
        'number.min': 'Audience size cannot be negative',
        'number.max': 'Audience size exceeds maximum allowed value'
      }),

    // Модель ценообразования и валюта на верхнем уровне
    pricing_model: Joi.string()
      .valid(...Object.values(PRICING_MODELS))
      .required()
      .messages({
        'any.required': 'Pricing model is required',
        'any.only': 'Invalid pricing model'
      }),

    currency: Joi.string()
      .length(3)
      .uppercase()
      .valid(CURRENCIES.USD, CURRENCIES.EUR, CURRENCIES.RUB, CURRENCIES.GBP)
      .default(CURRENCIES.USD)
      .messages({
        'string.length': 'Currency code must be 3 characters',
        'any.only': 'Invalid currency code'
      }),

    // Объект с ценами
    pricing: Joi.object({
      cpm: Joi.number().min(0).precision(2),
      cpc: Joi.number().min(0).precision(2),
      cpa: Joi.number().min(0).precision(2),
      flat_daily: Joi.number().min(0).precision(2),
      flat_weekly: Joi.number().min(0).precision(2),
      flat_monthly: Joi.number().min(0).precision(2)
    }).default({})
      .when('pricing_model', {
        is: 'cpm',
        then: Joi.object({
          cpm: Joi.number().positive().required().messages({
            'any.required': 'CPM price is required for CPM pricing model',
            'number.positive': 'CPM price must be greater than 0'
          })
        }).unknown(true),
        otherwise: Joi.when('pricing_model', {
          is: 'cpc',
          then: Joi.object({
            cpc: Joi.number().positive().required().messages({
              'any.required': 'CPC price is required for CPC pricing model',
              'number.positive': 'CPC price must be greater than 0'
            })
          }).unknown(true),
          otherwise: Joi.when('pricing_model', {
            is: 'cpa',
            then: Joi.object({
              cpa: Joi.number().positive().required().messages({
                'any.required': 'CPA price is required for CPA pricing model',
                'number.positive': 'CPA price must be greater than 0'
              })
            }).unknown(true),
            otherwise: Joi.when('pricing_model', {
              is: 'flat_rate',
              then: Joi.object().or('flat_daily', 'flat_weekly', 'flat_monthly')
                .messages({
                  'object.missing': 'At least one flat rate price (daily, weekly, or monthly) is required'
                })
                .unknown(true),
              otherwise: Joi.when('pricing_model', {
                is: 'hybrid',
                then: Joi.object().or('cpm', 'cpc', 'cpa')
                  .messages({
                    'object.missing': 'At least one price metric is required for hybrid pricing model'
                  })
                  .unknown(true)
              })
            })
          })
        })
      }),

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
      advance_booking_days: Joi.number()
        .integer()
        .min(MODEL_LIMITS.PLATFORM.ADVANCE_BOOKING_DAYS_MIN)
        .max(MODEL_LIMITS.PLATFORM.ADVANCE_BOOKING_DAYS_MAX)
        .default(1),
      instant_booking_enabled: Joi.boolean().default(false),
      auto_approve_bookings: Joi.boolean().default(false)
    }).default({})
  }),

  /** Схема валидации для обновления площадки
   * @type {import('joi').ObjectSchema}
   */
  updatePlatform: Joi.object({
    // Основные поля
    name: Joi.string()
      .min(MODEL_LIMITS.PLATFORM.NAME_MIN)
      .max(MODEL_LIMITS.PLATFORM.NAME_MAX)
      .trim(),

    type: Joi.string()
      .valid(...Object.values(PLATFORM_TYPES)),

    subtype: Joi.string()
      .max(50)
      .allow(null, ''),

    url: Joi.string()
      .uri({ scheme: ['http', 'https'] }),

    description: Joi.string()
      .max(MODEL_LIMITS.PLATFORM.DESCRIPTION_MAX)
      .allow('', null),

    primary_category: Joi.string()
      .max(50)
      .allow(null, ''),

    language: Joi.string()
      .length(2)
      .lowercase(),

    // Аудитория
    audience_size: Joi.number()
      .integer()
      .min(0)
      .max(MODEL_LIMITS.PLATFORM.AUDIENCE_SIZE_MAX),

    // Ценообразование
    pricing_model: Joi.string()
      .valid(...Object.values(PRICING_MODELS)),

    currency: Joi.string()
      .length(3)
      .uppercase()
      .valid(CURRENCIES.USD, CURRENCIES.EUR, CURRENCIES.RUB, CURRENCIES.GBP),

    pricing: Joi.object({
      cpm: Joi.number().min(0).precision(2),
      cpc: Joi.number().min(0).precision(2),
      cpa: Joi.number().min(0).precision(2),
      flat_daily: Joi.number().min(0).precision(2),
      flat_weekly: Joi.number().min(0).precision(2),
      flat_monthly: Joi.number().min(0).precision(2)
    }),

    // Форматы рекламы
    ad_formats: Joi.object({
      supports_banner: Joi.boolean(),
      supports_native: Joi.boolean(),
      supports_video: Joi.boolean(),
      supports_carousel: Joi.boolean(),
      supports_stories: Joi.boolean(),
      supports_audio: Joi.boolean()
    }),

    // Доступность
    availability: Joi.object({
      availability_type: Joi.string()
        .valid('always', 'scheduled', 'seasonal'),
      advance_booking_days: Joi.number()
        .integer()
        .min(MODEL_LIMITS.PLATFORM.ADVANCE_BOOKING_DAYS_MIN)
        .max(MODEL_LIMITS.PLATFORM.ADVANCE_BOOKING_DAYS_MAX),
      instant_booking_enabled: Joi.boolean(),
      auto_approve_bookings: Joi.boolean()
    })
  }).min(1) // Хотя бы одно поле должно быть передано
    .custom((value, helpers) => {
      // Дополнительная валидация при изменении pricing_model
      if (value.pricing_model && value.pricing) {
        const requiredPriceFields = {
          'cpm': ['cpm'],
          'cpc': ['cpc'],
          'cpa': ['cpa'],
          'flat_rate': ['flat_daily', 'flat_weekly', 'flat_monthly'],
          'hybrid': ['cpm', 'cpc', 'cpa']
        };

        const required = requiredPriceFields[value.pricing_model];
        if (required) {
          const hasRequiredPrice = required.some(field =>
            value.pricing[field] !== undefined && value.pricing[field] > 0
          );

          if (!hasRequiredPrice && value.pricing_model !== 'flat_rate' && value.pricing_model !== 'hybrid') {
            return helpers.error('any.custom', {
              message: `Price for ${value.pricing_model.toUpperCase()} model is required`
            });
          }

          if (value.pricing_model === 'flat_rate' && !hasRequiredPrice) {
            return helpers.error('any.custom', {
              message: 'At least one flat rate price is required'
            });
          }

          if (value.pricing_model === 'hybrid' && !hasRequiredPrice) {
            return helpers.error('any.custom', {
              message: 'At least one price metric is required for hybrid model'
            });
          }
        }
      }

      return value;
    }),

  /**
   * Схема валидации для изменения статуса
   * @type {import('joi').ObjectSchema}
   */
  updateStatus: Joi.object({
    action: Joi.string()
      .valid('publish', 'pause', 'resume')
      .required()
      .messages({
        'any.required': 'Action is required',
        'any.only': 'Invalid action. Valid actions are: publish, pause, resume'
      })
  }),

  /** Схема валидации для модерации
   * @type {import('joi').ObjectSchema}
   */
  moderatePlatform: Joi.object({
    decision: Joi.string()
      .valid('approved', 'rejected', 'requires_changes')
      .required()
      .messages({
        'any.required': 'Moderation decision is required',
        'any.only': 'Invalid moderation decision'
      }),

    notes: Joi.string().trim()
      .max(MODEL_LIMITS.PLATFORM.NOTES_MAX_LENGTH || 500)
      .when('decision', {
        is: Joi.valid('rejected', 'requires_changes'),
        then: Joi.required().messages({
          'any.required': 'Notes are required when rejecting or requesting changes'
        }),
        otherwise: Joi.allow('', null)
      })
  }),

  /** Схема валидации для обновления верификации
   * @type {import('joi').ObjectSchema}
   */
  updateVerification: Joi.object({
    verification_status: Joi.string()
      .valid('unverified', 'pending', 'verified', 'failed', 'expired')
      .required()
      .messages({
        'any.required': 'Verification status is required',
        'any.only': 'Invalid verification status'
      })
  }),

  /**
   * Схема валидации для обновления метрик качества
   * @type {import('joi').ObjectSchema}
   */
  updateQuality: Joi.object({
    rating: Joi.number()
      .min(0)
      .max(5)
      .precision(2)
      .messages({
        'number.min': 'Rating must be at least 0',
        'number.max': 'Rating cannot exceed 5'
      }),

    quality_score: Joi.number()
      .min(0)
      .max(10)
      .precision(2)
      .messages({
        'number.min': 'Quality score must be at least 0',
        'number.max': 'Quality score cannot exceed 10'
      })
  }).or('rating', 'quality_score'), // Хотя бы одно поле должно быть передано

  /**
   * Схема валидации для query параметров получения площадок
   * @type {import('joi').ObjectSchema}
   */
  getPlatformsQuery: Joi.object({
    user_id: Joi.number().integer().positive(),
    type: Joi.alternatives().try(
      Joi.string().valid('website', 'telegram_channel', 'telegram_group', 'instagram',
        'youtube', 'tiktok', 'facebook', 'vk', 'email_newsletter',
        'mobile_app', 'podcast', 'other'),
      Joi.array().items(Joi.string().valid('website', 'telegram_channel', 'telegram_group',
        'instagram', 'youtube', 'tiktok', 'facebook', 'vk',
        'email_newsletter', 'mobile_app', 'podcast', 'other'))
    ),
    status: Joi.string().valid('draft', 'pending_review', 'active', 'paused', 'suspended', 'rejected', 'archived'),
    moderation_status: Joi.string().valid('pending', 'approved', 'rejected', 'requires_changes'),
    verification_status: Joi.string().valid('unverified', 'pending', 'verified', 'failed', 'expired'),
    pricing_model: Joi.string().valid('cpm', 'cpc', 'cpa', 'flat_rate', 'hybrid'),
    currency: Joi.string().length(3).uppercase(),
    audience_min: Joi.number().integer().min(0),
    audience_max: Joi.number().integer().positive(),
    price_max: Joi.number().positive(),
    search: Joi.string().max(100),
    sort: Joi.string().pattern(/^(name|created_at|updated_at|audience_size|rating|quality_score):(asc|desc)$/),
    page: Joi.number().integer().min(1).default(PAGINATION.DEFAULT_PAGE),
    limit: Joi.number().integer().min(1).max(PAGINATION.MAX_LIMIT).default(PAGINATION.DEFAULT_LIMIT)
  }),

  /**
   * Схема валидации для проверки URL
   * @type {import('joi').ObjectSchema}
   */
  checkUrl: Joi.object({
    url: Joi.string()
      .uri({ scheme: ['http', 'https'] })
      .required()
      .messages({
        'string.uri': 'Please provide a valid URL',
        'any.required': 'URL parameter is required'
      })
  }),

  /**
   * Схема валидации для получения топ площадок
   * @type {import('joi').ObjectSchema}
   */
  getTopPlatforms: Joi.object({
    criteria: Joi.string()
      .valid('rating', 'audience', 'quality', 'verified')
      .default('rating'),
    limit: Joi.number()
      .integer()
      .min(1)
      .max(PAGINATION.LIMITS.LARGE)
      .default(MODEL_LIMITS.PLATFORM.TOP_PLATFORMS_LIMIT)
  }),

  /**
   * Схема валидации для получения похожих площадок
   * @type {import('joi').ObjectSchema}
   */
  getSimilar: Joi.object({
    limit: Joi.number()
      .integer()
      .min(1)
      .max(PAGINATION.DEFAULT_LIMIT)
      .default(MODEL_LIMITS.PLATFORM.SIMILAR_PLATFORMS_LIMIT)
  }),

  /** Схема валидации для верификации
   * @type {import('joi').ObjectSchema}
   */
  platformId: Joi.object({ id: Joi.number().integer().positive().max(2147483647).required() }),
  verificationPage: Joi.object({ page: Joi.number().integer().positive().max(1000000).default(1) }),
  checkProof: Joi.object({ challenge_id: Joi.string().guid().required() }),
  reviewProof: Joi.object({
    challenge_id: Joi.string().guid().required(),
    decision: Joi.string().valid('approved', 'rejected').required(),
    code: Joi.string().trim().max(80).when('decision', { is: 'approved', then: Joi.required() }),
    notes: Joi.string().trim().max(500).when('decision', { is: 'rejected', then: Joi.required() })
  }),
  verify: Joi.object({
    method: Joi.string()
      .valid('dns_record', 'manual')
      .required()
      .messages({
        'any.required': 'Verification method is required',
        'any.only': 'Invalid verification method'
      })
  }),

  /** Схема валидации для жалоб
   * @type {import('joi').ObjectSchema}
   */
  report: Joi.object({
    reason: Joi.string()
      .valid('spam', 'fraud', 'inappropriate', 'copyright', 'misleading', 'other')
      .required()
      .messages({
        'any.required': 'Report reason is required',
        'any.only': 'Invalid report reason'
      }),

    details: Joi.string()
      .max(MODEL_LIMITS.PLATFORM.NOTES_MAX_LENGTH || 500)
      .required()
      .messages({
        'any.required': 'Report details are required',
        'string.max': 'Report details are too long'
      })
  }),

  /** Схема валидации для модерации (для модераторов)
   * @type {import('joi').ObjectSchema}
   */
  moderate: Joi.object({
    decision: Joi.string()
      .valid('approved', 'rejected', 'requires_changes')
      .required()
      .messages({
        'any.required': 'Decision is required',
        'any.only': 'Invalid decision'
      }),

    notes: Joi.string().trim()
      .max(MODEL_LIMITS.PLATFORM.NOTES_MAX_LENGTH || 500)
      .when('decision', {
        is: Joi.valid('rejected', 'requires_changes'),
        then: Joi.required().messages({
          'any.required': 'Notes are required for this decision'
        })
      })
  }),

  /** Схема валидации для query параметров получения всех площадок (админ)
   * @type {import('joi').ObjectSchema}
   */
  getAllPlatforms: Joi.object({
    page: Joi.number()
      .integer()
      .min(1)
      .default(PAGINATION.DEFAULT_PAGE),

    limit: Joi.number()
      .integer()
      .min(0)
      .max(PAGINATION.MAX_LIMIT)
      .default(PAGINATION.DEFAULT_LIMIT),

    search: Joi.string()
      .max(100)
      .allow(''),

    type: Joi.string()
      .valid(...Object.values(PLATFORM_TYPES))
      .allow(''),

    status: Joi.string()
      .valid(...Object.values(STATUS.PLATFORM))
      .allow(''),

    pricing_model: Joi.string()
      .valid(...Object.values(PRICING_MODELS))
      .allow(''),

    verification_status: Joi.string()
      .valid(...Object.values(STATUS.VERIFICATION))
      .allow(''),

    audience_min: Joi.number()
      .integer()
      .min(0),

    audience_max: Joi.number()
      .integer()
      .min(0)
      .when('audience_min', {
        is: Joi.exist(),
        then: Joi.number().greater(Joi.ref('audience_min')).messages({
          'number.greater': 'Maximum audience must be greater than minimum'
        })
      }),

    include_deleted: Joi.boolean()
      .default(false)
  }),

  /** Схема валидации для получения площадок пользователя
   * @type {import('joi').ObjectSchema}
   */
  getUserPlatforms: Joi.object({
    page: Joi.number()
      .integer()
      .min(1)
      .default(PAGINATION.DEFAULT_PAGE),

    limit: Joi.number()
      .integer()
      .min(1)
      .max(PAGINATION.MAX_LIMIT)
      .default(PAGINATION.DEFAULT_LIMIT),

    status: Joi.string()
      .valid(...Object.values(STATUS.PLATFORM))
      .allow(null),

    type: Joi.string()
      .valid(...Object.values(PLATFORM_TYPES))
      .allow(null),

    search: Joi.string()
      .max(100)
      .allow(null)
  }),

  /** Схема валидации для поиска площадок
   * @type {import('joi').ObjectSchema}
   */
  searchPlatforms: Joi.object({
    q: Joi.string().trim().empty('').max(120),
    type: Joi.string().empty('').valid(...Object.values(PLATFORM_TYPES)),
    category: Joi.string().trim().empty('').max(50),
    minAudience: Joi.number().empty('').integer().min(0).max(2147483647),
    maxAudience: Joi.number().empty('').integer().min(0).max(2147483647),
    priceRange: Joi.string().empty('').valid('low', 'medium', 'high', 'premium'),
    model: Joi.string().empty('').valid(...Object.values(PRICING_MODELS)),
    currency: Joi.string().empty('').valid('USD', 'EUR', 'GBP', 'RUB'),
    maxPrice: Joi.number().empty('').positive().max(99999999.99),
    format: Joi.string().empty('').valid(...formats),
    verificationStatus: Joi.string().empty('').valid(...Object.values(STATUS.VERIFICATION)),
    language: Joi.string().empty('').length(2),
    ids: Joi.string().pattern(/^[1-9]\d{0,9}(,[1-9]\d{0,9}){0,19}$/).custom((value, helpers) => {
      const ids = value.split(',').map(Number);
      return ids.some(id => id > 2147483647) ? helpers.error('any.invalid') : ids;
    }),
    page: Joi.number().integer().min(1).max(1000000).default(PAGINATION.DEFAULT_PAGE),
    limit: Joi.number().integer().min(1).max(PAGINATION.MAX_LIMIT).default(PAGINATION.DEFAULT_LIMIT),
    orderBy: Joi.string().valid('quality_score', 'created_at', 'name', 'updated_at', 'published_at', 'price', 'audience_size').default('quality_score'),
    orderDir: Joi.string().valid('ASC', 'DESC').default('DESC')
  }).custom((values, helpers) => values.minAudience > values.maxAudience
    ? helpers.message({ custom: 'Maximum audience must be at least the minimum audience' })
    : values)
};

module.exports = platformValidation;