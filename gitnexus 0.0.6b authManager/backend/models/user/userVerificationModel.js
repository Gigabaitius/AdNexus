/**
 * *project*\backend/models/user/userVerificationModel.js
 * Модель для работы с токенами верификации
 */

const BaseModel = require('../baseModel');
const { ValidationError, NotFoundError } = require('../../utils/errors');
const crypto = require('crypto');
const logger = require('../../utils/logger');
const { MODEL_LIMITS, TIME_INTERVALS } = require('../../constants');

class UserVerificationModel extends BaseModel {
  static tableName = 'user_verification_tokens';

  // Время жизни токенов по типам (в миллисекундах)
  static TOKEN_EXPIRY = {
  email: MODEL_LIMITS.USER.EMAIL_VERIFICATION_DURATION,
  phone: MODEL_LIMITS.USER.PHONE_VERIFICATION_DURATION,
  password_reset: MODEL_LIMITS.USER.PASSWORD_RESET_DURATION,
  api_activation: MODEL_LIMITS.USER.API_ACTIVATION_DURATION
  };

  /**
   * Создает токен верификации
   * @param {number} userId - ID пользователя
   * @param {string} type - Тип токена
   * @returns {Promise<Object>} Созданный токен
   */
  static async createToken(userId, type) {
    const allowedTypes = ['email', 'phone', 'password_reset', 'api_activation'];
    if (!allowedTypes.includes(type)) {
      throw new ValidationError(`Invalid token type: ${type}`);
    }

    // Деактивируем старые токены того же типа
    await this.deactivateUserTokens(userId, type);

    const token = crypto.randomBytes(MODEL_LIMITS.API.KEY_LENGTH).toString('hex');
    const expiryTime = this.TOKEN_EXPIRY[type] || TIME_INTERVALS.DAY;
    const expiresAt = new Date(Date.now() + expiryTime);

    const created = await super.create({
      user_id: userId,
      token,
      type,
      expires_at: expiresAt.toISOString()
    });

    logger.info('Verification token created', {
      userId,
      type,
      tokenId: created.id
    });

    return created;
  }

  /**
   * Находит токен по значению
   * @param {string} token - Токен
   * @returns {Promise<Object|null>} Найденный токен
   */
  static async findByToken(token) {
    const query = `
      SELECT * FROM ${this.tableName} 
      WHERE token = \$1 
        AND used_at IS NULL
        AND expires_at > CURRENT_TIMESTAMP
    `;
    
    return await this.safeQuery('get', query, [token]);
  }

  /**
   * Верифицирует и использует токен
   * @param {string} token - Токен
   * @param {string} expectedType - Ожидаемый тип токена
   * @returns {Promise<Object>} Данные токена
   */
  static async verifyAndUseToken(token, expectedType) {
    const tokenData = await this.findByToken(token);
    
    if (!tokenData) {
      throw new ValidationError('Invalid or expired token');
    }

    if (tokenData.type !== expectedType) {
      throw new ValidationError('Invalid token type');
    }

    // Помечаем токен как использованный
    await super.update(tokenData.id, {
      used_at: new Date().toISOString()
    });

    logger.info('Verification token used', {
      tokenId: tokenData.id,
      userId: tokenData.user_id,
      type: tokenData.type
    });

    return tokenData;
  }

  /**
   * Деактивирует токены пользователя
   * @param {number} userId - ID пользователя
   * @param {string} type - Тип токенов для деактивации
   * @returns {Promise<number>} Количество деактивированных токенов
   */
  static async deactivateUserTokens(userId, type = null) {
    let query = `
      UPDATE ${this.tableName}
      SET used_at = CURRENT_TIMESTAMP
      WHERE user_id = ?
        AND used_at IS NULL
    `;

    const params = [userId];

    if (type) {
      query += ' AND type = ?';
      params.push(type);
    }

    const result = await this.safeQuery('run', query, params);
    
    if (result.changes > 0) {
      logger.info('Tokens deactivated', {
        userId,
        type,
        count: result.changes
      });
    }

    return result.changes;
  }

  /**
   * Очищает истекшие токены
   * @returns {Promise<number>} Количество удаленных токенов
   */
  static async cleanupExpiredTokens() {
    const query = `
      DELETE FROM ${this.tableName}
      WHERE expires_at < CURRENT_TIMESTAMP
        OR (used_at IS NOT NULL AND used_at < CURRENT_TIMESTAMP - INTERVAL '30 days')
    `;

    const result = await this.safeQuery('run', query);

    if (result.changes > 0) {
      logger.info('Expired tokens cleaned up', { count: result.changes });
    }

    return result.changes;
  }

  /**
   * Проверяет, может ли пользователь запросить новый токен
   * @param {number} userId - ID пользователя
   * @param {string} type - Тип токена
   * @returns {Promise<Object>} Информация о возможности запроса
   */
  static async canRequestToken(userId, type) {
    // Ограничения на количество токенов в период времени
    const limits = {
      email: { count: 3, period: '1 hour' },
      phone: { count: 5, period: '10 minutes' },
      password_reset: { count: 3, period: '1 hour' },
      api_activation: { count: 1, period: '1 day' }
    };
    // TODO: Вынести в константы лимиты попыток

    const limit = limits[type];
    if (!limit) {
      return { canRequest: true };
    }

    const query = `
      SELECT COUNT(*) as count
      FROM ${this.tableName}
      WHERE user_id = \$1
        AND type = \$2
        AND created_at > CURRENT_TIMESTAMP - INTERVAL '${limit.period}'
    `;

    const result = await this.safeQuery('get', query, [userId, type]);
    const canRequest = parseInt(result.count) < limit.count;

    if (!canRequest) {
      const retryAfter = await this.getRetryAfter(userId, type, limit.period);
      return {
        canRequest: false,
        reason: `Too many ${type} token requests`,
        retryAfter
      };
    }

    return { canRequest: true };
  }

  /**
   * Получает время до возможности нового запроса
   * @param {number} userId - ID пользователя
   * @param {string} type - Тип токена
   * @param {string} period - Период ограничения
   * @returns {Promise<Date>} Время, когда можно будет запросить токен
   */
  static async getRetryAfter(userId, type, period) {
    const query = `
      SELECT MIN(created_at + INTERVAL '${period}') as retry_after
      FROM ${this.tableName}
      WHERE user_id = \$1
        AND type = \$2
        AND created_at > CURRENT_TIMESTAMP - INTERVAL '${period}'
    `;

    const result = await this.safeQuery('get', query, [userId, type]);
    return result.retry_after ? new Date(result.retry_after) : new Date();
  }

  /**
   * Получает активные токены пользователя
   * @param {number} userId - ID пользователя
   * @returns {Promise<Array>} Массив активных токенов
   */
  static async getActiveTokens(userId) {
    const query = `
      SELECT id, type, created_at, expires_at
      FROM ${this.tableName}
      WHERE user_id = $1
        AND used_at IS NULL
        AND expires_at > CURRENT_TIMESTAMP
      ORDER BY created_at DESC
    `;

    return await this.safeQuery('all', query, [userId]);
  }

  /**
   * Получает статистику по токенам
   * @returns {Promise<Object>} Статистика
   */
  static async getStatistics() {
    const query = `
      SELECT 
        COUNT(*) as total_tokens,
        COUNT(CASE WHEN used_at IS NOT NULL THEN 1 END) as used_tokens,
        COUNT(CASE WHEN used_at IS NULL AND expires_at > CURRENT_TIMESTAMP THEN 1 END) as active_tokens,
        COUNT(CASE WHEN type = 'email' THEN 1 END) as email_tokens,
        COUNT(CASE WHEN type = 'phone' THEN 1 END) as phone_tokens,
        COUNT(CASE WHEN type = 'password_reset' THEN 1 END) as password_reset_tokens,
        COUNT(CASE WHEN type = 'api_activation' THEN 1 END) as api_activation_tokens
      FROM ${this.tableName}
      WHERE created_at > CURRENT_TIMESTAMP - INTERVAL '30 days'
    `;

    const result = await this.safeQuery('get', query);
    
    // Преобразуем все значения в числа
    return {
      total_tokens: parseInt(result.total_tokens),
      used_tokens: parseInt(result.used_tokens),
      active_tokens: parseInt(result.active_tokens),
      email_tokens: parseInt(result.email_tokens),
      phone_tokens: parseInt(result.phone_tokens),
      password_reset_tokens: parseInt(result.password_reset_tokens),
      api_activation_tokens: parseInt(result.api_activation_tokens)
    };
  }
}

module.exports = UserVerificationModel;