/**
 * @file Централизованные константы приложения
 * @module constants
 */


// Форматы токенов
const TOKEN_FORMATS = {
  ACCESS_TOKEN_PAYLOAD: {
    id: 'number',
    username: 'string', 
    email: 'string',
    is_admin: 'boolean',
    is_moderator: 'boolean'
  },
  
  REFRESH_TOKEN_PAYLOAD: {
    id: 'number'
  }
};

// Пагинация
const PAGINATION = {
  DEFAULT_PAGE: 1,
  DEFAULT_LIMIT: 20,
  MAX_LIMIT: 100,
  LIMITS: {
    SMALL: 10,
    MEDIUM: 20,
    LARGE: 50,
    EXTRA_LARGE: 100
  }
};

// База данных
const DATABASE = {
  DEFAULT_PORT: 5432,
  POOL_MAX_CLIENTS: 20,
  POOL_IDLE_TIMEOUT: 30000, // 30 секунд
  POOL_CONNECTION_TIMEOUT: 2000, // 2 секунды
  TRANSACTION_RETRY_ATTEMPTS: 3,
  LOCK_TIMEOUT: 5000, // 5 секунд
  CONSTRAINTS: {
    USERNAME_MIN_LENGTH: 3,
    USERNAME_MAX_LENGTH: 30,
    PASSWORD_MIN_LENGTH: 6,
    EMAIL_MAX_LENGTH: 255,
    DESCRIPTION_MAX_LENGTH: 1000,
    NOTES_MAX_LENGTH: 500
  }
};

// Лимиты моделей
const MODEL_LIMITS = {
  // User limits
  USER: {
    USERNAME_MIN: 3,
    USERNAME_MAX: 30,
    PASSWORD_MIN: 6,
    BIO_MAX: 500,
    COMPANY_NAME_MAX: 100,
    LOGIN_ATTEMPTS_MAX: 5,
    SESSION_DURATION:  60 * 1000, // 24 часа 24 * 60 * 
    REFRESH_TOKEN_DURATION:  5 * 60 * 1000, // 7 дней 7 * 24 * 60
    PASSWORD_RESET_DURATION: 60 * 60 * 1000, // 1 час
    EMAIL_VERIFICATION_DURATION: 24 * 60 * 60 * 1000, // 24 часа
    PHONE_VERIFICATION_DURATION: 10 * 60 * 1000, // 10 минут
    API_ACTIVATION_DURATION: 7 * 24 * 60 * 60 * 1000 // 7 дней
  },
  
  // Campaign limits
  CAMPAIGN: {
    TITLE_MIN: 3,
    TITLE_MAX: 100,
    DESCRIPTION_MAX: 1000,
    BUDGET_MIN: 10,
    BUDGET_MAX: 1000000,
    DAILY_BUDGET_MIN: 1,
    TAGS_MAX: 20,
    TAG_LENGTH_MIN: 2,
    TAG_LENGTH_MAX: 50,
    CREATIVES_MIN: 1,
    CREATIVES_MAX: 10,
    CREATIVE_FILE_SIZE_MAX: 10 * 1024 * 1024, // 10MB
    VIDEO_DURATION_MAX: 120, // секунды
    LOCATIONS_MAX: 50,
    LANGUAGES_MAX: 10,
    LOW_BUDGET_THRESHOLD: 10, // процент для предупреждения
    ENDING_SOON_DAYS: 3,
    HISTORY_RETENTION_DAYS: 90,
    IMPRESSIONS_MIN_FOR_OPTIMIZATION: 1000,
    OPTIMIZATION_INTERVAL_HOURS: 6,
    AB_TEST_CONFIDENCE_THRESHOLD: 95
  },
  
  // Platform limits
  PLATFORM: {
    NAME_MIN: 3,
    NAME_MAX: 100,
    DESCRIPTION_MAX: 1000,
    URL_MAX: 255,
    AUDIENCE_SIZE_MIN: 0,
    AUDIENCE_SIZE_MAX: 1000000000,
    CATEGORIES_MAX: 10,
    TAGS_MAX: 50,
    AD_FORMATS_MAX: 10,
    LANGUAGES_MAX: 20,
    VERIFICATION_ATTEMPTS_MAX: 5,
    VERIFICATION_EXPIRY_DAYS: 365,
    PREMIUM_MAX_DAYS: 365,
    QUALITY_SCORE_MIN: 0,
    QUALITY_SCORE_MAX: 10,
    TRUST_SCORE_MIN: 0,
    TRUST_SCORE_MAX: 10,
    RATING_MIN: 0,
    RATING_MAX: 5,
    BOOKING_CALENDAR_MAX_ENTRIES: 100,
    PERFORMANCE_HISTORY_MAX_ENTRIES: 12,
    RECOMMENDATIONS_MAX: 20,
    INACTIVE_DAYS_BEFORE_ARCHIVE: 90,
    ADVANCE_BOOKING_DAYS_MIN: 1,
    ADVANCE_BOOKING_DAYS_MAX: 90,
    MINIMUM_BUDGET_MAX: 10000,
    REPORTS_MAX: 10,
    SIMILAR_PLATFORMS_LIMIT: 5,
    TOP_PLATFORMS_LIMIT: 10
  },
  
  // Finance limits
  FINANCE: {
    BALANCE_MIN: 0,
    BALANCE_MAX: 1000000,
    TRANSACTION_MIN: 0.01,
    TRANSACTION_MAX: 100000,
    WITHDRAWAL_MIN: 10,
    WITHDRAWAL_MAX: 50000,
    HOLD_DURATION_MAX: 30 * 24 * 60 * 60 * 1000, // 30 дней
    EXPIRED_SUBSCRIPTION_CHECK_DAYS: 7,
    TRANSACTION_DESCRIPTION_MAX: 200
  },
  
  // Loyalty limits
  LOYALTY: {
    POINTS_MIN: 0,
    POINTS_MAX: 1000000,
    DAILY_BONUS_MULTIPLIER: 10,
    REFERRAL_BONUS_POINTS: 50,
    ACHIEVEMENTS_MAX: 100,
    BADGES_MAX: 50,
    HISTORY_MAX_ENTRIES: 50,
    TOP_USERS_LIMIT: 10,
    LEVEL_MAX: 5
  },
  
  // API limits
  API: {
    KEY_LENGTH: 32,
    SECRET_LENGTH: 64,
    RATE_LIMIT_DEFAULT: 1000,
    RATE_LIMIT_MIN: 0,
    RATE_LIMIT_MAX: 100000,
    PERMISSIONS_MAX: 20,
    KEYS_PER_USER_MAX: 10,
    KEY_NAME_MIN: 3,
    KEY_NAME_MAX: 50
  },
  
  // Tag limits
  TAG: {
    NAME_MIN: 2,
    NAME_MAX: 50,
    CATEGORY_MAX: 50,
    DESCRIPTION_MAX: 200,
    USAGE_COUNT_MAX: 1000000,
    RELATION_STRENGTH_MIN: 0,
    RELATION_STRENGTH_MAX: 1,
    MIN_CO_OCCURRENCE: 5,
    RELATED_TAGS_LIMIT: 10,
    RELATED_TAGS_MIN_STRENGTH: 0.3
  }
};

// Статусы
const STATUS = {
  USER: {
    ACTIVE: 'active',
    SUSPENDED: 'suspended',
    BANNED: 'banned'
  },
  CAMPAIGN: {
    DRAFT: 'draft',
    PENDING_REVIEW: 'pending_review',
    APPROVED: 'approved',
    ACTIVE: 'active',
    PAUSED: 'paused',
    COMPLETED: 'completed',
    CANCELLED: 'cancelled',
    REJECTED: 'rejected'
  },
  PLATFORM: {
    DRAFT: 'draft',
    PENDING_REVIEW: 'pending_review',
    ACTIVE: 'active',
    PAUSED: 'paused',
    SUSPENDED: 'suspended',
    REJECTED: 'rejected',
    ARCHIVED: 'archived'
  },
  MODERATION: {
    PENDING: 'pending',
    APPROVED: 'approved',
    REJECTED: 'rejected',
    REQUIRES_CHANGES: 'requires_changes'
  },
  VERIFICATION: {
    UNVERIFIED: 'unverified',
    PENDING: 'pending',
    VERIFIED: 'verified',
    FAILED: 'failed',
    EXPIRED: 'expired'
  },
  SUBSCRIPTION: {
    FREE: 'free',
    STANDARD: 'standard',
    PREMIUM: 'premium'
  },
  PAYMENT: {
    PENDING: 'pending',
    PAID: 'paid',
    PARTIAL: 'partial',
    FAILED: 'failed',
    REFUNDED: 'refunded'
  },
  BOOKING: {
    PENDING: 'pending',
    APPROVED: 'approved',
    ACTIVE: 'active',
    COMPLETED: 'completed',
    CANCELLED: 'cancelled'
  }
};

// Диапазоны
const RANGES = {
  AUDIENCE_SIZE: {
    MICRO: { min: 0, max: 1000, label: 'micro' },
    SMALL: { min: 1000, max: 10000, label: 'small' },
    MEDIUM: { min: 10000, max: 100000, label: 'medium' },
    LARGE: { min: 100000, max: Infinity, label: 'large' }
  },
  PRICE: {
    LOW: { min: 0, max: 50, label: 'low' },
    MEDIUM: { min: 50, max: 200, label: 'medium' },
    HIGH: { min: 200, max: 500, label: 'high' },
    PREMIUM: { min: 500, max: Infinity, label: 'premium' }
  },
  QUALITY_SCORE: {
    LOW: { min: 0, max: 3, label: 'low' },
    MEDIUM: { min: 3, max: 7, label: 'medium' },
    HIGH: { min: 7, max: 10, label: 'high' }
  },
  ENGAGEMENT: {
    LOW: { min: 0, max: 2, label: 'low' },
    MEDIUM: { min: 2, max: 5, label: 'medium' },
    HIGH: { min: 5, max: Infinity, label: 'high' }
  }
};

// Типы площадок
const PLATFORM_TYPES = {
  WEBSITE: 'website',
  TELEGRAM_CHANNEL: 'telegram_channel',
  TELEGRAM_GROUP: 'telegram_group',
  INSTAGRAM: 'instagram',
  YOUTUBE: 'youtube',
  TIKTOK: 'tiktok',
  FACEBOOK: 'facebook',
  VK: 'vk',
  EMAIL_NEWSLETTER: 'email_newsletter',
  MOBILE_APP: 'mobile_app',
  PODCAST: 'podcast',
  OTHER: 'other'
};

// Модели ценообразования
const PRICING_MODELS = {
  CPM: 'cpm',
  CPC: 'cpc',
  CPA: 'cpa',
  FLAT_RATE: 'flat_rate',
  HYBRID: 'hybrid'
};

// Цели кампаний
const CAMPAIGN_OBJECTIVES = {
  BRAND_AWARENESS: 'brand_awareness',
  TRAFFIC: 'traffic',
  CONVERSIONS: 'conversions',
  ENGAGEMENT: 'engagement',
  APP_INSTALLS: 'app_installs',
  VIDEO_VIEWS: 'video_views',
  LEAD_GENERATION: 'lead_generation'
};

// Валюты
const CURRENCIES = {
  USD: 'USD',
  EUR: 'EUR',
  RUB: 'RUB',
  GBP: 'GBP',
  CNY: 'CNY',
  JPY: 'JPY'
};

// Роли пользователей
const USER_ROLES = {
  USER: 'user',
  MODERATOR: 'moderator',
  ADMIN: 'admin'
};

// Категории тегов
const TAG_CATEGORIES = {
  INTEREST: 'interest',
  DEMOGRAPHIC: 'demographic',
  BEHAVIOR: 'behavior',
  INDUSTRY: 'industry',
  OTHER: 'other'
};

// Методы верификации
const VERIFICATION_METHODS = {
  META_TAG: 'meta_tag',
  DNS_RECORD: 'dns_record',
  FILE_UPLOAD: 'file_upload',
  OAUTH: 'oauth',
  MANUAL: 'manual'
};

// Форматы рекламы
const AD_FORMATS = {
  BANNER: 'banner',
  NATIVE: 'native',
  VIDEO: 'video',
  CAROUSEL: 'carousel',
  STORIES: 'stories',
  AUDIO: 'audio'
};

// Временные интервалы
const TIME_INTERVALS = {
  MINUTE: 60 * 1000,
  HOUR: 60 * 60 * 1000,
  DAY: 24 * 60 * 60 * 1000,
  WEEK: 7 * 24 * 60 * 60 * 1000,
  MONTH: 30 * 24 * 60 * 60 * 1000,
  YEAR: 365 * 24 * 60 * 60 * 1000
};

// Уровни лояльности
const LOYALTY_LEVELS = {
  1: { name: 'Bronze', minPoints: 0 },
  2: { name: 'Silver', minPoints: 100 },
  3: { name: 'Gold', minPoints: 500 },
  4: { name: 'Platinum', minPoints: 1000 },
  5: { name: 'Diamond', minPoints: 5000 }
};

// HTTP статус коды
const HTTP_STATUS = {
  OK: 200,
  CREATED: 201,
  ACCEPTED: 202,
  NO_CONTENT: 204,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  UNPROCESSABLE_ENTITY: 422,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_SERVER_ERROR: 500,
  BAD_GATEWAY: 502,
  SERVICE_UNAVAILABLE: 503
};

// Системные константы
const SYSTEM = {
  BCRYPT_ROUNDS: 10,
  JWT_EXPIRY: '24h',
  JWT_REFRESH_EXPIRY: '5m',
  JWT_ACCESS_EXPIRY: '1m',  // Добавлено: для access токена
  CACHE_TTL: 300, // 5 минут
  MAX_FILE_SIZE: 50 * 1024 * 1024, // 50MB
  ALLOWED_IMAGE_TYPES: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
  ALLOWED_VIDEO_TYPES: ['video/mp4', 'video/webm', 'video/ogg'],
  DEFAULT_LANGUAGE: 'en',
  DEFAULT_TIMEZONE: 'UTC',
  DEFAULT_CURRENCY: 'USD',
  ENABLE_TOKEN_ROTATION: true,  // Включить ротацию токенов
  JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET || process.env.SECRET_KEY,
  REFRESH_TOKEN_CLEANUP_INTERVAL: 24 * 60 * 60 * 1000, // 24 часа
  MAX_REFRESH_TOKENS_PER_USER: 5, // Максимум активных сессий
};

module.exports = {
  TOKEN_FORMATS,
  PAGINATION,
  DATABASE,
  MODEL_LIMITS,
  STATUS,
  RANGES,
  PLATFORM_TYPES,
  PRICING_MODELS,
  CAMPAIGN_OBJECTIVES,
  CURRENCIES,
  USER_ROLES,
  TAG_CATEGORIES,
  VERIFICATION_METHODS,
  AD_FORMATS,
  TIME_INTERVALS,
  LOYALTY_LEVELS,
  HTTP_STATUS,
  SYSTEM
};