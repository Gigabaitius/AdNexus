const BaseModel = require('../baseModel');
const { NotFoundError } = require('../../utils/errors');
const crypto = require('crypto');
const logger = require('../../utils/logger');
const { MODEL_LIMITS } = require('../../constants');

class RefreshTokenModel extends BaseModel {
    static tableName = 'user_refresh_tokens';


    static hash(token) {
        return crypto.createHash('sha256').update(token).digest('hex');
    }

    static async createRefreshToken(userId, token, info = {}) {
        return super.create({
            user_id: userId,
            token: this.hash(token),
            token_unique_id: crypto.randomBytes(16).toString('hex'),
            expires_at: new Date(Date.now() + MODEL_LIMITS.USER.REFRESH_TOKEN_DURATION),
            is_revoked: false,
            ip_address: info.ipAddress || null,
            device_info: JSON.stringify({ userAgent: info.userAgent || null })
        });
    }

    // Only one concurrent request can exchange a given refresh token.
    static async rotateToken(userId, oldToken, newToken) {
        return this.safeQuery('get', `
            UPDATE user_refresh_tokens
            SET token = $1, last_used_at = now(), expires_at = $2
            WHERE user_id = $3 AND token = $4 AND NOT is_revoked AND expires_at > now()
            RETURNING token_unique_id`, [
                this.hash(newToken), new Date(Date.now() + MODEL_LIMITS.USER.REFRESH_TOKEN_DURATION),
                userId, this.hash(oldToken)
            ]);
    }

    static async sessionUser(userId, sessionId) {
        return this.safeQuery('get', `
            SELECT u.id, u.id AS user_id, u.email, u.username,
                   u.is_admin::boolean AS is_admin, u.is_moderator::boolean AS is_moderator
            FROM users u JOIN user_refresh_tokens t ON t.user_id = u.id
            WHERE u.id = $1 AND t.token_unique_id = $2 AND u.status = 'active'
              AND NOT t.is_revoked AND t.expires_at > now()`, [userId, sessionId]);
    }

    /**
     * Находит токен по его значению
     * @param {string} token - Оригинальный токен
     * @returns {Promise<Object|null>} Найденная запись
     */
    static async findByToken(token) {
        const tokenHash = this.hash(token);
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
        const tokenHash = this.hash(token);

        const query = `
            UPDATE ${this.tableName}
            SET is_revoked = TRUE
            WHERE token = $1
            RETURNING id
        `;

        const result = await this.safeQuery('get', query, [tokenHash]);

        return Boolean(result);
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
        await this.safeQuery('run',
            'UPDATE user_refresh_tokens SET is_revoked = true WHERE id = $1 AND user_id = $2',
            [tokenRecord.id, userId]);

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