1.Frontend



2.Backend

// СТРУКТУРА ПРОЕКТА
backend/
├── config/           # Конфигурация БД и путей
├── constants/        # Константы системы
├── controllers/      # HTTP обработчики
├── middleware/       # Промежуточные обработчики
├── models/          # Модели данных
├── routes/          # Маршруты API
├── services/        # Бизнес-логика
├── utils/           # Утилиты
└── validation/      # Схемы валидации

// ОСНОВНЫЕ КОНСТАНТЫ
CONSTANTS = {
  PAGINATION: { DEFAULT_PAGE: 1, DEFAULT_LIMIT: 20, MAX_LIMIT: 100 },
  DATABASE: { PORT: 5432, POOL_MAX: 20 },
  MODEL_LIMITS: { /* лимиты для всех моделей */ },
  STATUS: { /* статусы для всех сущностей */ },
  HTTP_STATUS: { /* HTTP коды */ }
}

// БАЗА ДАННЫХ
class Database {
  pool = PostgreSQL_Pool(config)
  
  async query(sql, params) → результат
  async transaction(callback) → результат с откатом при ошибке
}

// МОДЕЛИ (упрощенный базовый класс)
class BaseModel {
  static async create(data) → созданная_запись
  static async findById(id) → запись
  static async update(id, data) → обновленная_запись
  static async delete(id) → успех
  static async findAll(filters) → массив_записей
}

// ОСНОВНЫЕ МОДЕЛИ
UserModel extends BaseModel {
  // Поля: id, username, email, password_hash, is_admin, is_moderator, status
  static async findByEmail(email)
  static async verifyPassword(user, password)
  static async updateRole(userId, role, value)
}

CampaignModel extends BaseModel {
  // Поля: id, user_id, title, budget_total, status, start_date, end_date
  static async findByUserId(userId, filters)
  static async updateStatus(id, status)
}

PlatformModel extends BaseModel {
  // Поля: id, user_id, name, type, url, status, audience_size
  static async search(filters)
  static async updateVerification(id, status)
}

TagModel extends BaseModel {
  // Поля: id, name, category, usage_count
  static async findByName(name)
  static async incrementUsage(id)
}

// СЕРВИСЫ (бизнес-логика)
AuthService {
  static async register(userData) {
    // Проверка уникальности
    // Создание пользователя + связанных записей
    // Генерация токенов
    return { user, token }
  }
  
  static async login(credentials) {
    // Поиск пользователя
    // Проверка пароля
    // Генерация токенов
    return { user, tokens }
  }
}

CampaignService {
  static async createCampaign(userId, data) {
    // Валидация
    // Проверка бюджета
    // Создание кампании + связанных записей
    // Резервирование средств
    return campaign
  }
  
  static async updateStatus(campaignId, status) {
    // Проверка прав
    // Валидация перехода статусов
    // Обновление
    return success
  }
}

PlatformService {
  static async createPlatform(userId, data) {
    // Валидация
    // Проверка лимитов подписки
    // Создание площадки + связанных записей
    return platform
  }
  
  static async submitForModeration(platformId) {
    // Автоматические проверки
    // Обновление статуса
    return result
  }
}

// КОНТРОЛЛЕРЫ (HTTP слой)
UserController {
  static async create(req, res) {
    try {
      result = await AuthService.register(req.body)
      res.json({ success: true, data: result })
    } catch (error) {
      res.status(error.statusCode).json({ success: false, error })
    }
  }
}

CampaignController {
  static async createCampaign(req, res) {
    campaign = await CampaignService.createCampaign(req.user.id, req.body)
    res.json({ success: true, data: campaign })
  }
  
  static async getUserCampaigns(req, res) {
    campaigns = await CampaignService.getUserCampaigns(req.user.id, req.query)
    res.json({ success: true, data: campaigns })
  }
}

// MIDDLEWARE
authMiddleware(req, res, next) {
  token = req.headers.authorization
  if (!token) return res.status(401).json({ error: 'No token' })
  
  decoded = jwt.verify(token)
  req.user = decoded
  next()
}

errorHandler(err, req, res, next) {
  logger.error(err)
  res.status(err.statusCode || 500).json({
    success: false,
    error: err.message
  })
}

// ВАЛИДАЦИЯ (Joi схемы)
ValidationSchemas = {
  createUser: {
    username: string.min(3).max(30).required(),
    email: string.email().required(),
    password: string.min(6).required()
  },
  
  createCampaign: {
    title: string.min(3).max(100).required(),
    budget_total: number.min(10).required(),
    start_date: date.min('now').required()
  }
}

// МАРШРУТЫ
Routes = {
  // Пользователи
  POST   /api/register         → UserController.create
  POST   /api/login           → AuthController.login
  GET    /api/users           → [auth] → UserController.getAll
  GET    /api/users/:id       → [auth] → UserController.getById
  PUT    /api/users/:id       → [auth] → UserController.update
  
  // Кампании  
  POST   /api/campaigns       → [auth] → CampaignController.create
  GET    /api/campaigns       → [auth] → CampaignController.getUserCampaigns
  GET    /api/campaigns/:id   → [auth] → CampaignController.getById
  PUT    /api/campaigns/:id   → [auth] → CampaignController.update
  
  // Площадки
  POST   /api/platforms       → [auth] → PlatformController.create
  GET    /api/platforms       → [auth] → PlatformController.getUserPlatforms
  POST   /api/platforms/:id/verify → [auth] → PlatformController.verify
  
  // Теги
  GET    /api/tags            → TagController.getAll
  POST   /api/tags            → [auth, admin] → TagController.create
}

// ОСНОВНОЙ СЕРВЕР
Server {
  // Инициализация
  app = Express()
  
  // Middleware
  app.use(cors())
  app.use(json())
  app.use(authMiddleware)
  app.use(errorHandler)
  
  // Маршруты
  app.use('/api', routes)
  
  // Запуск
  async start() {
    await Database.connect()
    await runMigrations()
    app.listen(3000)
  }
}

// УТИЛИТЫ
Logger {
  info(message, meta) → запись в файл + консоль
  error(message, meta) → запись в error.log
}

Errors {
  ValidationError(message, errors) → 400
  NotFoundError(message) → 404
  BusinessError(message) → 400
  AuthenticationError(message) → 401
}

// ОСНОВНЫЕ ПОТОКИ ДАННЫХ

// 1. Регистрация пользователя
Client → POST /api/register → validate → AuthService.register → {
  - Проверить уникальность email/username
  - Создать: User + Profile + Finance + Loyalty записи
  - Сгенерировать JWT токен
  - Вернуть user + token
}

// 2. Создание кампании
Client → POST /api/campaigns → auth → validate → CampaignService.create → {
  - Проверить баланс пользователя
  - Создать: Campaign + Targeting + Creative + Performance записи
  - Зарезервировать бюджет
  - Вернуть campaign
}

// 3. Модерация площадки
Client → POST /api/platforms/:id/moderate → auth(moderator) → {
  - Автоматические проверки (запрещенные слова, URL)
  - Обновить статус модерации
  - Отправить уведомление владельцу
}

// КЛЮЧЕВЫЕ СВЯЗИ
User ←→ Campaign (1:N)
User ←→ Platform (1:N)
Campaign ←→ Tag (N:N через targeting)
Platform ←→ Campaign (N:N через bookings)
User → Finance (1:1)
User → Loyalty (1:1)
User → Profile (1:1)

// БАЗОВАЯ МОДЕЛЬ
BaseModel {
  static db = PostgreSQL_Pool
  static tableName = null
  
  // Транзакции
  async transaction(callback) → выполнить в транзакции с откатом при ошибке
  
  // Безопасные запросы с конвертацией ? → $1, $2...
  async safeQuery(method, query, params) → {
    конвертировать плейсхолдеры SQLite в PostgreSQL
    обработать ошибки БД (23505, 23503, 23502)
    вернуть результат
  }
  
  // CRUD операции
  async findById(id) → запись
  async findAll(options) → { data, pagination }
  async create(data) → созданная_запись
  async update(id, updates) → обновленная_запись
  async delete(id) → успех
  async softDelete(id) → пометить deleted_at
  async count(where) → количество
}

// МОДЕЛИ КАМПАНИЙ
CampaignCreativeModel extends BaseModel {
  // Поля: campaign_id, creative_assets[], creative_rotation, landing_url, utm_parameters, ab_testing
  static async addCreative(campaignId, creative) → проверить лимит CREATIVES_MAX
  static async setAbTestWinner(campaignId, variantId, confidence)
}

CampaignTargetingModel extends BaseModel {
  // Поля: campaign_id, tags[], target_audience{}, target_locations[], device_targeting[]
  static async updateTags(campaignId, tags, primaryTag)
  static async findCampaignsByTags(tagIds) → кампании с JOIN по тегам
  static async findByLocation(location) → проверка JSON массивов
}

CampaignPerformanceModel extends BaseModel {
  // Поля: campaign_id, impressions_total, clicks_total, conversions_total, metrics_history[]
  static async updateMetrics(campaignId, {impressions, clicks, conversions}) → {
    обновить totals
    пересчитать cost_per_click, cost_per_conversion
  }
  static async addToHistory(campaignId, dailyMetrics) → хранить 90 дней
}

CampaignSchedulingModel extends BaseModel {
  // Поля: campaign_id, schedule_type, frequency_cap, report_schedule, auto_start/stop
  static async findForAutoStart() → кампании готовые к запуску
  static async findDueForReport(schedule) → кампании для отчетов
}

CampaignOptimizationModel extends BaseModel {
  // Поля: campaign_id, auto_optimization_enabled, bid_strategy, ai_recommendations[]
  static async addRecommendation(campaignId, recommendation) → max 20
  static async findUnderperforming(thresholds) → низкая производительность
}

// МОДЕЛИ ПЛОЩАДОК
PlatformModel extends BaseModel {
  // Поля: id, user_id, name, type, url, status, primary_category
  static async findByUrl(url) → проверка уникальности
  static async search(filters, options) → полнотекстовый поиск + фильтры
  static async findSimilar(platformId) → по типу/категории/языку
  static async archiveInactive(days) → архивировать старые draft/paused
}

PlatformAudienceModel extends BaseModel {
  // Поля: platform_id, audience_size, demographics_{age,gender,location}, engagement_rate
  static async calculateQualityScore(platformId) → 0-10 баллов
  static async findByInterests(interests, {matchAll}) → JSON операторы
}

PlatformPricingModel extends BaseModel {
  // Поля: platform_id, pricing_model, price_{cpm,cpc,cpa,flat_*}, bulk_discount_rates{}
  static async calculateBookingPrice(platformId, startDate, endDate, options) → {
    рассчитать по модели (flat_rate, cpm, cpc, cpa)
    применить bulk скидки
    применить сезонные коэффициенты
    проверить minimum_budget
  }
  static async updatePriceRange(platformId) → low/medium/high/premium
}

PlatformAvailabilityModel extends BaseModel {
  // Поля: platform_id, availability_type, blackout_dates[], booked_dates[]
  static async checkAvailability(platformId, startDate, endDate) → {
    проверить advance_booking_days
    проверить max_booking_duration
    проверить пересечения с blackout/booked датами
  }
  static async addBooking(platformId, booking) → проверить и добавить
  static async getAvailabilityCalendar(platformId, start, end) → календарь
}

PlatformVerificationModel extends BaseModel {
  // Поля: platform_id, verification_status, verification_level, verification_methods{}
  static async generateVerificationCode(platformId, method) → 24ч срок
  static async verifyCode(platformId, method, code) → проверить срок
  static async updateVerificationLevel(platformId) → 0-4 уровня
}

PlatformModerationModel extends BaseModel {
  // Поля: platform_id, moderation_status, moderation_flags[], content_issues[]
  static async updateStatus(platformId, status, moderatorId, notes) → с историей
  static async addReport(platformId, reportData) → увеличить приоритет
  static async findPendingModeration({priority, status}) → сортировка по приоритету
}

PlatformPerformanceModel extends BaseModel {
  // Поля: platform_id, quality_score, trust_score, total_impressions, avg_ctr
  static async calculateQualityScore(platformId) → {
    верификация (3 балла)
    аудитория (2 балла)  
    рейтинг (2 балла)
    производительность (2 балла)
    активность (1 балл)
  }
  static async calculateTrustScore(platformId) → возраст + история + репутация
}

PlatformAdFormatsModel extends BaseModel {
  // Поля: platform_id, supports_{banner,video,native}, *_specs{}, content_restrictions[]
  static async checkCreativeCompatibility(platformId, creative) → {
    проверить поддержку формата
    проверить размеры/спецификации
    проверить ограничения контента
  }
}

// МОДЕЛИ ПОЛЬЗОВАТЕЛЕЙ
UserModel extends BaseModel {
  // Поля: id, username, email, password_hash, is_admin, is_moderator, status
  static async create({username, email, password}) → {
    проверить уникальность email/username
    хешировать пароль bcrypt
    создать с нормализацией булевых значений
  }
  static async verifyPassword(user, password) → bcrypt.compare
  static async updateRole(id, role, value) → admin/moderator
  static async banUser(id, reason, until) → с временным баном
  
  // Нормализация булевых значений из БД
  static sanitizeUser(user) → преобразовать 0/1 в boolean
}

UserProfileModel extends BaseModel {
  // Поля: user_id, phone, avatar_url, bio, company_name, timezone, notification_settings{}
  static async updateNotificationSettings(userId, settings) → JSON
  static async findByCompany(companyName, {verified}) → пользователи компании
}

UserFinanceModel extends BaseModel {
  // Поля: user_id, balance, balance_on_hold, total_earned/spent, subscription_plan
  static async holdFunds(userId, amount, reason) → {
    проверить доступный баланс (balance - balance_on_hold)
    увеличить balance_on_hold
  }
  static async convertHeldToSpent(userId, amount) → {
    уменьшить balance_on_hold и balance
    увеличить total_spent
  }
  static async transferFunds(fromUserId, toUserId, amount) → в транзакции
}

UserLoyaltyModel extends BaseModel {
  // Поля: user_id, loyalty_points, loyalty_level, referral_code, achievements[]
  static async addPoints(userId, points, reason) → {
    не превышать POINTS_MAX
    пересчитать уровень (1-5)
    проверить достижения
  }
  static async claimDailyBonus(userId) → DAILY_BONUS_MULTIPLIER * level
  static calculateLevel(points) → по LOYALTY_LEVELS таблице
}

UserApiModel extends BaseModel {
  // Поля: user_id, api_key, api_secret_hash, permissions[], rate_limit
  static generateApiKey() → ak_* и sk_* префиксы
  static async verifyApiKey(apiKey, apiSecret) → {
    проверить активность и срок
    bcrypt.compare секрета
    обновить last_used_at
  }
  static async hasPermission(id, permission) → проверка с wildcard
}

UserVerificationModel extends BaseModel {
  // Поля: user_id, token, type, expires_at, used_at
  static TOKEN_EXPIRY = {email: 24h, phone: 10m, password_reset: 1h}
  static async createToken(userId, type) → деактивировать старые
  static async canRequestToken(userId, type) → проверить лимиты попыток
}

// МОДЕЛИ ТЕГОВ
TagModel extends BaseModel {
  // Поля: id, name, category, description, usage_count
  static async create({name, category}) → lowercase, проверка уникальности
  static async incrementUsage(id) → при добавлении к кампании/площадке
}

TagRelationModel {
  // Поля: tag1_id, tag2_id, strength, relation_type
  static async create(tagId1, tagId2, strength) → всегда tag1_id < tag2_id
  static async getRelatedTags(tagId, {minStrength}) → JOIN с tags
  static async generateRelationsFromUsage(minCoOccurrence) → из campaign_tags
}

// КЛЮЧЕВЫЕ ПАТТЕРНЫ МОДЕЛЕЙ

1. Все модели наследуют BaseModel с CRUD операциями
2. JSON поля хранятся как строки, парсятся при чтении
3. Транзакции для критических операций (финансы, трансферы)
4. Мягкое удаление через deleted_at
5. Автоматические timestamp поля (created_at, updated_at)
6. Валидация на уровне модели перед БД операциями
7. Нормализация данных (lowercase для тегов, boolean для флагов)
8. Подсчет использования и статистики
9. Проверка лимитов из констант
10. Логирование важных операций

// СВЯЗИ МЕЖДУ МОДЕЛЯМИ
User → UserProfile (1:1)
User → UserFinance (1:1)  
User → UserLoyalty (1:1)
User → Campaign (1:N)
User → Platform (1:N)
Campaign → CampaignTargeting (1:1)
Campaign → CampaignPerformance (1:1)
Campaign → CampaignCreative (1:1)
Campaign → Tag (N:N через campaign_tags)
Platform → PlatformAudience (1:1)
Platform → PlatformPricing (1:1)
Platform → PlatformVerification (1:1)
Platform → Tag (N:N через platform_tags)
Tag → TagRelation (N:N с другими тегами)

3.DB

// СТРУКТУРА БАЗЫ ДАННЫХ POSTGRESQL

// ОСНОВНЫЕ ТАБЛИЦЫ

// 1. ПОЛЬЗОВАТЕЛИ
users {
  id SERIAL PRIMARY KEY
  username TEXT UNIQUE NOT NULL
  email TEXT UNIQUE NOT NULL
  email_verified BOOLEAN DEFAULT false
  password_hash TEXT NOT NULL
  two_factor_enabled BOOLEAN DEFAULT false
  two_factor_secret TEXT
  is_admin INTEGER DEFAULT 0  // 0/1 для совместимости
  is_moderator INTEGER DEFAULT 0
  status TEXT CHECK IN ('active', 'suspended', 'banned')
  banned_until TIMESTAMP
  ban_reason TEXT
  last_login_at TIMESTAMP
  login_count INTEGER DEFAULT 0
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  
  INDEXES: email_verified, last_login, roles(is_admin, is_moderator), status
  TRIGGERS: update_timestamp, update_login_stats, user_create_related_records
}

user_profiles {
  user_id INTEGER PRIMARY KEY REFERENCES users(id) CASCADE
  phone TEXT
  phone_verified BOOLEAN DEFAULT false
  avatar_url TEXT
  bio TEXT
  company_name TEXT
  company_verified BOOLEAN DEFAULT false
  preferred_language TEXT DEFAULT 'en'
  timezone TEXT DEFAULT 'UTC'
  notification_settings TEXT DEFAULT '{}'  // JSON
  updated_at TIMESTAMP
  
  INDEXES: company_name, company_verified
  TRIGGERS: update_timestamp
}

user_finances {
  user_id INTEGER PRIMARY KEY REFERENCES users(id) CASCADE
  balance DECIMAL(10,2) DEFAULT 0
  balance_on_hold DECIMAL(10,2) DEFAULT 0
  total_earned DECIMAL(10,2) DEFAULT 0
  total_spent DECIMAL(10,2) DEFAULT 0
  total_withdrawn DECIMAL(10,2) DEFAULT 0
  subscription_plan TEXT CHECK IN ('free', 'standard', 'premium')
  subscription_expires_at TIMESTAMP
  subscription_auto_renew BOOLEAN DEFAULT true
  last_transaction_at TIMESTAMP
  updated_at TIMESTAMP
  
  TRIGGERS: update_timestamp, audit_balance_changes
}

user_loyalty {
  user_id INTEGER PRIMARY KEY REFERENCES users(id) CASCADE
  loyalty_points INTEGER DEFAULT 0
  loyalty_level INTEGER DEFAULT 1
  total_points_earned INTEGER DEFAULT 0
  total_points_spent INTEGER DEFAULT 0
  referral_code TEXT UNIQUE
  referred_by INTEGER REFERENCES users(id)
  referral_count INTEGER DEFAULT 0
  referral_earnings DECIMAL(10,2) DEFAULT 0
  achievements_unlocked TEXT DEFAULT '[]'  // JSON
  badges_earned TEXT DEFAULT '[]'  // JSON
  joined_loyalty_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  updated_at TIMESTAMP
  
  INDEXES: referral_code, referred_by, loyalty_level
  TRIGGERS: update_timestamp
}

user_api_access {
  id SERIAL PRIMARY KEY
  user_id INTEGER NOT NULL REFERENCES users(id) CASCADE
  api_key TEXT UNIQUE NOT NULL
  api_secret_hash TEXT NOT NULL
  name TEXT
  permissions TEXT DEFAULT '[]'  // JSON
  rate_limit INTEGER DEFAULT 1000
  is_active BOOLEAN DEFAULT true
  last_used_at TIMESTAMP
  expires_at TIMESTAMP
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  
  INDEXES: api_key, user_id, is_active
}

user_verification_tokens {
  id SERIAL PRIMARY KEY
  user_id INTEGER NOT NULL REFERENCES users(id) CASCADE
  token TEXT UNIQUE NOT NULL
  type TEXT CHECK IN ('email', 'phone', 'password_reset', 'api_activation')
  expires_at TIMESTAMP NOT NULL
  used_at TIMESTAMP
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  
  INDEXES: token, type, user_id
}

// 2. ПЛОЩАДКИ
platforms {
  id SERIAL PRIMARY KEY
  user_id INTEGER NOT NULL REFERENCES users(id) CASCADE
  name TEXT NOT NULL
  type TEXT CHECK IN ('website', 'telegram_channel', 'instagram', 'youtube', 'tiktok', ...)
  subtype TEXT
  url TEXT NOT NULL
  description TEXT
  status TEXT CHECK IN ('draft', 'pending_review', 'active', 'paused', 'suspended', 'rejected', 'archived')
  visibility TEXT CHECK IN ('public', 'private', 'unlisted')
  primary_category TEXT
  language TEXT DEFAULT 'en'
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  published_at TIMESTAMP
  deleted_at TIMESTAMP
  fts_vector TSVECTOR  // Полнотекстовый поиск
  
  INDEXES: user_status, type, category, fts_vector(GIN), deleted_at
  TRIGGERS: update_timestamp, platforms_fts_update, set_published_at, 
            platform_create_related_records, check_subscription_limits, audit_status_changes
}

platform_audience {
  platform_id INTEGER PRIMARY KEY REFERENCES platforms(id) CASCADE
  audience_size INTEGER DEFAULT 0 CHECK >= 0
  audience_daily_active INTEGER DEFAULT 0 CHECK >= 0
  audience_monthly_active INTEGER DEFAULT 0
  demographics_age TEXT DEFAULT '{}'  // JSON
  demographics_gender TEXT DEFAULT '{}'  // JSON
  demographics_location TEXT DEFAULT '{}'  // JSON
  audience_interests TEXT DEFAULT '[]'  // JSON
  audience_behaviors TEXT DEFAULT '[]'  // JSON
  engagement_rate DECIMAL(5,2)
  audience_quality_score DECIMAL(3,2)
  audience_verified BOOLEAN DEFAULT false
  verification_method TEXT
  verification_date TIMESTAMP
  last_updated TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  
  INDEXES: audience_size, audience_verified
}

platform_pricing {
  platform_id INTEGER PRIMARY KEY REFERENCES platforms(id) CASCADE
  pricing_model TEXT CHECK IN ('cpm', 'cpc', 'cpa', 'flat_rate', 'hybrid')
  currency TEXT CHECK IN ('USD', 'EUR', 'RUB', 'GBP')
  price_cpm DECIMAL(10,2)
  price_cpc DECIMAL(10,2)
  price_cpa DECIMAL(10,2)
  price_flat_daily DECIMAL(10,2)
  price_flat_weekly DECIMAL(10,2)
  price_flat_monthly DECIMAL(10,2)
  minimum_budget DECIMAL(10,2) DEFAULT 0
  minimum_duration_days INTEGER DEFAULT 1
  price_negotiable BOOLEAN DEFAULT false
  bulk_discount_rates TEXT DEFAULT '{}'  // JSON
  seasonal_pricing TEXT DEFAULT '{}'  // JSON
  price_range TEXT CHECK IN ('low', 'medium', 'high', 'premium')
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  
  INDEXES: pricing_model, price_range
  TRIGGERS: update_platform_price_range
}

platform_verification {
  platform_id INTEGER PRIMARY KEY REFERENCES platforms(id) CASCADE
  verification_status TEXT CHECK IN ('unverified', 'pending', 'verified', 'failed', 'expired')
  verification_level INTEGER DEFAULT 0
  ownership_verified BOOLEAN DEFAULT false
  analytics_verified BOOLEAN DEFAULT false
  audience_verified BOOLEAN DEFAULT false
  payment_verified BOOLEAN DEFAULT false
  verification_methods TEXT DEFAULT '[]'  // JSON
  verification_data TEXT DEFAULT '{}'  // JSON
  verification_code TEXT
  verification_attempts INTEGER DEFAULT 0
  last_verification_at TIMESTAMP
  verified_by INTEGER REFERENCES users(id)
  expires_at TIMESTAMP
  verification_documents TEXT DEFAULT '[]'  // JSON
  
  INDEXES: verification_status, verification_level
}

platform_performance {
  platform_id INTEGER PRIMARY KEY REFERENCES platforms(id) CASCADE
  total_impressions INTEGER DEFAULT 0
  total_clicks INTEGER DEFAULT 0
  total_conversions INTEGER DEFAULT 0
  total_revenue DECIMAL(10,2) DEFAULT 0
  avg_ctr DECIMAL(5,2)
  avg_conversion_rate DECIMAL(5,2)
  avg_engagement_rate DECIMAL(5,2)
  quality_score DECIMAL(3,2) DEFAULT 5.0
  trust_score DECIMAL(3,2) DEFAULT 5.0
  performance_score DECIMAL(3,2) DEFAULT 5.0
  rating DECIMAL(2,1) DEFAULT 0 CHECK BETWEEN 0 AND 5
  total_reviews INTEGER DEFAULT 0
  total_campaigns INTEGER DEFAULT 0
  active_campaigns_count INTEGER DEFAULT 0
  best_performing_month TEXT
  worst_performing_month TEXT
  performance_trend TEXT DEFAULT 'stable'
  last_calculated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  
  INDEXES: quality_score, rating, active_campaigns_count
  TRIGGERS: calculate_platform_quality_score
}

platform_moderation {
  platform_id INTEGER PRIMARY KEY REFERENCES platforms(id) CASCADE
  moderation_status TEXT CHECK IN ('pending', 'in_review', 'approved', 'rejected', 'requires_changes')
  moderation_priority TEXT CHECK IN ('low', 'normal', 'high', 'urgent')
  moderation_score DECIMAL(3,2)
  moderation_flags TEXT DEFAULT '[]'  // JSON
  content_issues TEXT DEFAULT '[]'  // JSON
  compliance_issues TEXT DEFAULT '[]'  // JSON
  moderation_history TEXT DEFAULT '[]'  // JSON
  total_reports INTEGER DEFAULT 0
  last_reported_at TIMESTAMP
  moderated_by INTEGER REFERENCES users(id)
  moderated_at TIMESTAMP
  moderation_notes TEXT
  next_review_date DATE
  
  INDEXES: moderation_status, moderation_priority
}

platform_ad_formats {
  platform_id INTEGER PRIMARY KEY REFERENCES platforms(id) CASCADE
  supports_banner BOOLEAN DEFAULT false
  supports_native BOOLEAN DEFAULT false
  supports_video BOOLEAN DEFAULT false
  supports_carousel BOOLEAN DEFAULT false
  supports_stories BOOLEAN DEFAULT false
  supports_audio BOOLEAN DEFAULT false
  banner_specs TEXT DEFAULT '{}'  // JSON
  video_specs TEXT DEFAULT '{}'  // JSON
  native_specs TEXT DEFAULT '{}'  // JSON
  content_restrictions TEXT DEFAULT '[]'  // JSON
  prohibited_industries TEXT DEFAULT '[]'  // JSON
  creative_guidelines_url TEXT
  requires_approval BOOLEAN DEFAULT true
  approval_time_hours INTEGER DEFAULT 24
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
}

platform_availability {
  platform_id INTEGER PRIMARY KEY REFERENCES platforms(id) CASCADE
  availability_type TEXT CHECK IN ('always', 'scheduled', 'seasonal')
  availability_schedule TEXT DEFAULT '{}'  // JSON
  timezone TEXT DEFAULT 'UTC'
  advance_booking_days INTEGER DEFAULT 1
  max_booking_duration_days INTEGER
  blackout_dates TEXT DEFAULT '[]'  // JSON
  booked_dates TEXT DEFAULT '[]'  // JSON
  auto_approve_bookings BOOLEAN DEFAULT false
  instant_booking_enabled BOOLEAN DEFAULT false
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
}

// 3. КАМПАНИИ
campaigns {
  id SERIAL PRIMARY KEY
  user_id INTEGER NOT NULL REFERENCES users(id) CASCADE
  external_id TEXT
  external_system TEXT
  title TEXT NOT NULL
  description TEXT
  objective TEXT CHECK IN ('brand_awareness', 'traffic', 'conversions', 'engagement', ...)
  budget_total DECIMAL(10,2) NOT NULL
  budget_daily DECIMAL(10,2)
  budget_spent DECIMAL(10,2) DEFAULT 0
  currency TEXT CHECK IN ('USD', 'EUR', 'RUB', 'GBP', 'CNY', 'JPY')
  start_date DATE NOT NULL
  end_date DATE NOT NULL
  status TEXT CHECK IN ('draft', 'pending_approval', 'active', 'paused', 'completed', 'rejected', 'archived')
  approval_status TEXT CHECK IN ('pending', 'approved', 'rejected', 'requires_changes')
  approval_notes TEXT
  approved_by INTEGER REFERENCES users(id)
  approved_at TIMESTAMP
  visibility TEXT CHECK IN ('public', 'private', 'unlisted')
  is_featured BOOLEAN DEFAULT false
  featured_until TIMESTAMP
  ai_generated BOOLEAN DEFAULT false
  ai_generation_data TEXT
  quality_score DECIMAL(3,2) CHECK BETWEEN 0 AND 10
  completion_rate DECIMAL(5,2) DEFAULT 0
  is_test_campaign BOOLEAN DEFAULT false
  requires_approval BOOLEAN DEFAULT true
  sync_enabled BOOLEAN DEFAULT false
  last_sync_at TIMESTAMP
  sync_status TEXT
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  launched_at TIMESTAMP
  completed_at TIMESTAMP
  deleted_at TIMESTAMP
  days_remaining INTEGER
  fts_vector TSVECTOR
  
  INDEXES: user_id, status, approval_status, budget_spent, quality_score, 
           dates(start_date, end_date), featured(is_featured, featured_until), 
           deleted_at, fts_vector(GIN)
  TRIGGERS: update_timestamp, campaigns_fts_update, set_launched_at, set_completed_at,
            update_days_remaining, campaign_create_related_records, notify_on_campaign_approved,
            award_loyalty_points_on_campaign_complete
}

campaign_targeting {
  campaign_id INTEGER PRIMARY KEY REFERENCES campaigns(id) CASCADE
  tags TEXT DEFAULT '[]'  // JSON
  primary_tag TEXT
  target_interests TEXT DEFAULT '[]'  // JSON
  target_audience TEXT DEFAULT '{}'  // JSON
  target_age_range TEXT DEFAULT '{}'  // JSON
  target_gender TEXT CHECK IN ('all', 'male', 'female', 'other')
  target_locations TEXT DEFAULT '[]'  // JSON
  excluded_locations TEXT DEFAULT '[]'  // JSON
  language_targeting TEXT DEFAULT '[]'  // JSON
  device_targeting TEXT DEFAULT '[]'  // JSON
  os_targeting TEXT DEFAULT '[]'  // JSON
  browser_targeting TEXT DEFAULT '[]'  // JSON
  behavioral_targeting TEXT DEFAULT '{}'  // JSON
  retargeting_enabled BOOLEAN DEFAULT false
  retargeting_settings TEXT DEFAULT '{}'  // JSON
  brand_safety_enabled BOOLEAN DEFAULT true
  blocked_categories TEXT DEFAULT '[]'  // JSON
  blocked_domains TEXT DEFAULT '[]'  // JSON
  content_category TEXT
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  
  INDEXES: target_gender, primary_tag
  TRIGGERS: update_timestamp, campaigns_fts_tags_update
}

campaign_creatives {
  campaign_id INTEGER PRIMARY KEY REFERENCES campaigns(id) CASCADE
  creative_assets TEXT DEFAULT '[]'  // JSON
  creative_rotation TEXT CHECK IN ('even', 'optimized', 'sequential')
  landing_url TEXT
  utm_parameters TEXT DEFAULT '{}'  // JSON
  deep_links TEXT DEFAULT '{}'  // JSON
  ab_testing_enabled BOOLEAN DEFAULT false
  ab_variants TEXT DEFAULT '[]'  // JSON
  ab_winner_variant TEXT
  ab_confidence_level DECIMAL(5,2)
  ab_test_end_date DATE
  ad_formats TEXT DEFAULT '[]'  // JSON
  video_settings TEXT DEFAULT '{}'  // JSON
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  
  TRIGGERS: update_timestamp
}

campaign_optimization {
  campaign_id INTEGER PRIMARY KEY REFERENCES campaigns(id) CASCADE
  auto_optimization_enabled BOOLEAN DEFAULT false
  optimization_goal TEXT CHECK IN ('clicks', 'conversions', 'impressions', 'reach', 'engagement', 'video_views')
  bid_strategy TEXT CHECK IN ('manual', 'auto_lowest_cost', 'auto_target_cost', 'maximize_conversions', 'target_roas')
  bid_amount DECIMAL(10,4)
  target_cpa DECIMAL(10,2)
  target_roas DECIMAL(5,2)
  optimization_rules TEXT DEFAULT '[]'  // JSON
  ml_optimization_enabled BOOLEAN DEFAULT false
  ml_model_version TEXT
  optimization_history TEXT DEFAULT '[]'  // JSON
  last_optimization_at TIMESTAMP
  ai_recommendations TEXT DEFAULT '[]'  // JSON
  recommendations_applied TEXT DEFAULT '[]'  // JSON
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  
  INDEXES: auto_optimization_enabled, optimization_goal
  TRIGGERS: update_timestamp
}

campaign_performance {
  campaign_id INTEGER PRIMARY KEY REFERENCES campaigns(id) CASCADE
  impressions_total INTEGER DEFAULT 0
  clicks_total INTEGER DEFAULT 0
  conversions_total INTEGER DEFAULT 0
  cost_per_click DECIMAL(10,4) DEFAULT 0
  cost_per_conversion DECIMAL(10,2) DEFAULT 0
  revenue_generated DECIMAL(10,2) DEFAULT 0
  conversion_tracking_enabled BOOLEAN DEFAULT false
  conversion_tracking_code TEXT
  tracking_pixel_url TEXT
  conversion_goal TEXT
  conversion_value DECIMAL(10,2)
  analytics_dashboard_url TEXT
  performance_metrics TEXT DEFAULT '{}'  // JSON
  metrics_history TEXT DEFAULT '[]'  // JSON
  best_performing_creative TEXT
  best_performing_platform TEXT
  total_platforms_count INTEGER DEFAULT 0
  active_platforms_count INTEGER DEFAULT 0
  pending_platforms_count INTEGER DEFAULT 0
  last_updated TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  
  INDEXES: active_platforms_count, impressions_total, conversions_total
}

campaign_scheduling {
  campaign_id INTEGER PRIMARY KEY REFERENCES campaigns(id) CASCADE
  schedule_type TEXT CHECK IN ('continuous', 'dayparting', 'custom')
  schedule_settings TEXT DEFAULT '{}'  // JSON
  frequency_cap_enabled BOOLEAN DEFAULT false
  frequency_cap_amount INTEGER
  frequency_cap_period TEXT CHECK IN ('hour', 'day', 'week', 'month')
  auto_start BOOLEAN DEFAULT false
  auto_stop BOOLEAN DEFAULT false
  auto_renew BOOLEAN DEFAULT false
  renewal_budget DECIMAL(10,2)
  renewal_period TEXT CHECK IN ('daily', 'weekly', 'monthly')
  pause_conditions TEXT DEFAULT '{}'  // JSON
  resume_conditions TEXT DEFAULT '{}'  // JSON
  report_schedule TEXT CHECK IN ('none', 'daily', 'weekly', 'monthly')
  report_recipients TEXT DEFAULT '[]'  // JSON
  last_report_sent_at TIMESTAMP
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  
  INDEXES: schedule_type, report_schedule
  TRIGGERS: update_timestamp
}

campaign_platforms {
  id SERIAL PRIMARY KEY
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) CASCADE
  platform_id INTEGER NOT NULL REFERENCES platforms(id) CASCADE
  status TEXT CHECK IN ('pending', 'approved', 'active', 'paused', 'completed', 'cancelled', 'rejected')
  start_date DATE NOT NULL
  end_date DATE NOT NULL
  actual_start_date DATE
  actual_end_date DATE
  agreed_price DECIMAL(10,2) NOT NULL
  pricing_model TEXT CHECK IN ('cpm', 'cpc', 'cpa', 'flat_rate', 'hybrid')
  pricing_details TEXT DEFAULT '{}'  // JSON
  currency TEXT DEFAULT 'USD'
  paid_amount DECIMAL(10,2) DEFAULT 0
  payment_status TEXT CHECK IN ('pending', 'partial', 'paid', 'refunded')
  impressions INTEGER DEFAULT 0
  clicks INTEGER DEFAULT 0
  conversions INTEGER DEFAULT 0
  spent_amount DECIMAL(10,2) DEFAULT 0
  ad_format TEXT
  ad_content TEXT DEFAULT '{}'  // JSON
  targeting_settings TEXT DEFAULT '{}'  // JSON
  platform_approved BOOLEAN DEFAULT false
  platform_approved_at TIMESTAMP
  platform_approved_by INTEGER REFERENCES users(id)
  rejection_reason TEXT
  notes TEXT
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  created_by INTEGER NOT NULL REFERENCES users(id)
  
  UNIQUE(campaign_id, platform_id, start_date, end_date)
  INDEXES: campaign_id, platform_id, status, payment_status, dates(start_date, end_date),
           active_dates WHERE status='active'
  TRIGGERS: update_timestamp, update_campaign_platform_counts, notify_on_platform_booked
}

// 4. ТЕГИ И СВЯЗИ
tags {
  id SERIAL PRIMARY KEY
  name TEXT UNIQUE NOT NULL
  category TEXT CHECK IN ('interest', 'demographic', 'behavior', 'industry', 'other')
  description TEXT
  usage_count INTEGER DEFAULT 0
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  slug TEXT UNIQUE
  is_active BOOLEAN DEFAULT true
  parent_id INTEGER REFERENCES tags(id)
  metadata JSONB DEFAULT '{}'
  ai_confidence DECIMAL(3,2)
  popularity_score DECIMAL(5,2) DEFAULT 0
  last_used_at TIMESTAMP
  
  INDEXES: name, usage_count DESC
}

tag_relations {
  tag1_id INTEGER REFERENCES tags(id) CASCADE
  tag2_id INTEGER REFERENCES tags(id) CASCADE
  strength DECIMAL(3,2) DEFAULT 0.50
  relation_type TEXT DEFAULT 'related'
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  
  PRIMARY KEY(tag1_id, tag2_id)
  CHECK(tag1_id < tag2_id)
  INDEXES: tag1_id, tag2_id, strength DESC
}

campaign_tags {
  campaign_id INTEGER REFERENCES campaigns(id) CASCADE
  tag_id INTEGER REFERENCES tags(id) CASCADE
  relevance_score DECIMAL(3,2) DEFAULT 1.00
  added_by TEXT CHECK IN ('user', 'ai', 'moderator')
  added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  
  PRIMARY KEY(campaign_id, tag_id)
  INDEXES: tag_id, relevance_score DESC
}

platform_tags {
  platform_id INTEGER REFERENCES platforms(id) CASCADE
  tag_id INTEGER REFERENCES tags(id) CASCADE
  relevance_score DECIMAL(3,2) DEFAULT 1.00
  added_by TEXT CHECK IN ('user', 'ai', 'moderator')
  added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  
  PRIMARY KEY(platform_id, tag_id)
  INDEXES: platform_id, tag_id
  TRIGGERS: increment_tag_usage_on_insert, decrement_tag_usage_on_delete
}

tag_history {
  id SERIAL PRIMARY KEY
  entity_type TEXT CHECK IN ('campaign', 'platform')
  entity_id INTEGER NOT NULL
  tag_id INTEGER NOT NULL
  action TEXT CHECK IN ('added', 'removed')
  performed_by INTEGER REFERENCES users(id)
  performed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  reason TEXT
}

tag_suggestions {
  id SERIAL PRIMARY KEY
  entity_type TEXT NOT NULL
  entity_id INTEGER NOT NULL
  suggested_tags JSONB NOT NULL
  confidence_scores JSONB NOT NULL
  status TEXT DEFAULT 'pending'
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  reviewed_at TIMESTAMP
  reviewed_by INTEGER REFERENCES users(id)
}

// 5. ФИНАНСЫ И ТРАНЗАКЦИИ
transactions {
  id SERIAL PRIMARY KEY
  type TEXT CHECK IN ('deposit', 'withdrawal', 'campaign_payment', 'platform_earning', 
                      'refund', 'fee', 'subscription', 'loyalty_purchase')
  status TEXT CHECK IN ('pending', 'processing', 'completed', 'failed', 'cancelled', 'reversed')
  from_user_id INTEGER REFERENCES users(id) CASCADE
  to_user_id INTEGER REFERENCES users(id) CASCADE
  campaign_id INTEGER REFERENCES campaigns(id) CASCADE
  platform_id INTEGER REFERENCES platforms(id) CASCADE
  booking_id INTEGER REFERENCES campaign_platforms(id) CASCADE
  amount DECIMAL(10,2) NOT NULL
  currency TEXT DEFAULT 'USD' NOT NULL
  description TEXT
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  processed_at TIMESTAMP
  
  INDEXES: from_user_id/to_user_id, status, type, created_at, pending WHERE status='pending'
  TRIGGERS: hold_funds_on_transaction_create, update_user_balances_on_transaction_complete,
            release_hold_on_transaction_failure
}

transaction_details {
  transaction_id INTEGER PRIMARY KEY REFERENCES transactions(id) CASCADE
  platform_fee_amount DECIMAL(10,2) DEFAULT 0
  platform_fee_rate DECIMAL(5,2)
  payment_processor_fee DECIMAL(10,2) DEFAULT 0
  tax_amount DECIMAL(10,2) DEFAULT 0
  payment_method TEXT
  payment_processor TEXT
  external_transaction_id TEXT
  metadata TEXT DEFAULT '{}'  // JSON
  ip_address TEXT
  device_fingerprint TEXT
  risk_score DECIMAL(3,2)
  fraud_check_result TEXT
}

// 6. ДОПОЛНИТЕЛЬНЫЕ ТАБЛИЦЫ
notifications {
  id SERIAL PRIMARY KEY
  user_id INTEGER NOT NULL REFERENCES users(id) CASCADE
  type TEXT NOT NULL
  channel TEXT CHECK IN ('in_app', 'email', 'sms', 'push')
  title TEXT NOT NULL
  message TEXT NOT NULL
  action_url TEXT
  status TEXT CHECK IN ('pending', 'sent', 'delivered', 'read', 'failed')
  priority TEXT CHECK IN ('low', 'normal', 'high', 'urgent')
  data TEXT DEFAULT '{}'  // JSON
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  sent_at TIMESTAMP
  read_at TIMESTAMP
  expires_at TIMESTAMP
  
  INDEXES: user_id/status WHERE status!='read', priority/created_at, 
           unread WHERE status NOT IN ('read','failed')
}

reviews {
  id SERIAL PRIMARY KEY
  reviewer_id INTEGER NOT NULL REFERENCES users(id)
  entity_type TEXT CHECK IN ('platform', 'campaign', 'user')
  entity_id INTEGER NOT NULL
  rating INTEGER CHECK BETWEEN 1 AND 5
  title TEXT
  content TEXT
  status TEXT CHECK IN ('pending', 'approved', 'rejected', 'hidden')
  is_verified_purchase BOOLEAN DEFAULT false
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  
  INDEXES: entity(entity_type, entity_id, status), reviewer_id
  TRIGGERS: update_platform_rating_on_review, update_platform_rating_on_review_status_change
}

audit_log {
  id SERIAL PRIMARY KEY
  user_id INTEGER REFERENCES users(id)
  action TEXT NOT NULL
  entity_type TEXT NOT NULL
  entity_id INTEGER
  old_values TEXT  // JSON
  new_values TEXT  // JSON
  ip_address TEXT
  user_agent TEXT
  session_id TEXT
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  
  INDEXES: user_id, entity(entity_type, entity_id), action
}

migrations {
  id SERIAL PRIMARY KEY
  filename TEXT UNIQUE NOT NULL
  executed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
}

// ПРЕДСТАВЛЕНИЯ (VIEWS)

active_campaign_placements {
  SELECT cp.*, c.title, c.budget_total, p.name, p.type, p.url,
         pa.audience_size, u1.username AS advertiser, u2.username AS platform_owner
  FROM campaign_platforms cp
  JOIN campaigns c, platforms p, platform_audience pa, users u1, users u2
  WHERE cp.status = 'active' AND CURRENT_DATE BETWEEN start_date AND end_date
}

active_campaigns_with_metrics {
  SELECT c.*, cp.impressions_total, cp.clicks_total, cp.conversions_total,
         cp.active_platforms_count, CTR, conversion_rate, ct.primary_tag, ct.tags
  FROM campaigns c
  LEFT JOIN campaign_performance cp, campaign_targeting ct
  WHERE c.status = 'active' AND deleted_at IS NULL 
        AND CURRENT_DATE BETWEEN start_date AND end_date
}

active_subscriptions {
  SELECT u.*, uf.subscription_plan, uf.subscription_expires_at,
         CASE WHEN expires_at > CURRENT_TIMESTAMP THEN 1 ELSE 0 END AS is_active
  FROM users u JOIN user_finances uf
  WHERE subscription_plan != 'free'
}

active_verified_platforms {
  SELECT p.*, pa.audience_size, pa.engagement_rate, pv.verification_status,
         pm.moderation_status, pp.rating, pp.quality_score, u.username, u.email,
         COUNT(cp.*) AS total_bookings
  FROM platforms p
  JOIN users u, platform_audience pa, platform_verification pv, 
       platform_moderation pm, platform_performance pp
  LEFT JOIN campaign_platforms cp
  WHERE p.status = 'active' AND pm.moderation_status = 'approved' 
        AND p.deleted_at IS NULL AND pv.verification_status = 'verified'
}

campaigns_pending_moderation {
  SELECT c.*, ct.primary_tag, ct.target_audience, cc.landing_url,
         u.username, u.email
  FROM campaigns c
  LEFT JOIN campaign_targeting ct, campaign_creatives cc, users u
  WHERE c.approval_status = 'pending' AND c.deleted_at IS NULL
  ORDER BY c.created_at
}

platform_statistics {
  SELECT COUNT(DISTINCT platforms), COUNT(active), COUNT(verified),
         AVG(rating), AVG(quality_score), AVG(trust_score),
         SUM(audience_size), SUM(total_revenue)
  FROM platforms p
  LEFT JOIN platform_verification pv, platform_performance pp, platform_audience pa
  WHERE p.deleted_at IS NULL
}

user_full_info {
  SELECT u.*, up.*, uf.*, ul.*
  FROM users u
  LEFT JOIN user_profiles up, user_finances uf, user_loyalty ul
}

// ФУНКЦИИ (STORED PROCEDURES)

// Триггерные функции
update_timestamp() → NEW.updated_at = CURRENT_TIMESTAMP
update_user_login_stats() → NEW.login_count++ при изменении last_login_at
audit_user_balance_changes() → запись в audit_log при изменении баланса
audit_platform_status_changes() → запись в audit_log при изменении статуса

// Автоматическое создание связанных записей
user_create_related_records() → создать user_profiles, user_finances, user_loyalty
platform_create_related_records() → создать все platform_* записи
campaign_create_related_records() → создать все campaign_* записи

// Полнотекстовый поиск
campaigns_fts_trigger() → обновить fts_vector из title + description + tags
platforms_fts_trigger() → обновить fts_vector из name + description
campaign_targeting_update_fts() → обновить fts_vector кампании при изменении тегов

// Бизнес-логика кампаний
set_campaign_launched_at() → установить launched_at при status='active'
set_campaign_completed_at() → установить completed_at при status='completed'
update_campaign_days_remaining() → пересчитать оставшиеся дни
award_loyalty_points_on_campaign_complete() → начислить 1% от budget_spent

// Бизнес-логика площадок
set_platform_published_at() → установить published_at при status='active'
check_subscription_limits_on_platform_create() → проверить лимиты free плана (3 площадки)
update_platform_price_range() → установить low/medium/high/premium по ценам

// Счетчики и статистика
update_campaign_platform_counts() → обновить счетчики в campaign_performance
increment_tag_usage_on_platform_tag_insert() → usage_count++
decrement_tag_usage_on_platform_tag_delete() → usage_count--
update_platform_rating_on_review() → пересчитать рейтинг при новом отзыве

// Финансовые операции
hold_funds_on_transaction_create() → увеличить balance_on_hold
update_user_balances_on_transaction_complete() → списать/начислить средства
// ПРОДОЛЖЕНИЕ ФУНКЦИЙ (STORED PROCEDURES)

// Финансовые операции (продолжение)
release_hold_on_transaction_failure() → уменьшить balance_on_hold при failed/cancelled

// Уведомления
notify_on_campaign_approved() → создать уведомление при одобрении кампании
notify_on_platform_booked() → уведомить владельца площадки о бронировании

// Расчеты качества
calculate_platform_quality_score() → {
  NEW.quality_score = (
    (rating * 2) + 
    (CASE WHEN avg_ctr > 2 THEN 10 ELSE avg_ctr * 5) +
    (CASE WHEN avg_conversion_rate > 5 THEN 10 ELSE avg_conversion_rate * 2)
  ) / 3
}

calculate_user_rating(user_id) → {
  AVG(platform_performance.rating, campaign_performance.quality_score/2)
  DEFAULT 5.0
}

// Утилиты
jsonb_update(target, updates) → target || updates

// ИНДЕКСЫ (ДЕТАЛИЗАЦИЯ)

// Пользователи
users: email_verified, last_login_at, (is_admin, is_moderator), status
user_profiles: company_name, company_verified  
user_loyalty: referral_code, referred_by, loyalty_level
user_api_access: api_key, user_id, is_active
user_verification_tokens: token, type, user_id

// Площадки
platforms: (user_id, status), type, primary_category, deleted_at WHERE NULL, fts_vector GIN
platform_audience: audience_size, audience_verified
platform_pricing: pricing_model, price_range
platform_verification: verification_status, verification_level
platform_performance: quality_score, rating, active_campaigns_count
platform_moderation: moderation_status, moderation_priority
platform_tags: platform_id, tag_id

// Кампании
campaigns: user_id, status, approval_status, budget_spent, quality_score,
          (start_date, end_date), (is_featured, featured_until),
          deleted_at WHERE NULL, fts_vector GIN
campaign_targeting: target_gender, primary_tag
campaign_optimization: auto_optimization_enabled, optimization_goal
campaign_performance: active_platforms_count, impressions_total, conversions_total
campaign_scheduling: schedule_type, report_schedule
campaign_platforms: campaign_id, platform_id, status, payment_status,
                   (start_date, end_date), active_dates WHERE status='active'
campaign_tags: tag_id, relevance_score DESC

// Финансы
transactions: (from_user_id, to_user_id), status, type, created_at,
             pending WHERE status='pending'

// Другие
notifications: (user_id, status) WHERE status!='read', (priority, created_at),
              unread WHERE status NOT IN ('read','failed')
reviews: (entity_type, entity_id, status), reviewer_id
audit_log: user_id, (entity_type, entity_id), action
tags: name, usage_count DESC
tag_relations: tag1_id, tag2_id, strength DESC

// ОГРАНИЧЕНИЯ И ПРАВИЛА

// CHECK ограничения
- users.status IN ('active', 'suspended', 'banned')
- platforms.type IN ('website', 'telegram_channel', 'instagram', ...)
- platforms.status IN ('draft', 'pending_review', 'active', 'paused', ...)
- campaigns.objective IN ('brand_awareness', 'traffic', 'conversions', ...)
- campaigns.quality_score BETWEEN 0 AND 10
- platform_performance.rating BETWEEN 0 AND 5
- tag_relations CHECK (tag1_id < tag2_id)
- reviews.rating BETWEEN 1 AND 5

// UNIQUE ограничения
- users: username, email
- tags: name, slug
- user_loyalty: referral_code
- user_api_access: api_key
- user_verification_tokens: token
- campaign_platforms: (campaign_id, platform_id, start_date, end_date)
- migrations: filename

// FOREIGN KEY каскады
- Все связи с users(id) → CASCADE DELETE
- Все связи с platforms(id) → CASCADE DELETE  
- Все связи с campaigns(id) → CASCADE DELETE
- Все связи с tags(id) → CASCADE DELETE
- Связи модераторов/админов → SET NULL

// ТРИГГЕРЫ (СВОДКА)

// Автоматические timestamp
- Все таблицы с updated_at → update_timestamp()

// Создание связанных записей
- users INSERT → user_create_related_records()
- platforms INSERT → platform_create_related_records()
- campaigns INSERT → campaign_create_related_records()

// Полнотекстовый поиск
- campaigns INSERT/UPDATE → campaigns_fts_update()
- platforms INSERT/UPDATE → platforms_fts_update()
- campaign_targeting UPDATE tags → campaign_targeting_update_fts()

// Статусы и даты
- campaigns UPDATE status='active' → set_campaign_launched_at()
- campaigns UPDATE status='completed' → set_campaign_completed_at()
- platforms UPDATE status='active' → set_platform_published_at()
- campaigns INSERT/UPDATE dates → update_campaign_days_remaining()

// Финансы
- user_finances UPDATE balance → audit_user_balance_changes()
- transactions INSERT → hold_funds_on_transaction_create()
- transactions UPDATE status='completed' → update_user_balances_on_transaction_complete()
- transactions UPDATE status IN ('failed','cancelled') → release_hold_on_transaction_failure()

// Счетчики
- campaign_platforms INSERT → update_campaign_platform_counts()
- campaign_platforms DELETE → update_campaign_platform_counts_on_delete()
- campaign_platforms UPDATE status → update_campaign_platform_counts_on_status_change()
- platform_tags INSERT → increment_tag_usage_on_platform_tag_insert()
- platform_tags DELETE → decrement_tag_usage_on_platform_tag_delete()

// Рейтинги и оценки
- platform_performance UPDATE → calculate_platform_quality_score()
- reviews INSERT → update_platform_rating_on_review()
- reviews UPDATE status → update_platform_rating_on_review_status_change()

// Уведомления
- campaigns UPDATE approval_status='approved' → notify_on_campaign_approved()
- campaign_platforms INSERT → notify_on_platform_booked()

// Лояльность
- campaigns UPDATE status='completed' → award_loyalty_points_on_campaign_complete()

// Проверки и аудит
- platforms INSERT → check_subscription_limits_on_platform_create()
- platforms UPDATE status → audit_platform_status_changes()
- platform_pricing UPDATE prices → update_platform_price_range()

// МИГРАЦИИ И ВЕРСИОНИРОВАНИЕ

migrations {
  - Хранит выполненные SQL файлы миграций
  - Предотвращает повторное выполнение через UNIQUE(filename)
  - Автоматическая timestamp выполнения
}

// ОПТИМИЗАЦИЯ И ПРОИЗВОДИТЕЛЬНОСТЬ

1. Индексы на foreign keys для JOIN операций
2. Составные индексы для частых WHERE условий
3. Частичные индексы (WHERE deleted_at IS NULL)
4. GIN индексы для полнотекстового поиска
5. JSONB вместо TEXT для JSON полей (в будущем)
6. Материализованные представления для сложной статистики
7. Партиционирование больших таблиц (transactions, audit_log)

// БЕЗОПАСНОСТЬ

1. Все пароли хешированы (bcrypt)
2. API ключи с хешированными секретами
3. Токены с ограниченным сроком действия
4. Аудит критических операций
5. Row Level Security для мультитенантности
6. Prepared statements через $1, $2 параметры

// МАСШТАБИРОВАНИЕ

1. Read replicas для чтения
2. Connection pooling (20 соединений)
3. Кеширование на уровне приложения
4. Асинхронные задачи для тяжелых операций
5. Очередь сообщений для уведомлений
6. CDN для статических файлов креативов

// РЕЗЕРВНОЕ КОПИРОВАНИЕ

1. Ежедневные полные бэкапы
2. Continuous archiving (WAL)
3. Point-in-time recovery
4. Географическая репликация
5. Тестирование восстановления

// МОНИТОРИНГ

1. Медленные запросы (> 100ms)
2. Блокировки и deadlocks
3. Размер таблиц и индексов
4. Активные соединения
5. Производительность триггеров
6. Очередь транзакций