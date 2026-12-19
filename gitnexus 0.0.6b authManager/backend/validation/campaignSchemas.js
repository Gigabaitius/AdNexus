/**
 * *project*\backend/validation/campaignSchemas.js
 * Схемы валидации для кампаний
 */

const Joi = require('joi');
const { MODEL_LIMITS, STATUS, CURRENCIES, CAMPAIGN_OBJECTIVES } = require('../constants');

// Кастомные валидаторы
const customValidators = {
  // Валидатор URL
  url: (value, helpers) => {
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol)) {
        return helpers.error('any.invalid');
      }
      return value;
    } catch {
      return helpers.error('any.invalid');
    }
  },

  // Валидатор JSON
  jsonString: (value, helpers) => {
    try {
      JSON.parse(value);
      return value;
    } catch {
      return helpers.error('any.invalid');
    }
  },

  // Валидатор даты в будущем
  futureDate: (value, helpers) => {
    const date = new Date(value);
    if (date <= new Date()) {
      return helpers.error('any.invalid');
    }
    return value;
  }
};

// Схема создания кампании
const campaignCreateSchema = Joi.object({
  // Основная информация
  title: Joi.string()
    .min(MODEL_LIMITS.CAMPAIGN.TITLE_MIN)
    .max(MODEL_LIMITS.CAMPAIGN.TITLE_MAX)
    .trim()
    .required()
    .messages({
      'string.min': 'Campaign title must be at least 3 characters',
      'string.max': 'Campaign title cannot exceed 100 characters',
      'any.required': 'Campaign title is required'
    }),

  description: Joi.string()
    .max(MODEL_LIMITS.CAMPAIGN.DESCRIPTION_MAX)
    .trim()
    .allow('', null)
    .messages({
      'string.max': 'Description cannot exceed 1000 characters'
    }),

  objective: Joi.string()
    .valid(...Object.values(CAMPAIGN_OBJECTIVES))
    .required()
    .messages({
      'any.only': 'Invalid campaign objective',
      'any.required': 'Campaign objective is required'
    }),

  // Бюджет
  budget_total: Joi.number()
    .min(MODEL_LIMITS.CAMPAIGN.BUDGET_MIN)
    .max(MODEL_LIMITS.CAMPAIGN.BUDGET_MAX)
    .precision(2)
    .required()
    .messages({
      'number.min': 'Minimum campaign budget is $10',
      'number.max': 'Maximum campaign budget is $1,000,000',
      'any.required': 'Total budget is required'
    }),

  budget_daily: Joi.number()
    .min(MODEL_LIMITS.CAMPAIGN.DAILY_BUDGET_MIN)
    .max(Joi.ref('budget_total'))
    .precision(2)
    .allow(null)
    .messages({
      'number.min': 'Minimum daily budget is $1',
      'number.max': 'Daily budget cannot exceed total budget'
    }),

  currency: Joi.string()
    .valid(...Object.values(CURRENCIES))
    .default(CURRENCIES.USD),

  // Даты
  start_date: Joi.date()
    .iso()
    .min('now')  // Используем встроенный метод Joi
    .optional()
    .messages({
      'date.base': 'Invalid start date format',
      'date.min': 'Start date must be today or in the future',
      'any.required': 'Start date is required'
    }),

  end_date: Joi.date()
    .iso()
    .greater(Joi.ref('start_date'))
    .optional()
    .messages({
      'date.greater': 'End date must be after start date',
      'any.required': 'End date is required'
    }),

  // Вложенные объекты
  targeting: Joi.object({
    tags: Joi.array()
      .items(Joi.string().trim().min(MODEL_LIMITS.CAMPAIGN.TAG_LENGTH_MIN).max(MODEL_LIMITS.CAMPAIGN.TAG_LENGTH_MAX))
      .max(MODEL_LIMITS.CAMPAIGN.TAGS_MAX)
      .default([])
      .messages({
        'array.max': 'Maximum 20 tags allowed'
      }),

    primary_tag: Joi.string()
      .trim()
      .min(MODEL_LIMITS.CAMPAIGN.TAG_LENGTH_MIN)
      .max(MODEL_LIMITS.CAMPAIGN.TAG_LENGTH_MAX)
      .allow(null),

    target_gender: Joi.string()
      .valid('all', 'male', 'female', 'other')
      .default('all'),

    target_age_range: Joi.object({
      min: Joi.number().min(13).max(100),
      max: Joi.number().min(Joi.ref('min')).max(100)
    }).default({}),

    target_locations: Joi.array()
      .items(Joi.string().trim())
      .max(MODEL_LIMITS.CAMPAIGN.LOCATIONS_MAX)
      .default([]),

    language_targeting: Joi.array()
      .items(Joi.string().length(2))
      .max(MODEL_LIMITS.CAMPAIGN.LANGUAGES_MAX)
      .default([])
  }),

  creatives: Joi.object({
    creative_assets: Joi.array()
      .items(Joi.object({
        type: Joi.string()
          .valid('image', 'video', 'carousel', 'text')
          .required(),

        url: Joi.string()
          .custom(customValidators.url)
          .when('type', {
            is: Joi.valid('image', 'video'),
            then: Joi.required()
          }),

        text: Joi.object({
          headline: Joi.string().max(MODEL_LIMITS.CAMPAIGN.TITLE_MAX).required(),
          body: Joi.string().max(500).required(), // TODO: добавить в константы
          cta: Joi.string().max(30) // TODO: добавить в константы
        }).when('type', {
          is: 'text',
          then: Joi.required()
        }),

        dimensions: Joi.object({
          width: Joi.number().positive().required(),
          height: Joi.number().positive().required()
        }),

        file_size: Joi.number().max(MODEL_LIMITS.CAMPAIGN.CREATIVE_FILE_SIZE_MAX),
        duration: Joi.number().when('type', {
          is: 'video',
          then: Joi.number().max(MODEL_LIMITS.CAMPAIGN.VIDEO_DURATION_MAX)
        })
      }))
      .min(MODEL_LIMITS.CAMPAIGN.CREATIVES_MIN)
      .max(MODEL_LIMITS.CAMPAIGN.CREATIVES_MAX)
      .default([])
      .messages({
        'array.min': 'At least one creative is required',
        'array.max': 'Maximum 10 creatives allowed'
      }),

    landing_url: Joi.string()
      .custom(customValidators.url)
      .allow(null)
      .messages({
        'any.invalid': 'Invalid landing URL'
      }),

    utm_parameters: Joi.object({
      utm_source: Joi.string().max(50),
      utm_medium: Joi.string().max(50),
      utm_campaign: Joi.string().max(50),
      utm_term: Joi.string().max(50),
      utm_content: Joi.string().max(50)
    }).default({})
  })
});

// Схема обновления кампании
const campaignUpdateSchema = Joi.object({
  // Прямые поля кампании (не вложенные)
  title: Joi.string()
    .min(MODEL_LIMITS.CAMPAIGN.TITLE_MIN)
    .max(MODEL_LIMITS.CAMPAIGN.TITLE_MAX)
    .trim(),
    
  description: Joi.string()
    .max(MODEL_LIMITS.CAMPAIGN.DESCRIPTION_MAX)
    .trim()
    .allow('', null),
    
  objective: Joi.string()
    .valid(...Object.values(CAMPAIGN_OBJECTIVES)),
    
  budget_total: Joi.number()
    .min(MODEL_LIMITS.CAMPAIGN.BUDGET_MIN)
    .max(MODEL_LIMITS.CAMPAIGN.BUDGET_MAX)
    .precision(2),
    
  budget_daily: Joi.number()
    .min(MODEL_LIMITS.CAMPAIGN.DAILY_BUDGET_MIN)
    .precision(2)
    .allow(null)
    .when('budget_total', {
      is: Joi.exist(),
      then: Joi.number().max(Joi.ref('budget_total'))
    }),
    
  currency: Joi.string()
    .valid(...Object.values(CURRENCIES)),
    
  start_date: Joi.date()
    .iso(),
    
  end_date: Joi.date()
    .iso()
    .when('start_date', {
      is: Joi.exist(),
      then: Joi.date().greater(Joi.ref('start_date'))
    }),
    
  visibility: Joi.string()
    .valid('public', 'private', 'unlisted'),
    
  landing_url: Joi.string()
    .uri()
    .allow(null, ''),

  // Вложенные объекты для обратной совместимости
  campaign: Joi.object({
    title: Joi.string().min(3).max(100).trim(),
    description: Joi.string().max(1000).trim().allow('', null),
    end_date: Joi.date().iso(),
    budget_total: Joi.number().min(10).max(1000000).precision(2),
    budget_daily: Joi.number().min(1).precision(2).allow(null)
  }),

  targeting: Joi.object({
    tags: Joi.array().items(Joi.string().trim().min(2).max(50)).max(20),
    primary_tag: Joi.string().trim().min(2).max(50).allow(null),
    target_gender: Joi.string().valid('all', 'male', 'female', 'other'),
    target_age_range: Joi.object({
      min: Joi.number().min(13).max(100),
      max: Joi.number().min(Joi.ref('min')).max(100)
    }),
    target_locations: Joi.array().items(Joi.string().trim()).max(50),
    language_targeting: Joi.array().items(Joi.string().length(2)).max(10)
  }),

  creatives: Joi.object({
    creative_assets: Joi.alternatives().try(
      Joi.array()
        .items(Joi.object({
          type: Joi.string().valid('image', 'video', 'carousel', 'text'),
          text: Joi.object({
            headline: Joi.string().max(100),
            body: Joi.string().max(500),
            cta: Joi.string().max(30)
          }).when('type', {
            is: 'text',
            then: Joi.required()
          }),
          url: Joi.string().uri().allow(null, ''),
          dimensions: Joi.object({
            width: Joi.number().positive(),
            height: Joi.number().positive()
          })
        }))
        .max(10),
      Joi.string().custom((value, helpers) => {
        try {
          const parsed = JSON.parse(value);
          if (!Array.isArray(parsed)) {
            return helpers.error('any.invalid');
          }
          return value;
        } catch {
          return helpers.error('any.invalid');
        }
      }, 'JSON string validation')
    ),
    landing_url: Joi.string().uri().allow(null, '')
  }),

  scheduling: Joi.object({
    frequency_cap_enabled: Joi.boolean(),
    frequency_cap_amount: Joi.number().min(1).when('frequency_cap_enabled', {
      is: true,
      then: Joi.required()
    }),
    frequency_cap_period: Joi.string().valid('hour', 'day', 'week', 'month')
  }),

  optimization: Joi.object({
    auto_optimization_enabled: Joi.boolean(),
    optimization_goal: Joi.string().valid(
      'clicks', 'conversions', 'impressions',
      'reach', 'engagement', 'video_views'
    ),
    bid_strategy: Joi.string().valid(
      'manual', 'auto_lowest_cost', 'auto_target_cost',
      'maximize_conversions', 'target_roas'
    )
  })
})
// Убираем .min(1) чтобы можно было обновлять отдельные поля
.or(
  'title', 'description', 'objective', 'budget_total', 'budget_daily',
  'currency', 'start_date', 'end_date', 'visibility', 'landing_url',
  'campaign', 'targeting', 'creatives', 'scheduling', 'optimization'
)
.messages({
  'object.missing': 'At least one field must be provided for update'
});

module.exports = {
  campaignCreateSchema,
  campaignUpdateSchema,
  customValidators
};