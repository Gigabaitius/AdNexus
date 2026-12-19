# Platform Models

Модели для работы с площадками в системе AdNexus.

## Структура

```
/platform/
├── platformModel.js              # Основная модель площадки
├── platformAudienceModel.js      # Модель аудитории
├── platformPricingModel.js       # Модель ценообразования
├── platformPerformanceModel.js   # Модель производительности
├── platformModerationModel.js    # Модель модерации
├── platformVerificationModel.js  # Модель верификации
├── platformAdFormatsModel.js     # Модель форматов рекламы
├── platformAvailabilityModel.js  # Модель доступности
└── index.js                      # Экспорт всех моделей
```

## Использование

### Импорт моделей

```javascript
// Импорт отдельной модели
const { PlatformModel } = require('./models/platform');

// Импорт всех моделей
const platformModels = require('./models/platform');
```

### Основные операции

#### Создание площадки

```javascript
// Создаем основную площадку
const platform = await PlatformModel.create({
  user_id: 123,
  name: 'My Platform',
  type: 'website',
  url: 'https://example.com'
});

// Создаем связанные записи
await PlatformAudienceModel.create(platform.id, {
  audience_size: 100000,
  demographics_age: { '18-24': 30, '25-34': 40, '35+': 30 }
});

await PlatformPricingModel.create(platform.id, {
  pricing_model: 'cpm',
  price_cpm: 10.50,
  currency: 'USD'
});
```

#### Поиск площадок

```javascript
// Поиск по различным критериям
const results = await PlatformModel.search({
  query: 'technology',
  type: 'website',
  minAudience: 10000,
  priceRange: 'medium'
}, {
  page: 1,
  limit: 20
});

// Поиск доступных площадок
const available = await PlatformAvailabilityModel.findAvailable(
  new Date('2024-01-01'),
  new Date('2024-01-07')
);
```

#### Управление площадкой

```javascript
// Обновление статуса
await PlatformModel.updateStatus(platformId, 'active');

// Верификация
const code = await PlatformVerificationModel.generateVerificationCode(
  platformId, 
  'meta_tag'
);

// Модерация
await PlatformModerationModel.updateStatus(
  platformId,
  'approved',
  moderatorId,
  'Platform meets all requirements'
);
```

#### Метрики и аналитика

```javascript
// Обновление метрик
await PlatformPerformanceModel.updateMetrics(platformId, {
  impressions: 1000,
  clicks: 50,
  conversions: 5,
  revenue: 100.50
});

// Расчет оценок
const qualityScore = await PlatformPerformanceModel.calculateQualityScore(platformId);
const trustScore = await PlatformPerformanceModel.calculateTrustScore(platformId);
```

### Миграция с монолитной модели

При миграции с старой монолитной модели `platformModel.js`:

1. **Импорты**: Замените импорт старой модели на новые
   ```javascript
   // Было
   const Platform = require('./models/platformModel');
   
   // Стало
   const { 
     PlatformModel,
     PlatformAudienceModel,
     PlatformPricingModel 
   } = require('./models/platform');
   ```

2. **Вызовы методов**: Используйте соответствующие модели
   ```javascript
   // Было
   const audience = await Platform.getAudience(platformId);
   
   // Стало
   const audience = await PlatformAudienceModel.findByPlatformId(platformId);
   ```

3. **Создание площадок**: Создавайте связанные записи отдельно
   ```javascript
   // Создаем основную запись
   const platform = await PlatformModel.create(platformData);
   
   // Создаем связанные записи
   await Promise.all([
     PlatformAudienceModel.create(platform.id, audienceData),
     PlatformPricingModel.create(platform.id, pricingData),
     PlatformPerformanceModel.create(platform.id),
     PlatformModerationModel.create(platform.id),
     PlatformVerificationModel.create(platform.id),
     PlatformAdFormatsModel.create(platform.id, formatsData),
     PlatformAvailabilityModel.create(platform.id, availabilityData)
   ]);
   ```

## Схема базы данных

### platforms (основная таблица)
- `id`: Primary key
- `user_id`: ID владельца
- `name`: Название площадки
- `type`: Тип площадки
- `url`: URL площадки
- `status`: Статус площадки
- И другие базовые поля

### platform_audience
- `platform_id`: Foreign key to platforms
- `audience_size`: Размер аудитории
- `demographics_*`: Демографические данные
- `audience_interests`: Интересы аудитории

### platform_pricing
- `platform_id`: Foreign key to platforms
- `pricing_model`: Модель ценообразования
- `price_*`: Цены для разных моделей
- `bulk_discount_rates`: Скидки за объем

### platform_performance
- `platform_id`: Foreign key to platforms
- `quality_score`: Оценка качества
- `trust_score`: Оценка доверия
- `total_*`: Накопленные метрики

### platform_moderation
- `platform_id`: Foreign key to platforms
- `moderation_status`: Статус модерации
- `moderation_flags`: Флаги модерации
- `content_issues`: Проблемы с контентом

### platform_verification
- `platform_id`: Foreign key to platforms
- `verification_status`: Статус верификации
- `verification_level`: Уровень верификации
- `verification_methods`: Методы верификации

### platform_ad_formats
- `platform_id`: Foreign key to platforms
- `supports_*`: Поддерживаемые форматы
- `*_specs`: Спецификации форматов
- `content_restrictions`: Ограничения контента

### platform_availability
- `platform_id`: Foreign key to platforms
- `availability_type`: Тип доступности
- `booked_dates`: Забронированные даты
- `blackout_dates`: Недоступные периоды

## Best Practices

1. **Транзакции**: При создании площадки используйте транзакции для атомарности
2. **Кэширование**: Кэшируйте часто запрашиваемые данные (метрики, рейтинги)
3. **Индексы**: Убедитесь в наличии индексов на часто используемых полях
4. **Валидация**: Всегда валидируйте входные данные перед сохранением
5. **Логирование**: Логируйте важные операции (верификация, модерация)

## Тестирование

```javascript
// Пример теста
describe('PlatformModel', () => {
  it('should create platform with all related data', async () => {
    const platformData = {
      user_id: 1,
      name: 'Test Platform',
      type: 'website',
      url: 'https://test.com'
    };
    
    const platform = await PlatformModel.create(platformData);
    expect(platform).toBeDefined();
    expect(platform.id).toBeDefined();
    
    // Проверяем создание связанных записей
    const audience = await PlatformAudienceModel.findByPlatformId(platform.id);
    expect(audience).toBeDefined();
  });
});
```

## Поддержка

При возникновении вопросов обращайтесь к основной документации проекта или создавайте issue в репозитории.
```

## Итоговая структура

После реализации всех файлов структура каталога `/backend/models/platform/` будет выглядеть следующим образом:

```
/backend/models/platform/
├── platformModel.js              # ✅ Основная модель (CRUD, поиск)
├── platformAudienceModel.js      # ✅ Работа с аудиторией
├── platformPricingModel.js       # ✅ Ценообразование и расчеты
├── platformPerformanceModel.js   # ✅ Метрики и производительность
├── platformModerationModel.js    # ✅ Модерация
├── platformVerificationModel.js  # ✅ Верификация площадок
├── platformAdFormatsModel.js     # ✅ Форматы рекламы
├── platformAvailabilityModel.js  # ✅ Доступность и бронирование
├── index.js                      # ✅ Экспорт всех моделей
└── README.md                     # ✅ Документация
```

Эта архитектура обеспечивает:
- **Модульность**: Каждая модель отвечает за свою область
- **Масштабируемость**: Легко добавлять новые модели
- **Читаемость**: Понятная структура и документация
- **Переиспользование**: Общие методы в BaseModel
- **Согласованность**: Единообразный API для всех моделей