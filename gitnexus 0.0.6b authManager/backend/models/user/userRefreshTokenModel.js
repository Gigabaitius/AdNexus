const BaseModel = require('../BaseModel');
const { ValidationError, NotFoundError } = require('../../utils/errors');
const crypto = require('crypto');
const logger = require('../../utils/logger');
const { SYSTEM, MODEL_LIMITS } = require('../../constants');

class RefreshTokenModel extends BaseModel {
    static tableName = 'user_refresh_tokens';


    /**
     * Создаёт новый refresh token
     * @param {number} userId - ID пользователя
     * @param {string} token - Оригинальный JWT токен
     * @param {Object} info - Дополнительная информация
     * @returns {Promise<Object>} Созданная запись
     */
    static async createRefreshToken(userId, token, info = {}) {
        const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
        const tokenUniqueId = crypto.randomBytes(16).toString('hex');

        const createdAt = new Date();
        console.log(`RToken created at: ${createdAt}`);
        const expiresAt = new Date(createdAt.getTime() + MODEL_LIMITS.USER.REFRESH_TOKEN_DURATION);
        console.log(`RToken expires at: ${expiresAt}`);
        const ip_address = info.ip_address;

        // 📱 Подготовка device_info для JSON поля
        const deviceInfo = {
            userAgent: info.userAgent || null,
            browser: info.browser || null,
            os: info.os || null,
            device: info.device || null,
            // Можно парсить User-Agent здесь с помощью библиотеки
        };

        try {
            const created = await super.create({
                user_id: userId,
                token: tokenHash,
                expires_at: expiresAt.toISOString(),
                is_revoked: false,
                device_info: JSON.stringify(deviceInfo),
                ip_address: info.ipAdress || null, //TODO: разобраться с IP
                token_unique_id: tokenUniqueId
            });

            logger.info(`Refresh token created`, {
                userId,
                tokenUniqueId,
                expires_at: expiresAt.toISOString(),
                deviceInfo: deviceInfo.userAgent
            })

            return {
                id: created.id,
                userId: created.user_id,
                refreshToken: token,
                expiresAt: created.expires_at,
                deviceInfo: created.device_info
            }
        }
        catch (error) {
            logger.error('Failed to create refresh token',
                {
                    userId,
                    error: error.message,
                    stack: error.stack
                });

            // 🎯 Специфичные ошибки для лучшего debugging
            if (error.code === '23505') {  // unique_violation
                throw new ValidationError('Token already exists');
            }

            throw error;
        }
    }

    /**
     * Находит токен по его значению
     * @param {string} token - Оригинальный токен
     * @returns {Promise<Object|null>} Найденная запись
     */
    static async findByToken(token) {
        const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
        const query = `
            SELECT * FROM ${this.tableName}
            WHERE token = $1
                AND is_revoked = false
                AND expires_at > CURRENT_TIMESTAMP
        `;

        return await this.safeQuery('get', query, [tokenHash]);
    }

    /**
     * Находит токен по его uniqueId
     * @param {string} tokenId - уникальная запись токена
     * @returns {Promise<Object|null>} Найденная запись
     */
    static async findByTokenId(tokenId) {
        const query = `
            SELECT * FROM ${this.tableName}
            WHERE token_unique_id = $1
                AND is_revoked = false
                AND expires_at > CURRENT_TIMESTAMP
        `;

        return await this.safeQuery('get', query, [tokenId]);
    }

    /**
    * Помечает токен как использованный
    * @param {string} token - Токен для обновления
    * @returns {Promise<Object>} Обновлённая запись
    */
    static async markAsUsed(tokenUniqueId) {
        
        const query = `
            UPDATE ${this.tableName}
            SET last_used_at = CURRENT_TIMESTAMP
            WHERE token_unique_id = $1
            RETURNING * 
        `;

        const result = await this.safeQuery('get', query, [tokenUniqueId]);
        if (!result) {
            throw new NotFoundError('Refresh token not found');
        }
        return result;
    }

    /**
     * Отзывает (инвалидирует) токен
     * @param {string} token - Токен для отзыва
     * @returns {Promise<boolean>} Успешность операции
     */
    static async revoke(token) {
        const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

        const query = `
            UPDATE ${this.tableName}
            SET is_revoked = TRUE
            WHERE token = $1
            RETURNING id
        `;

        const result = await this.safeQuery('get', query, [tokenHash]);

        if (!result) {
            throw new NotFoundError('Refresh token not found');
        }

        logger.info('Refresh token revoked', { tokenId: result.id });

        return true;
    }

    /**
     * Отзывает все токены пользователя
     * @param {number} userId - ID пользователя
     * @returns {Promise<number>} Количество отозванных токенов
     */
    static async revokeAllUserTokens(userId) {
        const query = `
            UPDATE ${this.tableName}
            SET is_revoked = TRUE
            WHERE user_id = $1 AND is_revoked = FALSE
        `;

        const result = await this.safeQuery('run', query, [userId]);

        logger.info('All user tokens revoked', {
            userId,
            count: result.changes
        });

        return result.changes;
    }

    /**
     * Удаляет истекшие токены
     * @returns {Promise<number>} Количество удалённых токенов
     */
    static async cleanupExpired() {
        const query = `
            DELETE FROM ${this.tableName}
            WHERE expires_at < CURRENT_TIMESTAMP
                OR (is_revoked = TRUE AND created_at < CURRENT_TIMESTAMP - INTERVAL '7 days')
        `;

        const result = await this.safeQuery('run', query);

        if (result.changes > 0) {
            logger.info('Expired refresh tokens cleaned', {
                count: result.changes
            });
        }

        return result.changes;
    }

    /**
     * Получает активные сессии пользователя
     * @param {number} userId - ID пользователя
     * @returns {Promise<Array>} Массив активных сессий
     */
    static async getActiveSessions(userId) {
        const query = `
            SELECT 
                id,
                token_unique_id,
                device_info,
                ip_address,
                created_at,
                last_used_at,
                expires_at
            FROM ${this.tableName}
            WHERE user_id = $1 
                AND is_revoked = FALSE 
                AND expires_at > CURRENT_TIMESTAMP
            ORDER BY last_used_at DESC NULLS LAST, created_at DESC
        `;

        const sessions = await this.safeQuery('all', query, [userId]);

        // Парсим JSON device_info
        return sessions.map(session => ({
            ...session,
            device_info: typeof session.device_info === 'string'
                ? JSON.parse(session.device_info)
                : session.device_info
        }));
    }

    /**
     * Получает активные сессии пользователя
     * @param {number} oldToken - старый refreshToken
     * @param {number} newToken - новый refreshToken
     * @param {number} info - информация о пользователе
     * @returns {Promise<Array>} Массив активных сессий
     */
    static async rotateToken(oldToken, newToken, info = {}) {
        
        const oldDatabaseToken = await this.findByToken(oldToken); // 1. Найди старый токен
        if (!oldDatabaseToken) {
            throw new NotFoundError(`Token not found`);
        }
        
        if (oldDatabaseToken.is_revoked) { // 2. Проверь, что он активен
            throw new ValidationError('Old token is revoked already');
        }
        
        const newDatabaseToken = await this.createRefreshToken(oldDatabaseToken.user_id, newToken, info); // 3. Создай новый токен с тем же userId
        
        await this.revoke(oldToken); // 4. Инвалидируй старый
        logger.info(`Refresh token rotated`, {
            userId: newDatabaseToken.userId,
            tokenUniqueId: newDatabaseToken.tokenUniqueId,
            expires_at: newDatabaseToken.expiresAt,
            deviceInfo: newDatabaseToken.deviceInfo.userAgent
        });
        
        return newDatabaseToken; // 5. Верни новую запись
    }

    /**
 * Получить все активные сессии пользователя
 * @param {number} userId - ID пользователя
 * @returns {Promise<Array>} Список активных сессий
 */
    static async getUserSessions(userId) {
        const sessions = await RefreshTokenModel.getActiveSessions(userId);

        // Скрываем чувствительные данные
        return sessions.map(session => ({
            id: session.token_unique_id,
            deviceInfo: session.device_info,
            ipAddress: session.ip_address,
            createdAt: session.created_at,
            lastUsedAt: session.last_used_at,
            expiresAt: session.expires_at,
            // Можно добавить "isCurrent" для текущей сессии
        }));
    }

    /**
     * Завершить конкретную сессию
     * @param {number} userId - ID пользователя
     * @param {string} sessionId - ID сессии (token_unique_id)
     * @returns {Promise<boolean>} Успешность операции
     */
    static async revokeSession(userId, sessionId) {
        // Находим токен по unique_id
        const query = `
        SELECT * FROM user_refresh_tokens 
        WHERE token_unique_id = $1 AND user_id = $2
    `;

        const tokenRecord = await RefreshTokenModel.safeQuery('get', query, [sessionId, userId]);

        if (!tokenRecord) {
            throw new NotFoundError('Session not found');
        }

        // Инвалидируем по хешу
        await RefreshTokenModel.revokeByRecord(tokenRecord);

        logger.info('Session revoked', { userId, sessionId });
        return true;
    }

    /**
     * Завершить все сессии кроме текущей
     * @param {number} userId - ID пользователя
     * @param {string} currentRefreshToken - Текущий refresh token
     * @returns {Promise<number>} Количество завершённых сессий
     */
    static async revokeOtherSessions(userId, currentRefreshToken) {
        const currentTokenHash = crypto.createHash('sha256')
            .update(currentRefreshToken)
            .digest('hex');

        const query = `
        UPDATE user_refresh_tokens
        SET is_revoked = TRUE
        WHERE user_id = $1 
            AND is_revoked = FALSE
            AND token != $2
    `;

        const result = await RefreshTokenModel.safeQuery('run', query, [userId, currentTokenHash]);

        logger.info('Other sessions revoked', {
            userId,
            count: result.changes
        });

        return result.changes;
    }


}

module.exports = RefreshTokenModel;