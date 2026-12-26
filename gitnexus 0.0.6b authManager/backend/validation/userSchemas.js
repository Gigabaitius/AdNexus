/**
 * @file Схемы валидации для пользователей и связанных сущностей
 * @module validation/userSchemas
 * @requires joi
 */

const Joi = require('joi');
const { MODEL_LIMITS, STATUS, PAGINATION, SYSTEM } = require('../constants');

// Кастомные валидаторы
const customValidators = {
  /** phoneNumber
   * Валидатор телефонного номера
   * @param {string} value - номер телефона
   * @param {object} helpers - хелперы Joi
   * @returns {string} валидный номер телефона
   */
  phoneNumber: (value, helpers) => {
    // Базовая проверка формата: +1234567890 или 1234567890
    const phoneRegex = /^\+?[1-9]\d{1,14}$/;
    if (!phoneRegex.test(value)) {
      return helpers.error('any.invalid');
    }
    return value;
  },

  /** strongPassword
   * Валидатор сильного пароля
   * @param {string} value - пароль
   * @param {object} helpers - хелперы Joi
   * @returns {string} валидный пароль
   */
  strongPassword: (value, helpers) => {
    // Минимум 8 символов, хотя бы одна заглавная, одна строчная, одна цифра
    const strongRegex = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)[a-zA-Z\d@$!%*?&]{8,}$/;
    if (!strongRegex.test(value)) {
      return helpers.error('password.weak');
    }
    return value;
  },

  /** jsonString
   * Валидатор JSON строки
   * @param {string} value - JSON строка
   * @param {object} helpers - хелперы Joi
   * @returns {string} валидная JSON строка
   */
  jsonString: (value, helpers) => {
    try {
      JSON.parse(value);
      return value;
    } catch {
      return helpers.error('any.invalid');
    }
  }
};

// Схема регистрации пользователя
const createUserSchema = Joi.object({
  username: Joi.string()
    .pattern(/^[a-zA-Z0-9]+$/)
    .min(MODEL_LIMITS.USER.USERNAME_MIN)
    .max(MODEL_LIMITS.USER.USERNAME_MAX)
    .required()
    .messages({
      'string.pattern.base': 'Username can only contain letters and numbers (no spaces or special characters)',
      'string.min': 'Username must be at least 3 characters long',
      'string.max': 'Username cannot exceed 30 characters',
      'any.required': 'Username is required',
      'string.empty': 'Username cannot be empty'
    }),

  email: Joi.string()
    .email()
    .max(255)
    .required()
    .messages({
      'string.email': 'Please provide a valid email address',
      'any.required': 'Email is required',
      'string.empty': 'Email cannot be empty',
      'string.max': 'Email is too long'
    }),

  password: Joi.string()
    .min(8)
    .custom((value, helpers) => Buffer.byteLength(value) > 72
      ? helpers.message({ custom: 'Password cannot exceed 72 bytes' }) : value)
    .pattern(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]/)
    .required()
    .messages({
      'string.min': 'Password must be at least 8 characters long',
      'string.pattern.base': 'Password must contain at least one uppercase letter, one lowercase letter, one number, and one special character (@$!%*?&)',
      'any.required': 'Password is required',
      'string.empty': 'Password cannot be empty'
    }),

  is_admin: Joi.boolean()
    .optional()
    .default(false)
    .messages({
      'boolean.base': 'is_admin must be a boolean value (true or false)'
    }),

  is_moderator: Joi.boolean()
    .optional()
    .default(false)
    .messages({
      'boolean.base': 'is_moderator must be a boolean value (true or false)'
    }),

  phone: Joi.string()
    .pattern(/^\+?[1-9]\d{1,14}$/)
    .optional()
    .allow('', null)
    .messages({
      'string.pattern.base': 'Please provide a valid phone number (e.g., +1234567890)'
    }),

  company_name: Joi.string()
    .max(100)
    .optional()
    .allow('', null)
    .messages({
      'string.max': 'Company name cannot exceed 100 characters'
    })
});

// Схема обновления основной информации пользователя
const updateUserSchema = Joi.object({
  currentPassword: Joi.string().when('email', { is: Joi.exist(), then: Joi.required(), otherwise: Joi.forbidden() }),
  username: Joi.string()
    .alphanum()
    .min(3)
    .max(30)
    .optional()
    .messages({
      'string.alphanum': 'Username can only contain letters and numbers',
      'string.min': 'Username must be at least 3 characters',
      'string.max': 'Username cannot exceed 30 characters'
    }),

  email: Joi.string()
    .email()
    .max(255)
    .optional()
    .messages({
      'string.email': 'Please provide a valid email address'
    }),

  status: Joi.string()
    .valid('active', 'suspended', 'banned')
    .optional()
    .messages({
      'any.only': 'Invalid user status'
    }),
  
  is_admin: Joi.boolean()
    .optional()
    .messages({
      'boolean.base': 'is_admin must be a boolean value'
    }),

  is_moderator: Joi.boolean()
    .optional()
    .messages({
      'boolean.base': 'is_moderator must be a boolean value'
    })
});

// Схема обновления профиля пользователя
const updateProfileSchema = Joi.object({
  phone: Joi.string()
    .custom(customValidators.phoneNumber)
    .optional()
    .allow('', null)
    .messages({
      'any.invalid': 'Please provide a valid phone number'
    }),

  bio: Joi.string()
    .max(500)
    .optional()
    .allow('', null)
    .messages({
      'string.max': 'Bio cannot exceed 500 characters'
    }),

  company_name: Joi.string()
    .max(100)
    .optional()
    .allow('', null)
    .messages({
      'string.max': 'Company name cannot exceed 100 characters'
    }),

  avatar_url: Joi.string()
    .uri({ scheme: ['https', 'http'] })
    .optional()
    .allow('', null)
    .messages({
      'string.uri': 'Please provide a valid URL for avatar'
    }),

  preferred_language: Joi.string()
    .valid('en', 'ru', 'es', 'fr', 'de', 'zh', 'ja', 'ar', 'pt', 'hi')
    .optional()
    .messages({
      'any.only': 'Invalid language code'
    }),

  timezone: Joi.string()
    .max(50)
    .optional()
    .messages({
      'string.max': 'Timezone cannot exceed 50 characters'
    }),

  notification_settings: Joi.object({
    email_notifications: Joi.boolean(),
    push_notifications: Joi.boolean(),
    sms_notifications: Joi.boolean(),
    campaign_updates: Joi.boolean(),
    platform_updates: Joi.boolean(),
    marketing_emails: Joi.boolean(),
    security_alerts: Joi.boolean()
  }).optional()
}).min(1);

// Схема управления финансами
const addFundsSchema = Joi.object({
  amount: Joi.number()
    .positive()
    .precision(2)
    .max(MODEL_LIMITS.FINANCE.TRANSACTION_MAX / 10) // 10000
    .required()
    .messages({
      'number.positive': 'Amount must be positive',
      'number.max': 'Maximum amount is $10,000',
      'any.required': 'Amount is required'
    }),

  description: Joi.string()
    .max(200)
    .optional()
    .messages({
      'string.max': 'Description cannot exceed 200 characters'
    })
});

// Схема перевода средств
const transferSchema = Joi.object({
  fromUserId: Joi.number()
    .integer()
    .positive()
    .required()
    .messages({
      'number.positive': 'Invalid user ID',
      'any.required': 'Source user ID is required'
    }),

  toUserId: Joi.number()
    .integer()
    .positive()
    .required()
    .invalid(Joi.ref('fromUserId'))
    .messages({
      'number.positive': 'Invalid user ID',
      'any.required': 'Destination user ID is required',
      'any.invalid': 'Cannot transfer to the same user'
    }),

  amount: Joi.number()
    .positive()
    .precision(2)
    .max(10000)
    .required()
    .messages({
      'number.positive': 'Amount must be positive',
      'number.max': 'Maximum transfer amount is $10,000',
      'any.required': 'Amount is required'
    }),

  description: Joi.string()
    .max(200)
    .optional()
    .messages({
      'string.max': 'Description cannot exceed 200 characters'
    })
});

// Схема добавления баллов лояльности
const addPointsSchema = Joi.object({
  points: Joi.number()
    .integer()
    .positive()
    .max(10000)
    .required()
    .messages({
      'number.positive': 'Points must be positive',
      'number.max': 'Maximum points is 10,000',
      'any.required': 'Points amount is required'
    }),

  reason: Joi.string()
    .max(200)
    .required()
    .messages({
      'string.max': 'Reason cannot exceed 200 characters',
      'any.required': 'Reason is required'
    })
});

// Схема обновления подписки
const updateSubscriptionSchema = Joi.object({
  plan: Joi.string()
    .valid('free', 'standard', 'premium')
    .required()
    .messages({
      'any.only': 'Invalid subscription plan',
      'any.required': 'Subscription plan is required'
    }),

  duration: Joi.number()
    .integer()
    .min(1)
    .max(12)
    .optional()
    .messages({
      'number.min': 'Minimum duration is 1 month',
      'number.max': 'Maximum duration is 12 months'
    })
});

// Схема бана пользователя
const banUserSchema = Joi.object({
  reason: Joi.string()
    .max(500)
    .required()
    .messages({
      'string.max': 'Ban reason cannot exceed 500 characters',
      'any.required': 'Ban reason is required'
    }),

  duration: Joi.number()
    .integer()
    .positive()
    .max(8760) // максимум 1 год в часах
    .optional()
    .messages({
      'number.positive': 'Duration must be positive',
      'number.max': 'Maximum ban duration is 1 year'
    })
});

// Схема назначения роли
const promoteUserSchema = Joi.object({
  role: Joi.string()
    .valid('moderator', 'admin')
    .required()
    .messages({
      'any.only': 'Role must be either "moderator" or "admin"',
      'any.required': 'Role is required'
    })
});

// Схема отзыва роли
const revokeRoleSchema = Joi.object({
  role: Joi.string()
    .valid('moderator', 'admin')
    .required()
    .messages({
      'any.only': 'Role must be either "moderator" or "admin"',
      'any.required': 'Role is required'
    })
});

// Схема параметров пагинации и фильтрации
const paginationSchema = Joi.object({
  page: Joi.number()
    .integer()
    .min(1)
    .default(PAGINATION.DEFAULT_PAGE)
    .optional()
    .messages({
      'number.min': 'Page number must be at least 1'
    }),

  limit: Joi.number()
    .integer()
    .min(1)
    .max(PAGINATION.MAX_LIMIT)
    .default(PAGINATION.DEFAULT_LIMIT)
    .optional()
    .messages({
      'number.min': 'Limit must be at least 1',
      'number.max': 'Maximum limit is 100'
    }),

  search: Joi.string()
    .max(100)
    .optional()
    .messages({
      'string.max': 'Search query cannot exceed 100 characters'
    }),

  role: Joi.string()
    .valid('user', 'moderator', 'admin')
    .optional()
    .messages({
      'any.only': 'Invalid role filter'
    }),

  status: Joi.string()
    .valid('active', 'suspended', 'banned')
    .optional()
    .messages({
      'any.only': 'Invalid status filter'
    }),

  subscription: Joi.string()
    .valid('free', 'standard', 'premium')
    .optional()
    .messages({
      'any.only': 'Invalid subscription filter'
    }),

  email_verified: Joi.boolean()
    .optional(),

  company_verified: Joi.boolean()
    .optional(),

  sortBy: Joi.string()
    .valid('created_at', 'username', 'email', 'last_login_at', 'balance', 'loyalty_points')
    .default('created_at')
    .optional()
    .messages({
      'any.only': 'Invalid sort field'
    }),

  sortOrder: Joi.string()
    .valid('ASC', 'DESC')
    .default('DESC')
    .optional()
    .messages({
      'any.only': 'Sort order must be ASC or DESC'
    })
});

// Схема для входа в систему
const loginSchema = Joi.object({
  
  usernameOrEmail: Joi.alternatives().try(
    Joi.string().email().messages({
      'string.email': 'Please provide a valid email address'
    }),
    Joi.string().alphanum().min(3).max(30).messages({
      'string.alphanum': 'Username can only contain letters and numbers',
      'string.min': 'Username must be at least 3 characters',
      'string.max': 'Username cannot exceed 30 characters'
    })
  ).required().messages({
    'any.required': 'Email or username is required'
  }),

  password: Joi.string()
    .required()
    .messages({
      'any.required': 'Password is required'
    }),

  twoFactorCode: Joi.string()
    .length(6)
    .pattern(/^\d+$/)
    .optional()
    .messages({
      'string.length': '2FA code must be 6 digits',
      'string.pattern.base': '2FA code must contain only numbers'
    })
});

// Схема для сброса пароля
const forgotPasswordSchema = Joi.object({
  email: Joi.string()
    .email()
    .required()
    .messages({
      'string.email': 'Please provide a valid email address',
      'any.required': 'Email is required'
    })
});

// Схема для установки нового пароля
const token = Joi.string().pattern(/^[1-9]\d{0,9}\.[a-f0-9]{64}$/).required();
const verifyEmailSchema = Joi.object({ token });
const resetPasswordSchema = Joi.object({
  token,
  password: createUserSchema.extract('password'),
  confirmPassword: Joi.string()
    .valid(Joi.ref('password'))
    .required()
    .messages({
      'any.only': 'Passwords do not match',
      'any.required': 'Password confirmation is required'
    })
});

// Схема для управления 2FA
const twoFactorSchema = Joi.object({
  code: Joi.string()
    .length(6)
    .pattern(/^\d+$/)
    .required()
    .messages({
      'string.length': '2FA code must be 6 digits',
      'string.pattern.base': '2FA code must contain only numbers',
      'any.required': '2FA code is required'
    })
});

// Схема для создания API ключа
const createApiKeySchema = Joi.object({
  name: Joi.string()
    .min(MODEL_LIMITS.API.KEY_NAME_MIN)
    .max(MODEL_LIMITS.API.KEY_NAME_MAX)
    .required()
    .messages({
      'string.min': 'API key name must be at least 3 characters',
      'string.max': 'API key name cannot exceed 50 characters',
      'any.required': 'API key name is required'
    }),

  permissions: Joi.array()
    .items(Joi.string().valid(
      'campaigns:read', 'campaigns:write', 'campaigns:delete',
      'platforms:read', 'platforms:write', 'platforms:delete',
      'users:read', 'users:write',
      'analytics:read', 'billing:read', 'billing:write'
    ))
    .min(1)
    .max(MODEL_LIMITS.API.PERMISSIONS_MAX)
    .required()
    .messages({
      'array.min': 'At least one permission is required',
      'array.max': 'Maximum 20 permissions allowed',
      'any.required': 'Permissions are required'
    }),

  expiresIn: Joi.number()
    .integer()
    .min(1)
    .max(365)
    .optional()
    .messages({
      'number.min': 'Minimum expiration is 1 day',
      'number.max': 'Maximum expiration is 365 days'
    })
});

// Схема для обновления настроек уведомлений
const updateNotificationSettingsSchema = Joi.object({
  email_notifications: Joi.boolean(),
  push_notifications: Joi.boolean(),
  sms_notifications: Joi.boolean(),
  campaign_updates: Joi.boolean(),
  platform_updates: Joi.boolean(),
  marketing_emails: Joi.boolean(),
  security_alerts: Joi.boolean(),
  notification_frequency: Joi.string()
    .valid('instant', 'hourly', 'daily', 'weekly')
    .optional()
}).min(1).messages({
  'object.min': 'At least one notification setting must be provided'
});

module.exports = {
  // Основные схемы
  createUserSchema,
  updateUserSchema,
  updateProfileSchema,
  
  // Финансовые схемы
  addFundsSchema,
  transferSchema,
  
  // Лояльность
  addPointsSchema,
  
  // Подписка
  updateSubscriptionSchema,
  
  // Административные схемы
  banUserSchema,
  promoteUserSchema,
  revokeRoleSchema,
  paginationSchema,
  
  // Аутентификация
  loginSchema,
  forgotPasswordSchema,
  verifyEmailSchema,
  confirmEmailChangeSchema: Joi.object({
    email: Joi.string().email().max(255).required(),
    code: Joi.string().trim().uppercase().pattern(/^[A-F0-9]{16}$/).required()
  }),
  resetPasswordSchema,
  changePasswordSchema: resetPasswordSchema.keys({
    token: Joi.forbidden(),
    currentPassword: Joi.string().required().invalid(Joi.ref('password')).messages({ 'any.invalid': 'Choose a different password' })
  }),
  twoFactorSchema,
  
  // API ключи
  createApiKeySchema,
  
  // Настройки
  updateNotificationSettingsSchema,
  
  // Кастомные валидаторы (для переиспользования)
  customValidators
};