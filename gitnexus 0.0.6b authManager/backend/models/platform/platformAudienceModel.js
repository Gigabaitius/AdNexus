/**
 * @file Модель для работы с аудиторией площадок
 * @module models/platform/platformAudienceModel
 * @requires models/BaseModel
 */

const BaseModel = require('../baseModel');
const { ValidationError, NotFoundError } = require('../../utils/errors');
const { MODEL_LIMITS, STATUS, RANGES, PAGINATION } = require('../../constants');

class PlatformAudienceModel extends BaseModel {
  static tableName = 'platform_audience';

  /**
   * Создает запись аудитории для площадки
   * @param {number} platformId - ID площадки
   * @param {Object} audienceData - Данные аудитории
   * @returns {Promise<Object>} Созданная запись
   */
  static async create(platformId, audienceData = {}) {
    const {
      audience_size = 0,
      audience_daily_active = 0,
      audience_monthly_active = 0,
      demographics_age = {},
      demographics_gender = {},
      demographics_location = {},
      audience_interests = [],
      audience_behaviors = [],
      engagement_rate = null,
      audience_quality_score = null,
      audience_verified = false,
      verification_method = null
    } = audienceData;

    const query = `
      INSERT INTO ${this.tableName} (
        platform_id, audience_size, audience_daily_active, audience_monthly_active,
        demographics_age, demographics_gender, demographics_location,
        audience_interests, audience_behaviors,
        engagement_rate, audience_quality_score,
        audience_verified, verification_method
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      ON CONFLICT (platform_id) DO UPDATE SET
        audience_size = EXCLUDED.audience_size
      RETURNING *
    `;

    const result = await this.safeQuery('get', query, [
      platformId, audience_size, audience_daily_active, audience_monthly_active,
      JSON.stringify(demographics_age),
      JSON.stringify(demographics_gender),
      JSON.stringify(demographics_location),
      JSON.stringify(audience_interests),
      JSON.stringify(audience_behaviors),
      engagement_rate, audience_quality_score,
      audience_verified, verification_method
    ]);

    return result;
  }

  /**
   * Находит аудиторию по ID площадки
   * @param {number} platformId - ID площадки
   * @returns {Promise<Object|null>} Данные аудитории
   */
  static async findByPlatformId(platformId) {
    const query = `SELECT * FROM ${this.tableName} WHERE platform_id = $1`;
    const result = await this.safeQuery('get', query, [platformId]);
    
    if (result) {
      // Парсим JSON поля
      result.demographics_age = this.parseJSON(result.demographics_age);
      result.demographics_gender = this.parseJSON(result.demographics_gender);
      result.demographics_location = this.parseJSON(result.demographics_location);
      result.audience_interests = this.parseJSON(result.audience_interests);
      result.audience_behaviors = this.parseJSON(result.audience_behaviors);
    }
    
    return result;
  }

  /**
   * Обновляет данные аудитории
   * @param {number} platformId - ID площадки
   * @param {Object} updates - Обновляемые поля
   * @returns {Promise<Object>} Обновленная запись
   */
  static async update(platformId, updates) {
    const allowedFields = [
      'audience_size', 'audience_daily_active', 'audience_monthly_active',
      'demographics_age', 'demographics_gender', 'demographics_location',
      'audience_interests', 'audience_behaviors',
      'engagement_rate', 'audience_quality_score',
      'audience_verified', 'verification_method', 'verification_date'
    ];

    const fieldsToUpdate = Object.keys(updates)
      .filter(key => allowedFields.includes(key));

    if (fieldsToUpdate.length === 0) {
      return this.findByPlatformId(platformId);
    }

    // Конвертируем JSON поля
    const jsonFields = [
      'demographics_age', 'demographics_gender', 'demographics_location',
      'audience_interests', 'audience_behaviors'
    ];
    
    const setClause = fieldsToUpdate.map((field, index) => `${field} = $${index + 1}`).join(', ');
    const values = fieldsToUpdate.map(field => {
      if (jsonFields.includes(field) && typeof updates[field] === 'object') {
        return JSON.stringify(updates[field]);
      }
      return updates[field];
    });
    
    values.push(platformId);

    const query = `
      UPDATE ${this.tableName}
      SET ${setClause}, last_updated = CURRENT_TIMESTAMP
      WHERE platform_id = $${values.length}
      RETURNING *
    `;

    const result = await this.safeQuery('get', query, values);
    
    if (!result) {
      throw new NotFoundError('Platform audience not found');
    }

    // Парсим JSON поля в ответе
    jsonFields.forEach(field => {
      if (result[field]) {
        result[field] = this.parseJSON(result[field]);
      }
    });

    return result;
  }

  /**
   * Обновляет размер аудитории
   * @param {number} platformId - ID площадки
   * @param {Object} sizes - Размеры аудитории
   * @returns {Promise<Object>} Обновленная запись
   */
  static async updateAudienceSize(platformId, sizes) {
    const { total, daily, monthly } = sizes;
    const updates = {};
    
    if (total !== undefined) updates.audience_size = total;
    if (daily !== undefined) updates.audience_daily_active = daily;
    if (monthly !== undefined) updates.audience_monthly_active = monthly;

    return await this.update(platformId, updates);
  }

  /**
   * Обновляет демографию аудитории
   * @param {number} platformId - ID площадки
   * @param {Object} demographics - Демографические данные
   * @returns {Promise<Object>} Обновленная запись
   */
  static async updateDemographics(platformId, demographics) {
    const updates = {};
    
    if (demographics.age) updates.demographics_age = demographics.age;
    if (demographics.gender) updates.demographics_gender = demographics.gender;
    if (demographics.location) updates.demographics_location = demographics.location;

    return await this.update(platformId, updates);
  }

  /**
   * Верифицирует аудиторию
   * @param {number} platformId - ID площадки
   * @param {string} method - Метод верификации
   * @returns {Promise<Object>} Обновленная запись
   */
  static async verify(platformId, method) {
    return await this.update(platformId, {
      audience_verified: true,
      verification_method: method,
      verification_date: new Date().toISOString()
    });
  }

  /**
   * Рассчитывает качество аудитории
   * @param {number} platformId - ID площадки
   * @returns {Promise<number>} Оценка качества (0-10)
   */
  static async calculateQualityScore(platformId) {
    const audience = await this.findByPlatformId(platformId);
    if (!audience) {
      throw new NotFoundError('Platform audience not found');
    }

    let score = 0;

    // Размер аудитории (3 балла)
    if (audience.audience_size >= 100000) score += 3;
    else if (audience.audience_size >= 10000) score += 2;
    else if (audience.audience_size >= 1000) score += 1;

    // Активность аудитории (3 балла)
    const dailyRate = audience.audience_daily_active / audience.audience_size;
    if (dailyRate >= 0.5) score += 3;
    else if (dailyRate >= 0.3) score += 2;
    else if (dailyRate >= 0.1) score += 1;

    // Engagement rate (2 балла)
    if (audience.engagement_rate >= 5) score += 2;
    else if (audience.engagement_rate >= 2) score += 1;

    // Верификация (1 балл)
    if (audience.audience_verified) score += 1;

    // Полнота демографических данных (1 балл)
    const hasDemographics = 
      Object.keys(audience.demographics_age || {}).length > 0 &&
      Object.keys(audience.demographics_gender || {}).length > 0 &&
      Object.keys(audience.demographics_location || {}).length > 0;
    if (hasDemographics) score += 1;

    const finalScore = Math.min(10, score);
    
    await this.update(platformId, { audience_quality_score: finalScore });
    
    return finalScore;
  }

  /**
   * Находит площадки по размеру аудитории
   * @param {Object} criteria - Критерии поиска
   * @returns {Promise<Array>} Массив ID площадок
   */
  static async findByAudienceSize(criteria) {
    const { min, max, verified = null } = criteria;
    
    let whereConditions = [];
    const params = [];
    let paramIndex = 1;

    if (min !== undefined) {
      whereConditions.push(`audience_size >= $${paramIndex}`);
      params.push(min);
      paramIndex++;
    }

    if (max !== undefined) {
      whereConditions.push(`audience_size <= $${paramIndex}`);
      params.push(max);
      paramIndex++;
    }

    if (verified !== null) {
      whereConditions.push(`audience_verified = $${paramIndex}`);
      params.push(verified);
      paramIndex++;
    }

    const whereClause = whereConditions.length > 0 
      ? `WHERE ${whereConditions.join(' AND ')}`
      : '';

    const query = `
      SELECT platform_id 
      FROM ${this.tableName}
      ${whereClause}
      ORDER BY audience_size DESC
    `;

    const results = await this.safeQuery('all', query, params);
    return results.map(row => row.platform_id);
  }

  /**
   * Находит площадки по интересам аудитории
   * @param {Array<string>} interests - Интересы
   * @param {Object} options - Опции поиска
   * @returns {Promise<Array>} Массив ID площадок
   */
  static async findByInterests(interests, options = {}) {
    const { matchAll = false } = options;

    if (!interests || interests.length === 0) {
      return [];
    }

    let query;
    if (matchAll) {
      // Все интересы должны присутствовать
      query = `
        SELECT platform_id
        FROM ${this.tableName}
        WHERE audience_interests::jsonb @> $1::jsonb
      `;
    } else {
      // Хотя бы один интерес
      query = `
        SELECT platform_id
        FROM ${this.tableName}
        WHERE audience_interests::jsonb ?| $1
      `;
    }

    const results = await this.safeQuery('all', query, [
      matchAll ? JSON.stringify(interests) : interests
    ]);
    
    return results.map(row => row.platform_id);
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

module.exports = PlatformAudienceModel;