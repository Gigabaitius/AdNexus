/**
 * @file Модель для работы с форматами рекламы площадок
 * @module models/platform/platformAdFormatsModel
 * @requires models/BaseModel
 */

const BaseModel = require('../baseModel');
const { ValidationError, NotFoundError } = require('../../utils/errors');
const { MODEL_LIMITS, STATUS, RANGES, PAGINATION } = require('../../constants');

class PlatformAdFormatsModel extends BaseModel {
  static tableName = 'platform_ad_formats';

  // Поддерживаемые форматы рекламы
  static AD_FORMATS = require('../../constants').AD_FORMATS;

  /**
   * Создает запись форматов рекламы для площадки
   * @param {number} platformId - ID площадки
   * @param {Object} formatsData - Данные форматов
   * @returns {Promise<Object>} Созданная запись
   */
  static async create(platformId, formatsData = {}) {
    const query = `
      INSERT INTO ${this.tableName} (
        platform_id,
        supports_banner,
        supports_native,
        supports_video,
        supports_carousel,
        supports_stories,
        supports_audio,
        banner_specs,
        video_specs,
        native_specs,
        content_restrictions,
        prohibited_industries
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
      ON CONFLICT (platform_id) DO UPDATE SET
        supports_banner = EXCLUDED.supports_banner,
        supports_native = EXCLUDED.supports_native,
        supports_video = EXCLUDED.supports_video,
        supports_carousel = EXCLUDED.supports_carousel,
        supports_stories = EXCLUDED.supports_stories,
        supports_audio = EXCLUDED.supports_audio
      RETURNING *
    `;

    const result = await this.safeQuery('get', query, [
      platformId,
      formatsData.supports_banner || false,
      formatsData.supports_native || false,
      formatsData.supports_video || false,
      formatsData.supports_carousel || false,
      formatsData.supports_stories || false,
      formatsData.supports_audio || false,
      JSON.stringify(formatsData.banner_specs || {}),
      JSON.stringify(formatsData.video_specs || {}),
      JSON.stringify(formatsData.native_specs || {}),
      JSON.stringify(formatsData.content_restrictions || []),
      JSON.stringify(formatsData.prohibited_industries || [])
    ]);

    return result;
  }

  /**
   * Находит форматы по ID площадки
   * @param {number} platformId - ID площадки
   * @returns {Promise<Object|null>} Данные форматов
   */
  static async findByPlatformId(platformId) {
    const query = `SELECT * FROM ${this.tableName} WHERE platform_id = $1`;
    const result = await this.safeQuery('get', query, [platformId]);
    
    if (result) {
      // Парсим JSON поля
      result.banner_specs = this.parseJSON(result.banner_specs);
      result.video_specs = this.parseJSON(result.video_specs);
      result.native_specs = this.parseJSON(result.native_specs);
      result.content_restrictions = this.parseJSON(result.content_restrictions);
      result.prohibited_industries = this.parseJSON(result.prohibited_industries);
    }
    
    return result;
  }

  /**
   * Обновляет форматы рекламы
   * @param {number} platformId - ID площадки
   * @param {Object} updates - Обновляемые поля
   * @returns {Promise<Object>} Обновленная запись
   */
  static async update(platformId, updates) {
    const allowedFields = [
      'supports_banner', 'supports_native', 'supports_video',
      'supports_carousel', 'supports_stories', 'supports_audio',
      'banner_specs', 'video_specs', 'native_specs',
      'content_restrictions', 'prohibited_industries',
      'creative_guidelines_url', 'requires_approval', 'approval_time_hours'
    ];

    const fieldsToUpdate = Object.keys(updates)
      .filter(key => allowedFields.includes(key));

    if (fieldsToUpdate.length === 0) {
      return this.findByPlatformId(platformId);
    }

    const jsonFields = [
      'banner_specs', 'video_specs', 'native_specs',
      'content_restrictions', 'prohibited_industries'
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
      SET ${setClause}, updated_at = CURRENT_TIMESTAMP
      WHERE platform_id = $${values.length}
      RETURNING *
    `;

    const result = await this.safeQuery('get', query, values);
    
    if (!result) {
      throw new NotFoundError('Platform ad formats not found');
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
   * Включает/отключает формат рекламы
   * @param {number} platformId - ID площадки
   * @param {string} format - Формат рекламы
   * @param {boolean} enabled - Включен ли формат
   * @returns {Promise<Object>} Обновленная запись
   */
  static async toggleFormat(platformId, format, enabled) {
    const formatField = `supports_${format}`;
    const allowedFormats = Object.values(this.AD_FORMATS);
    
    if (!allowedFormats.includes(format)) {
      throw new ValidationError(`Invalid ad format: ${format}`);
    }

    return await this.update(platformId, { [formatField]: enabled });
  }

  /**
   * Обновляет спецификации формата
   * @param {number} platformId - ID площадки
   * @param {string} format - Формат рекламы
   * @param {Object} specs - Спецификации
   * @returns {Promise<Object>} Обновленная запись
   */
  static async updateFormatSpecs(platformId, format, specs) {
    const specsField = `${format}_specs`;
    const allowedFormats = ['banner', 'video', 'native'];
    
    if (!allowedFormats.includes(format)) {
      throw new ValidationError(`Invalid format for specs: ${format}`);
    }

    return await this.update(platformId, { [specsField]: specs });
  }

  /**
   * Добавляет ограничение контента
   * @param {number} platformId - ID площадки
   * @param {string} restriction - Ограничение
   * @returns {Promise<Object>} Обновленная запись
   */
  static async addContentRestriction(platformId, restriction) {
    const formats = await this.findByPlatformId(platformId);
    if (!formats) {
      throw new NotFoundError('Platform ad formats not found');
    }

    const restrictions = formats.content_restrictions || [];
    if (!restrictions.includes(restriction)) {
      restrictions.push(restriction);
    }

    return await this.update(platformId, { content_restrictions: restrictions });
  }

  /**
   * Удаляет ограничение контента
   * @param {number} platformId - ID площадки
   * @param {string} restriction - Ограничение
   * @returns {Promise<Object>} Обновленная запись
   */
  static async removeContentRestriction(platformId, restriction) {
    const formats = await this.findByPlatformId(platformId);
    if (!formats) {
      throw new NotFoundError('Platform ad formats not found');
    }

    const restrictions = (formats.content_restrictions || [])
      .filter(r => r !== restriction);

    return await this.update(platformId, { content_restrictions: restrictions });
  }

  /**
   * Добавляет запрещенную индустрию
   * @param {number} platformId - ID площадки
   * @param {string} industry - Индустрия
   * @returns {Promise<Object>} Обновленная запись
   */
  static async addProhibitedIndustry(platformId, industry) {
    const formats = await this.findByPlatformId(platformId);
    if (!formats) {
      throw new NotFoundError('Platform ad formats not found');
    }

    const industries = formats.prohibited_industries || [];
    if (!industries.includes(industry)) {
      industries.push(industry);
    }

    return await this.update(platformId, { prohibited_industries: industries });
  }

  /**
   * Находит площадки поддерживающие определенный формат
   * @param {string} format - Формат рекламы
   * @returns {Promise<Array>} Массив ID площадок
   */
  static async findByFormat(format) {
    const allowedFormats = Object.values(this.AD_FORMATS);
    if (!allowedFormats.includes(format)) {
      throw new ValidationError(`Invalid ad format: ${format}`);
    }

    const query = `
      SELECT platform_id 
      FROM ${this.tableName}
      WHERE supports_${format} = TRUE
    `;

    const results = await this.safeQuery('all', query);
    return results.map(row => row.platform_id);
  }

  /**
   * Находит площадки по спецификациям формата
   * @param {string} format - Формат рекламы
   * @param {Object} requirements - Требования к формату
   * @returns {Promise<Array>} Массив площадок
   */
  static async findByFormatSpecs(format, requirements) {
    const specsField = `${format}_specs`;
    const { minWidth, minHeight, maxSize } = requirements;

    let query = `
      SELECT 
        paf.*,
        p.name,
        p.type
      FROM ${this.tableName} paf
      JOIN platforms p ON paf.platform_id = p.id
      WHERE paf.supports_${format} = TRUE
        AND p.status = 'active'
        AND p.deleted_at IS NULL
    `;

    const conditions = [];
    
    if (minWidth) {
      conditions.push(`(paf.${specsField}->>'min_width')::int >= ${minWidth}`);
    }
    
    if (minHeight) {
      conditions.push(`(paf.${specsField}->>'min_height')::int >= ${minHeight}`);
    }
    
    if (maxSize) {
      conditions.push(`(paf.${specsField}->>'max_size')::int >= ${maxSize}`);
    }

    if (conditions.length > 0) {
      query += ` AND ${conditions.join(' AND ')}`;
    }

    const results = await this.safeQuery('all', query);
    
    // Парсим JSON поля
    results.forEach(item => {
      item.banner_specs = this.parseJSON(item.banner_specs);
      item.video_specs = this.parseJSON(item.video_specs);
      item.native_specs = this.parseJSON(item.native_specs);
      item.content_restrictions = this.parseJSON(item.content_restrictions);
      item.prohibited_industries = this.parseJSON(item.prohibited_industries);
    });

    return results;
  }

  /**
   * Проверяет совместимость креатива с форматами площадки
   * @param {number} platformId - ID площадки
   * @param {Object} creative - Данные креатива
   * @returns {Promise<Object>} Результат проверки
   */
  static async checkCreativeCompatibility(platformId, creative) {
    const formats = await this.findByPlatformId(platformId);
    if (!formats) {
      throw new NotFoundError('Platform ad formats not found');
    }

    const result = {
      compatible: true,
      issues: [],
      warnings: []
    };

    // Проверяем поддержку формата
    const formatSupported = formats[`supports_${creative.format}`];
    if (!formatSupported) {
      result.compatible = false;
      result.issues.push(`Format ${creative.format} is not supported`);
      return result;
    }

    // Проверяем спецификации
    const specs = formats[`${creative.format}_specs`] || {};
    
    if (creative.format === 'banner' && creative.dimensions) {
      if (specs.min_width && creative.dimensions.width < specs.min_width) {
        result.issues.push(`Banner width must be at least ${specs.min_width}px`);
        result.compatible = false;
      }
      
      if (specs.min_height && creative.dimensions.height < specs.min_height) {
        result.issues.push(`Banner height must be at least ${specs.min_height}px`);
        result.compatible = false;
      }
      
      if (specs.max_size && creative.fileSize > specs.max_size) {
        result.issues.push(`File size exceeds maximum of ${specs.max_size} bytes`);
        result.compatible = false;
      }
    }

    // Проверяем ограничения контента
    const restrictions = formats.content_restrictions || [];
    if (creative.categories) {
      const violations = creative.categories.filter(cat => restrictions.includes(cat));
      if (violations.length > 0) {
        result.warnings.push(`Content categories restricted: ${violations.join(', ')}`);
      }
    }

    // Проверяем запрещенные индустрии
    const prohibitedIndustries = formats.prohibited_industries || [];
    if (creative.industry && prohibitedIndustries.includes(creative.industry)) {
      result.compatible = false;
      result.issues.push(`Industry ${creative.industry} is prohibited`);
    }

    return result;
  }

  /**
   * Получает статистику по форматам
   * @returns {Promise<Object>} Статистика
   */
  static async getStatistics() {
    const query = `
      SELECT 
        COUNT(*) as total,
        COUNT(CASE WHEN supports_banner = TRUE THEN 1 END) as banner_count,
        COUNT(CASE WHEN supports_native = TRUE THEN 1 END) as native_count,
        COUNT(CASE WHEN supports_video = TRUE THEN 1 END) as video_count,
        COUNT(CASE WHEN supports_carousel = TRUE THEN 1 END) as carousel_count,
        COUNT(CASE WHEN supports_stories = TRUE THEN 1 END) as stories_count,
        COUNT(CASE WHEN supports_audio = TRUE THEN 1 END) as audio_count,
        AVG(CASE WHEN requires_approval = TRUE THEN approval_time_hours ELSE NULL END) as avg_approval_time
      FROM ${this.tableName}
    `;

    const result = await this.safeQuery('get', query);
    
    return {
      total: parseInt(result.total) || 0,
      formats: {
        banner: parseInt(result.banner_count) || 0,
        native: parseInt(result.native_count) || 0,
        video: parseInt(result.video_count) || 0,
        carousel: parseInt(result.carousel_count) || 0,
        stories: parseInt(result.stories_count) || 0,
        audio: parseInt(result.audio_count) || 0
      },
      average_approval_time: parseFloat(result.avg_approval_time || 24).toFixed(1)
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

module.exports = PlatformAdFormatsModel;