/**
 * @file Модель для работы с площадками (PostgreSQL версия)
 * @module models/platform/platformModel
 * @requires models/BaseModel
 */

const BaseModel = require('../baseModel');
const { ValidationError, NotFoundError } = require('../../utils/errors');
const logger = require('../../utils/logger');
const { MODEL_LIMITS, STATUS, RANGES, PAGINATION } = require('../../constants');

class PlatformModel extends BaseModel {
  static tableName = 'platforms';

  /**
   * Создает новую площадку
   * @param {Object} platformData - Данные площадки
   * @returns {Promise<Object>} Созданная площадка
   */
  static async create(platformData) {
    const {
      user_id,
      name,
      type,
      subtype,
      url,
      description,
      status = 'draft',
      visibility = 'public',
      primary_category,
      language = 'en'
    } = platformData;

    // Валидация обязательных полей
    if (!user_id || !name || !type || !url) {
      throw new ValidationError('Required fields missing');
    }

    // Валидация URL уникальности
    const existing = await this.findByUrl(url);
    if (existing) {
      throw new ValidationError('URL already exists');
    }

    return await super.create({
      user_id,
      name,
      type,
      subtype,
      url,
      description,
      status,
      visibility,
      primary_category,
      language
    });
  }

  /**
   * Находит площадку по URL
   * @param {string} url - URL площадки
   * @returns {Promise<Object|null>} Найденная площадка
   */
  static async findByUrl(url) {
    const query = `SELECT * FROM ${this.tableName} WHERE url = $1 AND deleted_at IS NULL`;
    return await this.safeQuery('get', query, [url]);
  }

  /**
 * Находит все площадки для админов с расширенными фильтрами
 * @param {Object} options - Опции фильтрации и пагинации
 * @returns {Promise<Object>} Результаты с пагинацией
 */
  static async findAllForAdmin(options = {}) {
    const {
      search,
      type,
      status,
      pricing_model,
      verification_status,
      audience_min,
      audience_max,
      include_deleted = false,
      page = 1,
      limit = 20
    } = options;

    const offset = (page - 1) * limit;
    const whereConditions = [];
    const params = [];
    let paramIndex = 1;

    // Базовые условия
    if (!include_deleted) {
      whereConditions.push('p.deleted_at IS NULL');
    }

    // Поиск по тексту
    if (search) {
      whereConditions.push(`(
      p.name ILIKE $${paramIndex} OR 
      p.description ILIKE $${paramIndex} OR
      u.username ILIKE $${paramIndex} OR
      u.email ILIKE $${paramIndex}
    )`);
      params.push(`%${search}%`);
      paramIndex++;
    }

    // Фильтр по типу
    if (type) {
      whereConditions.push(`p.type = $${paramIndex}`);
      params.push(type);
      paramIndex++;
    }

    // Фильтр по статусу
    if (status) {
      whereConditions.push(`p.status = $${paramIndex}`);
      params.push(status);
      paramIndex++;
    }

    // Фильтр по модели ценообразования
    if (pricing_model) {
      whereConditions.push(`pp.pricing_model = $${paramIndex}`);
      params.push(pricing_model);
      paramIndex++;
    }

    // Фильтр по статусу верификации
    if (verification_status) {
      whereConditions.push(`pv.verification_status = $${paramIndex}`);
      params.push(verification_status);
      paramIndex++;
    }

    // Фильтр по размеру аудитории
    if (audience_min) {
      whereConditions.push(`pa.audience_size >= $${paramIndex}`);
      params.push(audience_min);
      paramIndex++;
    }

    if (audience_max) {
      whereConditions.push(`pa.audience_size <= $${paramIndex}`);
      params.push(audience_max);
      paramIndex++;
    }

    const whereClause = whereConditions.length > 0
      ? `WHERE ${whereConditions.join(' AND ')}`
      : '';

    // Основной запрос с JOIN'ами
    const dataQuery = `
    SELECT 
      p.*,
      u.username as owner_username,
      u.email as owner_email,
      pa.audience_size,
      pa.audience_verified,
      pp.pricing_model,
      pp.currency,
      pp.price_range,
      pperf.quality_score,
      pperf.trust_score,
      pperf.rating,
      pperf.total_campaigns,
      pperf.total_revenue,
      pv.verification_status,
      pv.verification_level,
      pm.moderation_status,
      pm.total_reports,
      pm.moderation_priority
    FROM ${this.tableName} p
    JOIN users u ON p.user_id = u.id
    LEFT JOIN platform_audience pa ON p.id = pa.platform_id
    LEFT JOIN platform_pricing pp ON p.id = pp.platform_id
    LEFT JOIN platform_performance pperf ON p.id = pperf.platform_id
    LEFT JOIN platform_verification pv ON p.id = pv.platform_id
    LEFT JOIN platform_moderation pm ON p.id = pm.platform_id
    ${whereClause}
    ORDER BY p.created_at DESC
    LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
  `;

    params.push(limit, offset);
    const data = await this.safeQuery('all', dataQuery, params);

    // Подсчет общего количества
    const countQuery = `
    SELECT COUNT(*) as total
    FROM ${this.tableName} p
    JOIN users u ON p.user_id = u.id
    LEFT JOIN platform_audience pa ON p.id = pa.platform_id
    LEFT JOIN platform_pricing pp ON p.id = pp.platform_id
    LEFT JOIN platform_verification pv ON p.id = pv.platform_id
    ${whereClause}
  `;

    const { total } = await this.safeQuery('get', countQuery, params.slice(0, -2)) || { total: 0 };

    return {
      data,
      pagination: {
        page,
        limit,
        total: parseInt(total),
        totalPages: Math.ceil(total / limit),
        hasNext: page * limit < total,
        hasPrev: page > 1
      }
    };
  }

  /**
   * Получает административную статистику площадок
   * @param {Object} filters - Текущие фильтры
   * @returns {Promise<Object>} Статистика
   */
  static async getAdminStatistics(filters = {}) {
    const { include_deleted = false } = filters;

    const baseCondition = include_deleted ? '' : 'WHERE p.deleted_at IS NULL';

    const query = `
    SELECT 
      COUNT(*) as total,
      COUNT(CASE WHEN p.status = 'draft' THEN 1 END) as draft,
      COUNT(CASE WHEN p.status = 'pending_review' THEN 1 END) as pending_review,
      COUNT(CASE WHEN p.status = 'active' THEN 1 END) as active,
      COUNT(CASE WHEN p.status = 'paused' THEN 1 END) as paused,
      COUNT(CASE WHEN p.status = 'suspended' THEN 1 END) as suspended,
      COUNT(CASE WHEN p.status = 'rejected' THEN 1 END) as rejected,
      COUNT(CASE WHEN p.status = 'archived' THEN 1 END) as archived,
      
      COUNT(CASE WHEN p.type = 'website' THEN 1 END) as type_website,
      COUNT(CASE WHEN p.type = 'telegram_channel' THEN 1 END) as type_telegram_channel,
      COUNT(CASE WHEN p.type = 'instagram' THEN 1 END) as type_instagram,
      COUNT(CASE WHEN p.type = 'youtube' THEN 1 END) as type_youtube,
      COUNT(CASE WHEN p.type = 'tiktok' THEN 1 END) as type_tiktok,
      
      COUNT(CASE WHEN pv.verification_status = 'verified' THEN 1 END) as verified,
      COUNT(CASE WHEN pv.verification_status = 'pending' THEN 1 END) as verification_pending,
      COUNT(CASE WHEN pv.verification_status = 'failed' THEN 1 END) as verification_failed,
      COUNT(CASE WHEN pv.verification_status = 'unverified' THEN 1 END) as unverified,
      
      COUNT(CASE WHEN pm.moderation_status = 'pending' THEN 1 END) as moderation_pending,
      COUNT(CASE WHEN pm.moderation_status = 'approved' THEN 1 END) as moderation_approved,
      COUNT(CASE WHEN pm.moderation_status = 'rejected' THEN 1 END) as moderation_rejected,
      COUNT(CASE WHEN pm.total_reports > 0 THEN 1 END) as reported,
      
      COALESCE(SUM(pa.audience_size), 0) as total_audience,
      COALESCE(SUM(pperf.total_revenue), 0) as total_revenue,
      AVG(pperf.quality_score) as avg_quality_score
      
    FROM ${this.tableName} p
    LEFT JOIN platform_verification pv ON p.id = pv.platform_id
    LEFT JOIN platform_moderation pm ON p.id = pm.platform_id
    LEFT JOIN platform_audience pa ON p.id = pa.platform_id
    LEFT JOIN platform_performance pperf ON p.id = pperf.platform_id
    ${baseCondition}
  `;

    const result = await this.safeQuery('get', query);

    return {
      total: parseInt(result.total) || 0,
      by_status: {
        draft: parseInt(result.draft) || 0,
        pending_review: parseInt(result.pending_review) || 0,
        active: parseInt(result.active) || 0,
        paused: parseInt(result.paused) || 0,
        suspended: parseInt(result.suspended) || 0,
        rejected: parseInt(result.rejected) || 0,
        archived: parseInt(result.archived) || 0
      },
      by_type: {
        website: parseInt(result.type_website) || 0,
        telegram_channel: parseInt(result.type_telegram_channel) || 0,
        instagram: parseInt(result.type_instagram) || 0,
        youtube: parseInt(result.type_youtube) || 0,
        tiktok: parseInt(result.type_tiktok) || 0
      },
      by_verification: {
        verified: parseInt(result.verified) || 0,
        pending: parseInt(result.verification_pending) || 0,
        failed: parseInt(result.verification_failed) || 0,
        unverified: parseInt(result.unverified) || 0
      },
      moderation: {
        pending: parseInt(result.moderation_pending) || 0,
        approved: parseInt(result.moderation_approved) || 0,
        rejected: parseInt(result.moderation_rejected) || 0,
        reported: parseInt(result.reported) || 0
      },
      totals: {
        total_audience: parseInt(result.total_audience) || 0,
        total_revenue: parseFloat(result.total_revenue) || 0,
        avg_quality_score: parseFloat(result.avg_quality_score || 0).toFixed(2)
      },
      verified_count: parseInt(result.verified) || 0
    };
  }

  /**
   * Находит все площадки пользователя
   * @param {number} userId - ID пользователя
   * @param {Object} options - Опции выборки
   * @returns {Promise<Object>} Результаты с пагинацией
   */
  static async findByUserId(userId, options = {}) {
    const {
      status = null,
      includeDeleted = false,
      search = null,
      ...paginationOptions
    } = options;

    const where = { user_id: userId };

    if (status) {
      where.status = status;
    }

    if (!includeDeleted) {
      where.deleted_at = null;
    }

    // Если есть поиск
    if (search) {
      const searchQuery = `
        SELECT p.* FROM ${this.tableName} p
        WHERE p.user_id = $1
          ${status ? 'AND p.status = $2' : ''}
          ${!includeDeleted ? 'AND p.deleted_at IS NULL' : ''}
          AND (
            p.name ILIKE $${status ? '3' : '2'} OR 
            p.description ILIKE $${status ? '3' : '2'} OR
            p.fts_vector @@ plainto_tsquery('english', $${status ? '4' : '3'})
          )
        ORDER BY p.created_at DESC
        LIMIT $${status ? '5' : '4'} OFFSET $${status ? '6' : '5'}
      `;

      const searchPattern = `%${search}%`;
      const params = [userId];
      if (status) params.push(status);
      params.push(searchPattern, search);
      params.push(paginationOptions.limit || 20);
      params.push((paginationOptions.page - 1) * (paginationOptions.limit || 20));

      const data = await this.safeQuery('all', searchQuery, params);

      // Подсчет общего количества
      const countQuery = searchQuery.replace(
        'SELECT p.*',
        'SELECT COUNT(*) as total'
      ).replace(/LIMIT .* OFFSET .*$/, '');

      const { total } = await this.safeQuery('get', countQuery, params.slice(0, -2)) || { total: 0 };

      return {
        data,
        pagination: {
          page: paginationOptions.page || 1,
          limit: paginationOptions.limit || 20,
          total: parseInt(total),
          totalPages: Math.ceil(total / (paginationOptions.limit || 20))
        }
      };
    }

    return await super.findAll({ ...paginationOptions, where });
  }

  /**
   * Обновляет статус площадки
   * @param {number} id - ID площадки
   * @param {string} status - Новый статус
   * @returns {Promise<Object>} Обновленная площадка
   */
  static async updateStatus(id, status) {
    const validStatuses = ['draft', 'pending_review', 'active', 'paused', 'suspended', 'rejected', 'archived'];
    if (!validStatuses.includes(status)) {
      throw new ValidationError(`Invalid status: ${status}`);
    }

    // Если активируем площадку, устанавливаем published_at
    const updates = { status };
    if (status === 'active') {
      const platform = await this.findById(id);
      if (platform && !platform.published_at) {
        updates.published_at = new Date().toISOString();
      }
    }

    return await super.update(id, updates);
  }

  /**
   * Выполняет поиск площадок
   * @param {Object} filters - Фильтры поиска
   * @param {Object} options - Опции пагинации
   * @returns {Promise<Object>} Результаты поиска
   */
  static async search(filters = {}, options = {}) {
    const {
      query,
      type,
      status = 'active',
      category,
      minAudience,
      maxAudience,
      priceRange,
      verificationStatus,
      language
    } = filters;

    const {
      page = 1,
      limit = 20,
      orderBy = 'created_at',
      orderDir = 'DESC'
    } = options;

    const whereConditions = ['p.deleted_at IS NULL'];
    const params = [];
    let paramIndex = 1;

    // Полнотекстовый поиск
    if (query) {
      whereConditions.push(`(
        p.fts_vector @@ plainto_tsquery('english', $${paramIndex}) OR
        p.name ILIKE $${paramIndex + 1} OR
        p.description ILIKE $${paramIndex + 1}
      )`);
      params.push(query, `%${query}%`);
      paramIndex += 2;
    }

    // Фильтр по статусу
    if (status) {
      whereConditions.push(`p.status = $${paramIndex}`);
      params.push(status);
      paramIndex++;
    }

    // Фильтр по типу
    if (type) {
      whereConditions.push(`p.type = $${paramIndex}`);
      params.push(type);
      paramIndex++;
    }

    // Фильтр по категории
    if (category) {
      whereConditions.push(`p.primary_category = $${paramIndex}`);
      params.push(category);
      paramIndex++;
    }

    // Фильтр по языку
    if (language) {
      whereConditions.push(`p.language = $${paramIndex}`);
      params.push(language);
      paramIndex++;
    }

    // Дополнительные фильтры через JOIN с другими таблицами
    const sortColumns = new Map([
      ['quality_score', 'perf.quality_score'], ['created_at', 'p.created_at'],
      ['name', 'p.name'], ['updated_at', 'p.updated_at'], ['published_at', 'p.published_at']
    ]);
    const sortColumn = sortColumns.get(orderBy) || 'p.created_at';
    const direction = orderDir === 'ASC' ? 'ASC' : 'DESC';
    let joins = sortColumn === 'perf.quality_score'
      ? ' LEFT JOIN platform_performance perf ON p.id = perf.platform_id' : '';

    if (minAudience || maxAudience) {
      joins += ' JOIN platform_audience pa ON p.id = pa.platform_id';
      if (minAudience) {
        whereConditions.push(`pa.audience_size >= $${paramIndex}`);
        params.push(minAudience);
        paramIndex++;
      }
      if (maxAudience) {
        whereConditions.push(`pa.audience_size <= $${paramIndex}`);
        params.push(maxAudience);
        paramIndex++;
      }
    }

    if (priceRange) {
      joins += ' JOIN platform_pricing pp ON p.id = pp.platform_id';
      whereConditions.push(`pp.price_range = $${paramIndex}`);
      params.push(priceRange);
      paramIndex++;
    }

    if (verificationStatus) {
      joins += ' JOIN platform_verification pv ON p.id = pv.platform_id';
      whereConditions.push(`pv.verification_status = $${paramIndex}`);
      params.push(verificationStatus);
      paramIndex++;
    }

    const whereClause = whereConditions.join(' AND ');
    const offset = (page - 1) * limit;

    // Получение данных
    params.push(limit, offset);
    const dataQuery = `
      SELECT p.* 
      FROM ${this.tableName} p
      ${joins}
      WHERE ${whereClause}
      ORDER BY ${query ? `ts_rank(p.fts_vector, plainto_tsquery('english', $1)) DESC,` : ''} 
               ${sortColumn} ${direction} NULLS LAST, p.id
      LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
    `;

    const data = await this.safeQuery('all', dataQuery, params);

    // Подсчет общего количества
    const countQuery = `
      SELECT COUNT(*) as total 
      FROM ${this.tableName} p
      ${joins}
      WHERE ${whereClause}
    `;

    const { total } = await this.safeQuery('get', countQuery, params.slice(0, -2)) || { total: 0 };

    return {
      data,
      pagination: {
        page,
        limit,
        total: parseInt(total),
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  /**
   * Находит похожие площадки
   * @param {number} platformId - ID площадки
   * @param {number} limit - Количество результатов
   * @returns {Promise<Array>} Похожие площадки
   */
  static async findSimilar(platformId, limit = MODEL_LIMITS.PLATFORM.SIMILAR_PLATFORMS_LIMIT) {
    const platform = await this.findById(platformId);
    if (!platform) {
      throw new NotFoundError('Platform not found');
    }

    const query = `
      WITH platform_data AS (
        SELECT type, subtype, primary_category, language
        FROM ${this.tableName}
        WHERE id = $1
      )
      SELECT p.*,
        (
          CASE WHEN p.type = pd.type THEN 3 ELSE 0 END +
          CASE WHEN p.subtype = pd.subtype THEN 2 ELSE 0 END +
          CASE WHEN p.primary_category = pd.primary_category THEN 2 ELSE 0 END +
          CASE WHEN p.language = pd.language THEN 1 ELSE 0 END
        ) as similarity_score
      FROM ${this.tableName} p, platform_data pd
      WHERE p.id != $1
        AND p.status = 'active'
        AND p.deleted_at IS NULL
      ORDER BY similarity_score DESC, p.created_at DESC
      LIMIT $2
    `;

    return await this.safeQuery('all', query, [platformId, limit]);
  }

  /**
   * Получает топ площадки
   * @param {string} criteria - Критерий (quality, popularity, revenue)
   * @param {number} limit - Количество
   * @returns {Promise<Array>} Топ площадки
   */
  static async getTop(criteria = 'quality', limit = 10) {
    let orderBy = '';
    let joins = '';

    switch (criteria) {
      case 'quality':
        joins = 'JOIN platform_performance pp ON p.id = pp.platform_id';
        orderBy = 'pp.quality_score DESC';
        break;
      case 'popularity':
        joins = 'JOIN platform_performance pp ON p.id = pp.platform_id';
        orderBy = 'pp.total_campaigns DESC';
        break;
      case 'revenue':
        joins = 'JOIN platform_performance pp ON p.id = pp.platform_id';
        orderBy = 'pp.total_revenue DESC';
        break;
      case 'audience':
        joins = 'JOIN platform_audience pa ON p.id = pa.platform_id';
        orderBy = 'pa.audience_size DESC';
        break;
      default:
        orderBy = 'p.created_at DESC';
    }

    const query = `
      SELECT p.*
      FROM ${this.tableName} p
      ${joins}
      WHERE p.status = 'active'
        AND p.deleted_at IS NULL
      ORDER BY ${orderBy}
      LIMIT $1
    `;

    return await this.safeQuery('all', query, [limit]);
  }

  /**
   * Подсчитывает площадки по статусам
   * @param {number} userId - ID пользователя (опционально)
   * @returns {Promise<Object>} Счетчики по статусам
   */
  static async countByStatus(userId = null) {
    const whereClause = userId ? 'WHERE user_id = $1' : '';
    const params = userId ? [userId] : [];

    const query = `
      SELECT 
        status,
        COUNT(*) as count
      FROM ${this.tableName}
      ${whereClause}
      ${whereClause ? 'AND' : 'WHERE'} deleted_at IS NULL
      GROUP BY status
    `;

    const results = await this.safeQuery('all', query, params);

    return results.reduce((acc, row) => {
      acc[row.status] = parseInt(row.count);
      return acc;
    }, {});
  }

  /**
   * Клонирует площадку
   * @param {number} id - ID площадки для клонирования
   * @param {Object} overrides - Поля для переопределения
   * @returns {Promise<Object>} Новая площадка
   */
  static async clone(id, overrides = {}) {
    const original = await this.findById(id);
    if (!original) {
      throw new NotFoundError('Platform not found');
    }

    // Удаляем системные поля
    delete original.id;
    delete original.created_at;
    delete original.updated_at;
    delete original.published_at;
    delete original.deleted_at;

    // Применяем переопределения
    const newData = {
      ...original,
      ...overrides,
      name: overrides.name || `${original.name} (Copy)`,
      url: overrides.url || `${original.url}-copy-${Date.now()}`,
      status: 'draft'
    };

    return await this.create(newData);
  }

  /**
   * Архивирует неактивные площадки
   * @param {number} days - Дни неактивности
   * @returns {Promise<number>} Количество архивированных
   */
  static async archiveInactive(days = 90) {
    const query = `
      UPDATE ${this.tableName}
      SET status = 'archived', deleted_at = CURRENT_TIMESTAMP
      WHERE status IN ('draft', 'paused')
        AND deleted_at IS NULL
        AND updated_at < CURRENT_TIMESTAMP - INTERVAL '${days} days'
    `;

    const result = await this.safeQuery('run', query);

    if (result.changes > 0) {
      logger.info('Inactive platforms archived', { count: result.changes });
    }

    return result.changes;
  }
}

module.exports = PlatformModel;