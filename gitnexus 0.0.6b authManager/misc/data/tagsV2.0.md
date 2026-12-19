## 🔍 Анализ бизнес-потребности

### Заявленная потребность
Реализовать систему тегирования для эффективного поиска и автоматического подбора площадок для рекламных кампаний.

### Реальная проблема
- **Точность таргетинга**: Рекламодатели теряют до 40% бюджета на нерелевантных площадках
- **Скорость подбора**: Ручной поиск площадок занимает 2-4 часа на кампанию
- **Масштабирование**: Невозможно эффективно работать с 1000+ площадок без автоматизации
- **Качество матчинга**: 60% размещений не достигают целевых KPI из-за неточного таргетинга

### Стейкхолдеры и их интересы
1. **Рекламодатели**: Найти максимально релевантные площадки за минимальное время
2. **Владельцы площадок**: Быть найденными целевой аудиторией рекламодателей
3. **Платформа AdNexus**: Увеличить количество успешных сделок и комиссию
4. **AI-система**: Получить структурированные данные для обучения

### 📊 Анализ текущего процесса (AS-IS)

### Текущая структура БД для тегов
```sql
tags {
  id, name, category, usage_count, slug, 
  is_active, parent_id, ai_confidence, 
  popularity_score
}

tag_relations {
  tag1_id, tag2_id, strength, relation_type
}

campaign_tags / platform_tags {
  entity_id, tag_id, relevance_score, added_by
}
```

### Проблемы текущей реализации
1. **Плоская структура**: Нет четкой иерархии и типизации тегов
2. **Отсутствие весов**: Все теги равнозначны в поиске
3. **Нет контекста**: Теги не учитывают намерение пользователя
4. **Слабые связи**: relation_type не типизирован, strength субъективен

### 🚀 Предлагаемое решение (TO-BE)

### 📋 Архитектура системы тегирования

```markdown
## 🏗️ Структура тегов

### 1. ИЕРАРХИЯ ТИПОВ ТЕГОВ
```
TAG_TYPES = {
  META: {
    priority: 1,
    weight: 0.5,
    examples: ['website', 'telegram', 'video_ad', 'banner_ad']
  },
  CATEGORY: {
    priority: 2, 
    weight: 1.0,
    examples: ['technology', 'fashion', 'finance', 'gaming']
  },
  OBJECT: {
    priority: 3,
    weight: 2.0,
    examples: ['iphone', 'nike_shoes', 'bitcoin', 'fortnite']
  },
  ATTRIBUTE: {
    priority: 4,
    weight: 0.8,
    examples: ['premium', 'budget', 'eco_friendly', 'luxury']
  },
  AUDIENCE: {
    priority: 5,
    weight: 1.5,
    examples: ['millennials', 'parents', 'developers', 'students']
  }
}
```

### 2. РАСШИРЕННАЯ СХЕМА БД
```sql
-- Основная таблица тегов (расширенная)
tags {
  id SERIAL PRIMARY KEY
  name TEXT UNIQUE NOT NULL
  display_name TEXT NOT NULL
  tag_type TEXT CHECK IN ('meta', 'category', 'object', 'attribute', 'audience')
  category TEXT  -- для обратной совместимости
  parent_id INTEGER REFERENCES tags(id)
  hierarchy_level INTEGER DEFAULT 0
  description TEXT
  synonyms TEXT[] DEFAULT '{}'
  usage_count INTEGER DEFAULT 0
  weight DECIMAL(3,2) DEFAULT 1.00
  is_active BOOLEAN DEFAULT true
  is_auto_applicable BOOLEAN DEFAULT true
  min_confidence DECIMAL(3,2) DEFAULT 0.70
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  metadata JSONB DEFAULT '{}'
  
  INDEXES: name, tag_type, parent_id, hierarchy_level, weight DESC
}

-- Расширенные связи между тегами
tag_relations {
  tag1_id INTEGER REFERENCES tags(id) CASCADE
  tag2_id INTEGER REFERENCES tags(id) CASCADE
  relation_type TEXT CHECK IN (
    'parent_child',      -- иерархическая связь
    'synonym',           -- синонимы
    'related',          -- тематически связаны
    'co_occurrence',    -- часто встречаются вместе
    'exclusive',        -- взаимоисключающие
    'implies',          -- один подразумевает другой
    'audience_overlap'  -- пересечение аудиторий
  )
  strength DECIMAL(3,2) DEFAULT 0.50 CHECK BETWEEN 0 AND 1
  confidence DECIMAL(3,2) DEFAULT 0.80
  auto_generated BOOLEAN DEFAULT false
  evidence_count INTEGER DEFAULT 0
  last_calculated TIMESTAMP
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  
  PRIMARY KEY(tag1_id, tag2_id, relation_type)
  CHECK(tag1_id < tag2_id)
  INDEXES: (tag1_id, relation_type), (tag2_id, relation_type), strength DESC
}

-- Контексты использования тегов
tag_contexts {
  id SERIAL PRIMARY KEY
  tag_id INTEGER REFERENCES tags(id) CASCADE
  context_type TEXT CHECK IN ('campaign', 'platform', 'search', 'recommendation')
  context_data JSONB NOT NULL
  usage_count INTEGER DEFAULT 1
  success_rate DECIMAL(5,2)
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  
  INDEXES: (tag_id, context_type), usage_count DESC
}

-- Кластеры тегов для ML
tag_clusters {
  id SERIAL PRIMARY KEY
  cluster_name TEXT NOT NULL
  cluster_type TEXT CHECK IN ('semantic', 'behavioral', 'performance')
  centroid_tag_id INTEGER REFERENCES tags(id)
  member_tags INTEGER[] NOT NULL
  cluster_strength DECIMAL(3,2)
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  
  INDEXES: cluster_type, centroid_tag_id
}
```

### 3. АЛГОРИТМЫ ПОДБОРА

```javascript
// БАЗОВЫЙ АЛГОРИТМ MATCHING SCORE
function calculateMatchingScore(campaignTags, platformTags) {
  let score = 0;
  let weights = {
    exact_match: 3.0,      // Полное совпадение
    parent_match: 2.0,     // Совпадение с родителем
    sibling_match: 1.5,    // Совпадение с соседом
    related_match: 1.0,    // Связанные теги
    cluster_match: 0.5     // Теги из одного кластера
  };
  
  // 1. Прямые совпадения
  for (let cTag of campaignTags) {
    for (let pTag of platformTags) {
      if (cTag.id === pTag.id) {
        score += weights.exact_match * cTag.weight * pTag.relevance_score;
      }
    }
  }
  
  // 2. Иерархические совпадения
  score += calculateHierarchicalMatch(campaignTags, platformTags, weights);
  
  // 3. Связанные теги
  score += calculateRelatedMatch(campaignTags, platformTags, weights);
  
  // 4. Кластерные совпадения
  score += calculateClusterMatch(campaignTags, platformTags, weights);
  
  // 5. Нормализация (0-100)
  return Math.min(100, score / campaignTags.length * 10);
}

// РАСШИРЕННЫЙ АЛГОРИТМ С ML
function calculateSmartMatchingScore(campaign, platform) {
  let baseScore = calculateMatchingScore(campaign.tags, platform.tags);
  
  // Исторические данные
  let historicalPerformance = getHistoricalPerformance(
    campaign.tags, 
    platform.type,
    platform.audience
  );
  
  // Контекстуальные факторы
  let contextScore = calculateContextScore({
    campaign_objective: campaign.objective,
    platform_engagement: platform.engagement_rate,
    audience_overlap: calculateAudienceOverlap(campaign, platform),
    budget_match: isPriceRangeCompatible(campaign, platform)
  });
  
  // Финальный скор с весами
  return {
    total: baseScore * 0.5 + historicalPerformance * 0.3 + contextScore * 0.2,
    breakdown: {
      tag_match: baseScore,
      historical: historicalPerformance,
      context: contextScore
    },
    confidence: calculateConfidence(campaign, platform),
    explanation: generateMatchExplanation(campaign, platform)
  };
}
```

### 4. ПРОЦЕССЫ ТЕГИРОВАНИЯ

```markdown
## 🔄 ПРОЦЕСС: Тегирование кампании

УЧАСТНИКИ:
- Рекламодатель: создает кампанию, выбирает теги
- AI-система: предлагает теги на основе описания
- Модератор: проверяет и корректирует теги

ШАГИ:
1. [Ввод данных о продукте] → [Парсинг ключевых слов] (10 сек)
   - Проблемы: неструктурированное описание
   - Решение: NLP анализ + предобученная модель

2. [AI предлагает теги] → [Ранжированный список] (5 сек)
   - Алгоритм: TF-IDF + историческая релевантность
   - Вывод: топ-10 тегов с confidence score

3. [Пользователь выбирает] → [Финальный набор] (30 сек)
   - UI: автокомплит + популярные в категории
   - Валидация: мин. 3, макс. 10 тегов

4. [Модерация] → [Утвержденные теги] (2 мин)
   - Авто-проверка: запрещенные слова, релевантность
   - Ручная: для кампаний >$1000

```

### 5. IMPLEMENTATION ROADMAP

```markdown
## 📅 Фазы внедрения

### Фаза 1: MVP тегирования (2 недели)
- [ ] Миграция на новую структуру БД
- [ ] Базовый UI для выбора тегов
- [ ] Простой алгоритм exact match
- [ ] API endpoints для CRUD операций

### Фаза 2: Иерархия и связи (3 недели)
- [ ] Импорт начального словаря тегов (500+)
- [ ] Построение иерархии категорий
- [ ] Алгоритм hierarchical matching
- [ ] UI для навигации по иерархии

### Фаза 3: Автоматизация (1 месяц)
- [ ] Интеграция NLP для анализа описаний
- [ ] Автогенерация tag_relations
- [ ] Обучение на исторических данных
- [ ] A/B тестирование алгоритмов

### Фаза 4: Оптимизация (ongoing)
- [ ] Кластеризация тегов
- [ ] Персонализация под пользователя
- [ ] Real-time обновление весов
- [ ] Интеграция внешних данных
```

### ✅ Рекомендации по внедрению

### 1. Начальное наполнение тегов
```python
# Источники для импорта:
- Google Ads категории (1000+ тегов)
- Facebook interests (5000+ тегов) 
- IAB категории (500+ тегов)
- Яндекс.Директ тематики (300+ тегов)

# Приоритет создания:
1. Мета-теги платформ (20 тегов)
2. Топ-50 категорий бизнеса
3. Топ-200 брендов/продуктов
4. Демографические теги (30)
5. Поведенческие теги (50)
```

### 2. UI/UX принципы
- **Мультивыбор с подсказками**: показывать related tags
- **Визуальная иерархия**: дерево или облако тегов
- **Умный поиск**: с учетом синонимов и опечаток
- **Превью результатов**: показ 3-5 подходящих площадок

### 3. Защита от злоупотреблений
- Лимит тегов на сущность: 3-15
- Модерация новых тегов
- Автоудаление неиспользуемых (6 мес)
- Блокировка спам-тегов

### 💡 Инновационные возможности

### 1. Динамические теги
- Сезонные: `summer_sale`, `black_friday`
- Трендовые: на основе Google Trends
- Событийные: `olympics_2024`, `euro_2024`

### 2. Композитные теги
- Автосоздание: `tech` + `students` = `tech_students`
- Вес = произведение весов компонентов

### 3. Negative теги
- Исключение аудиторий: `NOT:alcohol`, `NOT:gambling`
- Повышение brand safety

### 4. Геотеги
- Автоматические на основе IP/языка
- Иерархия: страна → регион → город

Эта система обеспечит точный таргетинг, быстрый поиск и заложит фундамент для AI-оптимизации платформы.


### 🎯 Детальное объяснение системы Matching Score

### 📊 Что такое Matching Score?

**Matching Score** - это числовая оценка от 0 до 100, показывающая насколько хорошо рекламная кампания подходит для конкретной площадки.

```
0-20:   Очень плохое совпадение (не рекомендуется)
21-40:  Слабое совпадение (возможно, не эффективно)  
41-60:  Среднее совпадение (может сработать)
61-80:  Хорошее совпадение (рекомендуется)
81-100: Отличное совпадение (приоритет для размещения)
```






















## 🏗️ Структура тегов: Иерархия и связи

#### 1. **Родительские теги (Parent tags)**
```
Технологии (parent)
├── Смартфоны (child)
│   ├── iPhone
│   ├── Samsung Galaxy
│   └── Xiaomi
├── Ноутбуки (child)
│   ├── MacBook
│   ├── ThinkPad
│   └── Gaming laptops
└── Умный дом (child)
    ├── Alexa
    └── Google Home
```

**Как работает:**
- Если кампания про iPhone, а площадка помечена тегом "Смартфоны" → это parent match
- Вес совпадения = 2.0 (меньше чем exact match, но все еще высокий)

#### 2. **Соседние теги (Sibling tags)**
```
Спорт
├── Футбол     ← sibling
├── Баскетбол  ← sibling  
└── Теннис     ← sibling
```

**Пример:**
- Кампания: реклама футбольных бутс (тег "Футбол")
- Площадка: спортивный блог (теги "Баскетбол", "Теннис")
- Логика: аудитория интересуется спортом → может заинтересоваться футболом
- Вес = 1.5

#### 3. **Кластеры тегов**
Это группы тегов, которые часто встречаются вместе или имеют схожую аудиторию.

```
Кластер "Здоровый образ жизни":
- Фитнес
- Правильное питание  
- Йога
- Веганство
- Марафоны

Кластер "Люксовые товары":
- Rolex
- Mercedes
- Премиум недвижимость
- Яхты
- Частная авиация
```

### 🔢 Детальный разбор подсчета Score

```javascript
// ПРИМЕР РАСЧЕТА
Кампания: Фитнес-браслет
Теги кампании: ["фитнес"(вес 2.0), "технологии"(вес 1.0), "здоровье"(вес 1.5)]

Площадка: Блог о беге
Теги площадки: ["бег"(релевантность 0.9), "марафоны"(0.8), "здоровье"(0.7)]

РАСЧЕТ:
1. Exact match (полное совпадение):
   - "здоровье" есть в обоих
   - Score += 3.0 * 1.5 * 0.7 = 3.15

2. Parent match (родительское совпадение):
   - "бег" является child для "фитнес"
   - Score += 2.0 * 2.0 * 0.9 = 3.6

3. Sibling match (соседнее совпадение):
   - Нет прямых соседей

4. Related match (связанные теги):
   - "марафоны" related to "фитнес" (strength 0.7)
   - Score += 1.0 * 2.0 * 0.8 * 0.7 = 1.12

5. Cluster match (кластерное совпадение):
   - Все теги в кластере "Здоровый образ жизни"
   - Score += 0.5 * количество_совпадений = 1.5

ИТОГО: (3.15 + 3.6 + 1.12 + 1.5) / 3 теги * 10 = 31.2 (нормализованный)
```

### 📈 Алгоритмы подбора - подробное объяснение

#### 1. **calculateHierarchicalMatch** - Иерархический подбор
```javascript
function calculateHierarchicalMatch(campaignTags, platformTags, weights) {
  let score = 0;
  
  for (let cTag of campaignTags) {
    for (let pTag of platformTags) {
      // Проверяем родителя
      if (cTag.parent_id === pTag.id) {
        // Кампания более специфична чем площадка - хорошо!
        score += weights.parent_match * cTag.weight * pTag.relevance * 1.2;
      }
      else if (pTag.parent_id === cTag.id) {
        // Площадка более специфична - тоже неплохо
        score += weights.parent_match * cTag.weight * pTag.relevance * 0.8;
      }
      // Проверяем общего родителя (siblings)
      else if (cTag.parent_id === pTag.parent_id && cTag.parent_id !== null) {
        score += weights.sibling_match * cTag.weight * pTag.relevance;
      }
    }
  }
  return score;
}
```

**Пример работы:**
- Кампания: "iPhone 15" (parent: "iPhone" → "Смартфоны")
- Площадка про "Смартфоны" → parent match с бонусом 1.2x
- Площадка про "Samsung" → sibling match (общий parent "Смартфоны")

#### 2. **calculateRelatedMatch** - Подбор по связям
```javascript
function calculateRelatedMatch(campaignTags, platformTags, weights) {
  let score = 0;
  
  for (let cTag of campaignTags) {
    // Получаем все связанные теги
    let relatedTags = getRelatedTags(cTag.id);
    
    for (let related of relatedTags) {
      for (let pTag of platformTags) {
        if (related.tag_id === pTag.id) {
          // Учитываем силу связи
          score += weights.related_match * 
                  cTag.weight * 
                  pTag.relevance * 
                  related.strength; // 0.1 - 1.0
        }
      }
    }
  }
  return score;
}
```

**Типы связей и их сила:**
- `synonym` (0.95): "авто" ↔ "автомобиль"
- `implies` (0.85): "беременность" → "материнство"
- `co_occurrence` (0.7): "кофе" ↔ "десерты"
- `audience_overlap` (0.6): "геймеры" ↔ "аниме"

#### 3. **calculateClusterMatch** - Кластерный подбор
```javascript
function calculateClusterMatch(campaignTags, platformTags, weights) {
  let score = 0;
  
  // Находим кластеры для тегов кампании
  let campaignClusters = getClustersForTags(campaignTags);
  let platformClusters = getClustersForTags(platformTags);
  
  // Проверяем пересечения кластеров
  for (let cCluster of campaignClusters) {
    for (let pCluster of platformClusters) {
      if (cCluster.id === pCluster.id) {
        // Чем больше тегов из одного кластера, тем выше score
        let overlapCount = countTagsInCluster(campaignTags, cCluster);
        score += weights.cluster_match * overlapCount * cCluster.strength;
      }
    }
  }
  return score;
}
```

**Пример кластеров:**
```
Кластер "Молодые родители":
- детские товары (сильная связь 0.9)
- игрушки (0.85)
- детское питание (0.9)
- коляски (0.8)
- семейные автомобили (0.6)
- ипотека (0.5)
```

### 🎯 Практическое применение Score

#### 1. **Сортировка результатов**
```sql
SELECT p.*, calculateMatchingScore(campaign_id, p.id) as match_score
FROM platforms p
WHERE p.status = 'active'
ORDER BY match_score DESC
LIMIT 20;
```

#### 2. **Фильтрация по минимальному порогу**
```javascript
const MIN_SCORE_THRESHOLD = 40; // Не показываем плохие совпадения

platforms = platforms.filter(p => p.matchScore >= MIN_SCORE_THRESHOLD);
```

#### 3. **Ценообразование на основе Score**
```javascript
// Площадки с высоким score могут запрашивать премиум
if (matchScore > 80) {
  suggestedPrice = basePrice * 1.3; // +30% за отличное совпадение
} else if (matchScore > 60) {
  suggestedPrice = basePrice * 1.1; // +10% за хорошее совпадение
}
```

#### 4. **Автоматическое одобрение**
```javascript
// Автоматически одобряем размещения с высоким score
if (matchScore > 85 && platform.trustScore > 8) {
  booking.status = 'auto_approved';
  booking.requiresManualReview = false;
}
```

### 📊 Визуализация для пользователя

```markdown
🎯 Рекомендуемые площадки для вашей кампании "Фитнес-браслет":

1. ⭐⭐⭐⭐⭐ TechFitness Blog (Score: 92/100)
   ✓ Точное совпадение: технологии, фитнес
   ✓ Аудитория: 89% интересуются носимыми устройствами
   💰 Рекомендуемая ставка: $45 CPM

2. ⭐⭐⭐⭐ Runners World (Score: 78/100)
   ✓ Связанные интересы: бег → фитнес
   ✓ Похожая аудитория: спортсмены-любители
   💰 Рекомендуемая ставка: $38 CPM

3. ⭐⭐⭐ Healthy Lifestyle Magazine (Score: 65/100)
   ✓ Общий кластер: здоровый образ жизни
   ~ Более широкая аудитория
   💰 Рекомендуемая ставка: $32 CPM
```

### 🔧 Настройка весов под бизнес-задачи

```javascript
// Для performance-кампаний
const PERFORMANCE_WEIGHTS = {
  exact_match: 5.0,     // Критично важны точные совпадения
  parent_match: 1.5,    // Менее важны общие категории
  related_match: 0.5    // Почти не учитываем
};

// Для brand awareness кампаний  
const AWARENESS_WEIGHTS = {
  exact_match: 2.0,     // Не так критично
  parent_match: 3.0,    // Важнее охват категории
  cluster_match: 2.0    // Важны смежные аудитории
};
```

Эта система позволяет находить не только очевидные совпадения, но и скрытые возможности для эффективного размещения рекламы.

















## 🎯 Прояснение: Два разных типа Score

Отличное замечание! Действительно, я упоминал два **разных** типа score, которые важно не путать:

### 1️⃣ **Matching Score** (Динамический, для пары)
```javascript
// Это оценка совместимости КОНКРЕТНОЙ кампании с КОНКРЕТНОЙ площадкой
matchingScore = calculateMatchingScore(campaign_id: 123, platform_id: 456)
// Результат: 78/100 - означает, что кампания 123 подходит площадке 456 на 78%

// Хранится временно или вычисляется на лету
// НЕ хранится в БД постоянно
```

### 2️⃣ **Quality Score / Platform Score** (Статический, собственный параметр площадки)
```sql
-- Это СОБСТВЕННАЯ оценка качества площадки, независимая от кампаний
platform_performance {
  platform_id: 456,
  quality_score: 7.5,    -- Общее качество площадки (0-10)
  trust_score: 8.2,      -- Надежность площадки
  performance_score: 6.8  -- Эффективность рекламы
}
```

### 📊 Детальное сравнение

| Характеристика | Matching Score | Quality Score |
|----------------|----------------|---------------|
| **Для чего** | Пара кампания↔площадка | Только площадка |
| **Когда вычисляется** | При поиске/рекомендации | Периодически (раз в день) |
| **Хранение** | Кеш/временно | В БД постоянно |
| **Зависит от** | Совпадения тегов, таргетинга | Истории, отзывов, метрик |
| **Диапазон** | 0-100 | 0-10 |
| **Изменчивость** | Новое для каждой кампании | Медленно меняется |

### 🔍 Примеры использования

#### Matching Score (динамический):
```javascript
// При поиске площадок для кампании "iPhone 15"
async function findPlatformsForCampaign(campaignId) {
  const platforms = await Platform.findActive();
  
  // Для КАЖДОЙ площадки вычисляем уникальный score
  const results = platforms.map(platform => ({
    platform,
    matchingScore: calculateMatchingScore(campaignId, platform.id),
    estimatedCTR: predictCTR(campaignId, platform.id)
  }));
  
  // Сортируем по matching score
  return results
    .filter(r => r.matchingScore > 40)
    .sort((a, b) => b.matchingScore - a.matchingScore);
}

// Результат:
[
  { platform: "TechBlog", matchingScore: 92 },    // Отлично для iPhone
  { platform: "GadgetReview", matchingScore: 85 }, // Хорошо для iPhone  
  { platform: "FashionBlog", matchingScore: 15 }   // Плохо для iPhone
]
```

#### Quality Score (статический):
```javascript
// Вычисляется для площадки независимо от кампаний
async function updatePlatformQualityScore(platformId) {
  const metrics = await getPlatformMetrics(platformId);
  
  const qualityScore = calculateQuality({
    verificationLevel: metrics.verificationLevel,      // 0-4 → 0-3 балла
    audienceEngagement: metrics.engagementRate,        // 0-20% → 0-2 балла
    userRating: metrics.avgRating,                     // 1-5 → 0-2 балла
    campaignPerformance: metrics.avgCampaignCTR,       // CTR → 0-2 балла
    platformAge: metrics.monthsSinceCreated            // Возраст → 0-1 балл
  });
  
  // Сохраняем в БД
  await PlatformPerformance.update(platformId, { 
    quality_score: qualityScore,  // например: 7.5/10
    last_calculated_at: new Date()
  });
}
```

### 🎨 Как они работают вместе

```javascript
// При финальной рекомендации учитываются ОБА score
function calculateFinalRecommendation(campaign, platform) {
  const matchingScore = calculateMatchingScore(campaign.id, platform.id);
  const qualityScore = platform.performance.quality_score;
  
  // Комбинированная оценка
  const finalScore = {
    total: (matchingScore * 0.7 + qualityScore * 10 * 0.3) / 100,
    matching: matchingScore,        // Насколько подходят друг другу
    quality: qualityScore,          // Насколько хороша площадка вообще
    risk: calculateRisk(platform),  // Дополнительные факторы
    
    // Рекомендация
    recommendation: getRecommendationLevel(matchingScore, qualityScore)
  };
  
  return finalScore;
}

// Пример результата:
{
  total: 0.83,              // 83% - отличный вариант
  matching: 85,             // Теги и аудитория совпадают на 85%
  quality: 7.8,             // Площадка качественная (7.8/10)
  risk: "low",              // Низкий риск
  recommendation: "highly_recommended"
}
```

### 📈 Визуализация для пользователя

```markdown
🎯 Площадка: TechBlog Pro

СОВМЕСТИМОСТЬ С ВАШЕЙ КАМПАНИЕЙ:
████████████████░░░░ 85/100 - Отличное совпадение
- ✅ Точные теги: технологии, гаджеты
- ✅ Целевая аудитория: 78% совпадение
- ⚠️ Географи: частичное покрытие

ОБЩЕЕ КАЧЕСТВО ПЛОЩАДКИ:
███████████████░░░░░ 7.8/10
- ⭐ Рейтинг: 4.5/5 (142 отзыва)
- 📊 Ср. CTR: 2.8% (выше среднего)
- ✓ Верификация: Уровень 3/4
- 📈 Стабильная аудитория: 50K/мес
```

### 🤔 Почему НЕ используем средний Matching Score?

Средний matching score всех кампаний для площадки был бы **бесполезен**, потому что:

1. **Разные ниши** - Площадка про технологии будет иметь низкий score с fashion-кампаниями
2. **Искажение оценки** - Популярные площадки получали бы низкий средний score из-за нецелевых кампаний
3. **Потеря контекста** - Score имеет смысл только в контексте конкретной пары

### 📊 Итоговая схема

```
                    ┌─────────────────┐
                    │    Кампания     │
                    │  Tags: [A,B,C]  │
                    └────────┬────────┘
                             │
                    ┌────────▼────────┐
                    │ Matching Score  │ ← Вычисляется для пары
                    │   85/100        │    (не хранится в БД)
                    └────────┬────────┘
                             │
┌────────────────┐  ┌────────▼────────┐  ┌─────────────────┐
│ Trust Score    │  │    Площадка     │  │ Quality Score   │
│   8.2/10       ├──┤  Tags: [B,C,D]  ├──┤    7.5/10       │
└────────────────┘  └─────────────────┘  └─────────────────┘
      ↑                                            ↑
      └────────────────────────────────────────────┘
              Постоянные характеристики площадки
                    (хранятся в БД)
```

Таким образом, **Matching Score** - это "химия" между конкретными кампанией и площадкой, а **Quality Score** - это "репутация" самой площадки.