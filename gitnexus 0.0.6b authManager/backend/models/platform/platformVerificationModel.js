/**
 * @file Модель для работы с верификацией площадок
 * @module models/platform/platformVerificationModel
 * @requires models/BaseModel
 */

const BaseModel = require('../baseModel');
const { ValidationError, NotFoundError } = require('../../utils/errors');
const crypto = require('crypto');
const logger = require('../../utils/logger');
const { MODEL_LIMITS, STATUS, RANGES, PAGINATION } = require('../../constants');

class PlatformVerificationModel extends BaseModel {
  static tableName = 'platform_verification';

  // Методы верификации
  static VERIFICATION_METHODS = require('../../constants').VERIFICATION_METHODS;

  /**
   * Создает запись верификации для площадки
   * @param {number} platformId - ID площадки
   * @param {Object} verificationData - Данные верификации
   * @returns {Promise<Object>} Созданная запись
   */
  static async create(platformId, verificationData = {}) {
    const query = `
      INSERT INTO ${this.tableName} (
        platform_id,
        verification_status,
        verification_level
      ) VALUES ($1, $2, $3)
      ON CONFLICT (platform_id) DO NOTHING
      RETURNING *
    `;

    const result = await this.safeQuery('get', query, [
      platformId,
      verificationData.verification_status || 'unverified',
      verificationData.verification_level || 0
    ]);

    return result;
  }

  /**
   * Находит верификацию по ID площадки
   * @param {number} platformId - ID площадки
   * @returns {Promise<Object|null>} Данные верификации
   */
  static async findByPlatformId(platformId) {
    const query = `SELECT v.*, cv.verification_status, cv.verification_level,
      cv.verification_status = 'verified' AS ownership_verified
      FROM ${this.tableName} v JOIN current_platform_verification cv USING (platform_id)
      WHERE v.platform_id = $1`;
    const result = await this.safeQuery('get', query, [platformId]);
    
    if (result) {
      // Парсим JSON поля
      result.verification_methods = this.parseJSON(result.verification_methods);
      result.verification_data = this.parseJSON(result.verification_data);
      result.verification_documents = this.parseJSON(result.verification_documents);
    }
    
    return result;
  }

  /**
   * Генерирует код верификации
   * @param {number} platformId - ID площадки
   * @param {string} method - Метод верификации
   * @returns {Promise<string>} Код верификации
   */
  static async generateVerificationCode(platformId, method) {
    const code = `adnexus-verify-${crypto.randomBytes(16).toString('hex')}`;
    
    const current = await this.findByPlatformId(platformId);
    if (!current) {
      throw new NotFoundError('Platform verification not found');
    }

    const verificationData = current.verification_data || {};
    verificationData[method] = {
      code,
      generated_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() // 24 часа
    };

    await this.safeQuery('run', `
      UPDATE ${this.tableName}
      SET 
        verification_code = $1,
        verification_data = $2,
        verification_attempts = verification_attempts + 1
      WHERE platform_id = $3
    `, [code, JSON.stringify(verificationData), platformId]);

    logger.info('Verification code generated', { platformId, method });

    return code;
  }

  /**
   * Проверяет верификационный код
   * @param {number} platformId - ID площадки
   * @param {string} method - Метод верификации
   * @param {string} providedCode - Предоставленный код
   * @returns {Promise<boolean>} Результат проверки
   */
  static async verifyCode(platformId, method, providedCode) {
    const verification = await this.findByPlatformId(platformId);
    if (!verification) {
      throw new NotFoundError('Platform verification not found');
    }

    const methodData = verification.verification_data?.[method];
    if (!methodData) {
      return false;
    }

    // Проверяем срок действия
    if (new Date(methodData.expires_at) < new Date()) {
      return false;
    }

    // Проверяем код
    return methodData.code === providedCode;
  }

  /**
   * Обновляет статус верификации
   * @param {number} platformId - ID площадки
   * @param {string} status - Новый статус
   * @param {Object} data - Дополнительные данные
   * @returns {Promise<Object>} Обновленная запись
   */
  static async updateStatus(platformId, status, data = {}) {
    const validStatuses = ['unverified', 'pending', 'verified', 'failed', 'expired'];
    if (!validStatuses.includes(status)) {
      throw new ValidationError(`Invalid verification status: ${status}`);
    }

    const current = await this.findByPlatformId(platformId);
    if (!current) {
      throw new NotFoundError('Platform verification not found');
    }

    const verificationData = current.verification_data || {};
    
    if (status === 'verified') {
      verificationData.verified_at = new Date().toISOString();
      verificationData.expires_at = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(); // 1 год
    } else if (status === 'failed') {
      verificationData.failed_at = new Date().toISOString();
      verificationData.failure_reason = data.reason;
    }

    const query = `
      UPDATE ${this.tableName}
      SET 
        verification_status = $1,
        verification_data = $2,
        last_verification_at = CURRENT_TIMESTAMP,
        verified_by = $3
      WHERE platform_id = $4
      RETURNING *
    `;

    const result = await this.safeQuery('get', query, [
      status,
      JSON.stringify({...verificationData, ...data}),
      data.verified_by || null,
      platformId
    ]);

    logger.info('Verification status updated', { platformId, status });

    result.verification_data = {...verificationData, ...data};
    result.verification_methods = this.parseJSON(result.verification_methods);
    result.verification_documents = this.parseJSON(result.verification_documents);

    return result;
  }

  /**
   * Обновляет уровень верификации
   * @param {number} platformId - ID площадки
   * @returns {Promise<number>} Новый уровень
   */
  static async updateVerificationLevel(platformId) {
    const verification = await this.findByPlatformId(platformId);
    if (!verification) {
      throw new NotFoundError('Platform verification not found');
    }

    let level = 0;

    // Уровень 1: Базовая верификация (владение сайтом)
    if (verification.ownership_verified) level = 1;

    // Уровень 2: Верификация аналитики
    if (level >= 1 && verification.analytics_verified) level = 2;

    // Уровень 3: Верификация аудитории
    if (level >= 2 && verification.audience_verified) level = 3;

    // Уровень 4: Платежная верификация
    if (level >= 3 && verification.payment_verified) level = 4;

    await this.safeQuery('run', `
      UPDATE ${this.tableName}
      SET verification_level = $1
      WHERE platform_id = $2
    `, [level, platformId]);

    return level;
  }

  /**
   * Проверяет и обновляет истекшие верификации
   * @returns {Promise<number>} Количество обновленных записей
   */
  static async checkExpiredVerifications() {
    const query = `
      UPDATE ${this.tableName}
      SET verification_status = 'expired', ownership_verified = false, verification_level = 0,
          challenge_id = NULL, verification_code = NULL, proof_submitted_at = NULL
      WHERE ownership_method IS NOT NULL AND (
        (verification_status = 'verified' AND expires_at <= (now() AT TIME ZONE 'UTC')) OR
        (verification_status = 'pending' AND proof_expires_at <= now())
      )
    `;

    const result = await this.safeQuery('run', query);
    
    if (result.changes > 0) {
      logger.info('Expired verifications updated', { count: result.changes });
    }

    return result.changes;
  }

  /**
   * Добавляет документ верификации
   * @param {number} platformId - ID площадки
   * @param {Object} document - Данные документа
   * @returns {Promise<Object>} Обновленная запись
   */
  static async addDocument(platformId, document) {
    const verification = await this.findByPlatformId(platformId);
    if (!verification) {
      throw new NotFoundError('Platform verification not found');
    }

    const documents = verification.verification_documents || [];
    documents.push({
      id: crypto.randomBytes(8).toString('hex'),
      type: document.type,
      filename: document.filename,
      uploaded_at: new Date().toISOString(),
      status: 'pending'
    });

    await this.safeQuery('run', `
      UPDATE ${this.tableName}
      SET verification_documents = $1
      WHERE platform_id = $2
    `, [JSON.stringify(documents), platformId]);

    return { ...verification, verification_documents: documents };
  }

  /**
   * Находит площадки с истекающей верификацией
   * @param {number} days - За сколько дней до истечения
   * @returns {Promise<Array>} Массив площадок
   */
  static async findExpiringVerifications(days = 30) {
    const query = `
      SELECT 
        pv.*,
        p.name as platform_name,
        p.user_id,
        u.email as owner_email
      FROM ${this.tableName} pv
      JOIN platforms p ON pv.platform_id = p.id
      JOIN users u ON p.user_id = u.id
      WHERE pv.verification_status = 'verified' AND pv.ownership_method IS NOT NULL
        AND pv.expires_at BETWEEN (now() AT TIME ZONE 'UTC')
          AND (now() AT TIME ZONE 'UTC') + $1 * interval '1 day'
      ORDER BY pv.expires_at ASC
    `;

    const results = await this.safeQuery('all', query, [days]);

    results.forEach(item => {
      item.verification_methods = this.parseJSON(item.verification_methods);
      item.verification_data = this.parseJSON(item.verification_data);
      item.verification_documents = this.parseJSON(item.verification_documents);
    });

    return results;
  }

  /**
   * Проверяет владение площадкой
   * @param {number} platformId - ID площадки
   * @param {boolean} verified - Результат проверки
   * @returns {Promise<Object>} Обновленная запись
   */
  static async verifyOwnership(platformId, verified) {
    const query = `
      UPDATE ${this.tableName}
      SET 
        ownership_verified = $1,
        last_verification_at = CURRENT_TIMESTAMP
      WHERE platform_id = $2
      RETURNING *
    `;

    const result = await this.safeQuery('get', query, [verified, platformId]);
    
    if (verified) {
      await this.updateVerificationLevel(platformId);
    }

    return result;
  }

  /**
   * Получает статистику верификации
   * @returns {Promise<Object>} Статистика
   */
  static async getStatistics() {
    const query = `
      SELECT 
        COUNT(*) as total,
        COUNT(CASE WHEN verification_status = 'unverified' THEN 1 END) as unverified,
        COUNT(CASE WHEN verification_status = 'pending' THEN 1 END) as pending,
        COUNT(CASE WHEN verification_status = 'verified' THEN 1 END) as verified,
        COUNT(CASE WHEN verification_status = 'failed' THEN 1 END) as failed,
        COUNT(CASE WHEN verification_status = 'expired' THEN 1 END) as expired,
        AVG(verification_level) as avg_level,
        COUNT(CASE WHEN ownership_verified = TRUE THEN 1 END) as ownership_verified,
        COUNT(CASE WHEN analytics_verified = TRUE THEN 1 END) as analytics_verified,
        COUNT(CASE WHEN audience_verified = TRUE THEN 1 END) as audience_verified,
        COUNT(CASE WHEN payment_verified = TRUE THEN 1 END) as payment_verified
      FROM current_platform_verification
    `;

    const result = await this.safeQuery('get', query);
    
    return {
      total: parseInt(result.total) || 0,
      by_status: {
        unverified: parseInt(result.unverified) || 0,
        pending: parseInt(result.pending) || 0,
        verified: parseInt(result.verified) || 0,
        failed: parseInt(result.failed) || 0,
        expired: parseInt(result.expired) || 0
      },
      by_type: {
        ownership: parseInt(result.ownership_verified) || 0,
        analytics: parseInt(result.analytics_verified) || 0,
        audience: parseInt(result.audience_verified) || 0,
        payment: parseInt(result.payment_verified) || 0
      },
      average_level: parseFloat(result.avg_level || 0).toFixed(2)
    };
  }

  /**
   * Парсит JSON строку безопасно
   * @private
   * @param {string} jsonString - JSON строка
   * @returns {Object|Array|null} Распарсенный объект
   */
  static parseJSON(jsonString) {
    try {
      return jsonString ? JSON.parse(jsonString) : null;
    } catch (e) {
      return null;
    }
  }
}

module.exports = PlatformVerificationModel;