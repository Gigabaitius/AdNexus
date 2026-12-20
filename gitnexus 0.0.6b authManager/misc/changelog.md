## 0.0.6c — запуск и сессии

- Сервер применяет миграции PostgreSQL до открытия порта. SQLite больше не требуется.
- Вход, регистрация, обновление и выход используют общий клиент. После обновления войдите заново.
- Веб-клиент получает токен обновления через HttpOnly cookie. Для API сохранена выдача пары токенов в JSON.
- Добавлена страница аккаунта. Панель администратора создаёт пользователей через отдельный защищённый маршрут.
- Инструкции для Windows и порядок тестирования приведены в README.md в корне репозитория.

16.08.2025 - 0.0.5-Ω
//Разделена сущность кампании

16.08.2025 - 0.0.5a - Split
// Произведено дробление таблицы и модели для users
// Добавлен сервисный слой для users
// Планируется дробление и сервисный слой для всех сущностей.

14.08.2025 - 0.0.4b - Platforms
// Произведена миграция для создания таблицы платформ v2
// Добавлены связи между таблицами, триггеры, виды

// Добавлена модель для таблицы платформ v2:
backend\models\platformModelV2.js

0.0.4 - Platforms

// migrations
// Произведена миграция для создания таблицы платформ v1

// Добавлены:
backend\models\platformModel.js
backend\controllers\platformController.js
backend\routes\platformRoutes.js
backend\validators\platformValidation.js

// Базовый функционал активен


0.0.3 - Campaigns

// Campaigns are working, beta

// *project*/frontend/js/admin.js
// Исправляем получение userData в начале файла (строки 16-29)
// Добавлены проверки user_id и авторизации в saveCampaign
// Добавлены отладочные логи 35 541

// *project*/backend/controllers/campaignController.js - Create Campaign
// Добавлены проверки наличия user_id, продублировано получение

// *project*/backend/middleware/authMiddleware.js 
// - authMiddleware
// Нормализована структура user-объекта для распутывания req.user.user_id и req.user.id
//
// - requireAdmin/Moderator
// Исправлено сравнение поля прав с единицей, неактуальное после нормализации user-объекта 

// *project*/frontend/ccs/layout.js
// Добавлены глобальные стили для модальных окон