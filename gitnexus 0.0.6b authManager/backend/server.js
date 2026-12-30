// *project*/backend/server.js
/**
 * @fileoverview Главный файл сервера Express
 * @module server
 */

const { database } = require('./config/database');
const { runMigrations } = require('./migrations/migrationRunner');
const express = require("express");
const cors = require("cors");
const path = require("path"); // Встроенный модуль Node.js для работы с путями
const fs = require('fs'); // Встроенный модуль Node.js для работы с файловой системой
const UserModel = require('./models/user/userModel');
const AuthService = require('./services/user/authService');
const { createUserSchema } = require('./validation/userSchemas');

// Импорт middleware
const errorHandler = require('./middleware/errorHandler');
const morgan = require('morgan'); // Добавим логирование HTTP запросов

/** Создание директории для логов если она не существует
 * 
 */
const logsDir = path.join(__dirname, 'logs');
if (!fs.existsSync(logsDir)) {
    fs.mkdirSync(logsDir, { recursive: true }); // recursive: true создаст все промежуточные папки
    console.log(`Создана директория для логов: ${logsDir}`);
}

// Импорт маршрутов
const userRoutes = require("./routes/userRoutes");
const authRoutes = require("./routes/authRoutes");
const campaignRoutes = require('./routes/campaignRoutes');
const tagRoutes = require('./routes/tagRoutes');
const platformRoutes = require('./routes/platformRoutes');

// Создание экземпляра Express-приложения
const app = express();
app.use(require('./middleware/pilot').network);
const PORT = process.env.PORT || 3000;

/** Настройка middleware
 *  CORS для кросс-доменных запросов
 */
app.use(cors());

// Парсинг JSON в теле запросов
app.use(express.json());

// Never log query strings or referrers containing form fields.
app.use(morgan((tokens, req, res) =>
    [tokens.method(req, res), req.path, tokens.status(req, res), tokens['response-time'](req, res)].join(' '),
    { stream: fs.createWriteStream(path.join(logsDir, 'access.log'), { flags: 'a' }) }));

app.get('/', (req, res) => res.redirect('/pages/index.html'));

// Статические файлы (frontend)
app.use(express.static(path.join(__dirname, '../frontend')));

/** Регистрация API маршрутов
 * 
 */
app.use("/api", authRoutes);
app.use("/api/users", userRoutes);
app.use('/api/campaigns', campaignRoutes);
app.use('/api/tags', tagRoutes);
app.use('/api/platforms', platformRoutes);
app.use('/api/notifications', require('./routes/notificationRoutes'));

/** Обработчик для несуществующих маршрутов (404)
 * 
 * Должен быть ПОСЛЕ всех маршрутов, но ПЕРЕД errorHandler
 */
app.use((req, res, next) => {
    const error = new Error(`Маршрут ${req.path} не найден`);
    error.statusCode = 404;
    error.isOperational = true; // Помечаем как операционную ошибку
    next(error); // Передаем в errorHandler для логирования
});

/** Глобальный обработчик ошибок
 * 
 * ВАЖНО: Должен быть последним middleware
 */
app.use(errorHandler);

async function createInitialAdmin() {
    const { ADMIN_USERNAME: username, ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env;
    if (!username || await UserModel.findByUsername(username)) return;
    if (!email || !password) throw new Error('ADMIN_EMAIL and ADMIN_PASSWORD are required');
    const fields = await createUserSchema.validateAsync({
        username, email, password, is_admin: true, is_moderator: true
    });
    await AuthService.register(fields, {}, false);
}

async function startServer(port = PORT, host) {
    const { SECRET_KEY, JWT_REFRESH_SECRET } = process.env;
    if (!SECRET_KEY || !JWT_REFRESH_SECRET || SECRET_KEY === JWT_REFRESH_SECRET) {
        throw new Error('Set distinct SECRET_KEY and JWT_REFRESH_SECRET in backend/.env');
    }
    await runMigrations();
    await createInitialAdmin();
    return new Promise((resolve, reject) => {
        const server = app.listen(port, host, () => {
            console.log('AdNexus listening on port', server.address().port);
            resolve(server);
        });
        server.once('error', reject);
    });
}

if (require.main === module) {
    startServer().then(server => {
        require('./services/campaign/deadlines').start(server);
    }).catch(async error => {
        console.error('Failed to start server:', error.message);
        process.exitCode = 1;
        await database.close();
    });
}

module.exports = { app, startServer };
