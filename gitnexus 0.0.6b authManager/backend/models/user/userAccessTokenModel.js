// 🎓 ОБУЧАЮЩИЙ КОД: Модель для управления refresh токенами
// Каждая строка прокомментирована для понимания

const BaseModel = require('../BaseModel');
const { ValidationError, NotFoundError } = require('../../utils/errors');
const crypto = require('crypto');
const logger = require('../../utils/logger');
const { SYSTEM, MODEL_LIMITS } = require('../../constants');

class RefreshTokenModel extends BaseModel {
  static tableName = 'refresh_tokens';

  /** Создает refresh token для пользователя
   * 🎓 НОВИЧКУ: Мы храним не сам JWT, а его хеш для безопасности
   * @param {number} userId - ID пользователя
   * @param {string} token - JWT refresh token
   * @param {Object} deviceInfo - Информация об устройстве
   * @returns {Promise<Object>} Созданная запись
   */
  static async createToken(userId, token, deviceInfo = {}) {
    // 💡 Хешируем токен, чтобы даже при утечке БД токены были бесполезны
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex'); //TODO: Изменить код на env
    
    // 📝 Генерируем уникальный ID для токена (для отзыва конкретной сессии)
    const tokenId = crypto.randomBytes(16).toString('hex');
    
    // ⏰ Устанавливаем время жизни (7 дней по умолчанию)
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); //TODO: Изменить на константу
    
    try {
      const created = await super.create({
        user_id: userId,
        token_id: tokenId,
        token_hash: tokenHash,
        expires_at: expiresAt.toISOString(),
        device_info: JSON.stringify(deviceInfo),
        // 🔍 IP и user agent помогут отследить подозрительную активность
        ip_address: deviceInfo.ip || null,
        user_agent: deviceInfo.userAgent || null
      });

      logger.info('Refresh token created', { 
        userId, 
        tokenId,
        expiresAt 
      });

      return {
        ...created,
        tokenId // Возвращаем tokenId для включения в JWT
      };
    } catch (error) {
      logger.error('Failed to create refresh token', { error: error.message });
      throw error;
    }
  }

  /** Проверяет и возвращает токен
   * 🎯 Best Practice: Всегда проверяем срок действия и статус
   * @param {string} token - JWT refresh token
   * @returns {Promise<Object|null>} Данные токена или null
   */
  static async verifyToken(token) {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex'); //TODO: Изменить на env
    
    const query = `
      SELECT rt.*, u.status as user_status  //LEGEND: rt - refresh token, u - user
      FROM ${this.tableName} rt
      JOIN users u ON rt.user_id = u.id
      WHERE rt.token_hash = $1
        AND rt.expires_at > CURRENT_TIMESTAMP
        AND rt.revoked_at IS NULL
        AND u.status = 'active'
    `;
    
    const result = await this.safeQuery('get', query, [tokenHash]);
    
    if (!result) {
      return null;
    }

    // 📊 Обновляем статистику использования
    await this.updateLastUsed(result.id);
    
    return result;
  }

  /** Обновляет время последнего использования
   * 💭 Подумай: Зачем нам эта информация?
   * @param {number} tokenId - ID записи токена
   */
  static async updateLastUsed(tokenId) {
    const query = `
      UPDATE ${this.tableName}
      SET last_used_at = CURRENT_TIMESTAMP,
          usage_count = usage_count + 1
      WHERE id = $1
    `;
    
    await this.safeQuery('run', query, [tokenId]);
  }

  /** Отзывает токен
   * ⚠️ ВАЖНО: При logout нужно отзывать токен, а не просто удалять из localStorage
   * @param {string} token - JWT refresh token
   * @returns {Promise<boolean>} Успешность операции
   */
  static async revokeToken(token) {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    
    const query = `
      UPDATE ${this.tableName}
      SET revoked_at = CURRENT_TIMESTAMP
      WHERE token_hash = $1
        AND revoked_at IS NULL
    `;
    
    const result = await this.safeQuery('run', query, [tokenHash]);
    
    if (result.changes > 0) {
      logger.info('Refresh token revoked');
      return true;
    }
    
    return false;
  }

  /** Отзывает все токены пользователя
   * 🛡️ Используется при смене пароля или подозрительной активности
   * @param {number} userId - ID пользователя
   * @param {string} reason - Причина отзыва
   */
  static async revokeAllUserTokens(userId, reason = 'User requested') {
    const query = `
      UPDATE ${this.tableName}
      SET revoked_at = CURRENT_TIMESTAMP,
          revoke_reason = $2
      WHERE user_id = $1
        AND revoked_at IS NULL
    `;
    
    const result = await this.safeQuery('run', query, [userId, reason]);
    
    logger.warn('All user tokens revoked', {
      userId,
      reason,
      count: result.changes
    });
    
    return result.changes;
  }

  /** Получает активные сессии пользователя
   * 📱 Позволяет показать пользователю список его устройств
   * @param {number} userId - ID пользователя
   * @returns {Promise<Array>} Список активных сессий
   */
  static async getUserSessions(userId) {
    const query = `
      SELECT 
        id,
        token_id,
        device_info,
        ip_address,
        user_agent,
        created_at,
        last_used_at,
        usage_count
      FROM ${this.tableName}
      WHERE user_id = $1
        AND expires_at > CURRENT_TIMESTAMP
        AND revoked_at IS NULL
      ORDER BY last_used_at DESC
    `;
    
    const sessions = await this.safeQuery('all', query, [userId]);
    
    // 🎨 Форматируем для отображения
    return sessions.map(session => ({
      id: session.id,
      tokenId: session.token_id,
      device: this.parseDeviceInfo(session.device_info),
      ipAddress: session.ip_address,
      lastUsed: session.last_used_at,
      created: session.created_at,
      usageCount: session.usage_count,
      // 🤔 Вопрос: Почему мы не возвращаем token_hash?
    }));
  }

  /** Парсит информацию об устройстве
   * @private
   */
  static parseDeviceInfo(jsonString) {
    try {
      return JSON.parse(jsonString) || {};
    } catch {
      return {};
    }
  }

  /** Очищает истекшие токены
   * 🧹 Запускается периодически для поддержания чистоты БД
   * @returns {Promise<number>} Количество удаленных токенов
   */
  static async cleanupExpiredTokens() {
    const query = `
      DELETE FROM ${this.tableName}
      WHERE expires_at < CURRENT_TIMESTAMP
        OR (revoked_at IS NOT NULL AND revoked_at < CURRENT_TIMESTAMP - INTERVAL '30 days')
    `;
    
    const result = await this.safeQuery('run', query);
    
    if (result.changes > 0) {
      logger.info('Expired refresh tokens cleaned up', { count: result.changes });
    }
    
    return result.changes;
  }

  /** Проверяет лимит активных токенов
   * 🚦 Ограничиваем количество одновременных сессий
   * @param {number} userId - ID пользователя
   * @returns {Promise<boolean>} Можно ли создать новый токен
   */
  static async checkTokenLimit(userId) {
    const maxTokens = 5; // Максимум 5 активных сессий
    
    const query = `
      SELECT COUNT(*) as count
      FROM ${this.tableName}
      WHERE user_id = $1
        AND expires_at > CURRENT_TIMESTAMP
        AND revoked_at IS NULL
    `;
    
    const result = await this.safeQuery('get', query, [userId]);
    const activeTokens = parseInt(result.count);
    
    if (activeTokens >= maxTokens) {
      // 🎯 Удаляем самую старую сессию
      await this.revokeOldestSession(userId);
    }
    
    return true;
  }

  /** Отзывает самую старую сессию
   * @private
   */
  static async revokeOldestSession(userId) {
    const query = `
      UPDATE ${this.tableName}
      SET revoked_at = CURRENT_TIMESTAMP,
          revoke_reason = 'Session limit exceeded'
      WHERE id = (
        SELECT id FROM ${this.tableName}
        WHERE user_id = $1
          AND revoked_at IS NULL
        ORDER BY last_used_at ASC
        LIMIT 1
      )
    `;
    
    await this.safeQuery('run', query, [userId]);
  }
}

module.exports = RefreshTokenModel;