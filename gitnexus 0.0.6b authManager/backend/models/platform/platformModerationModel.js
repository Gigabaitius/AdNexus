/**
 * @file Модель для работы с модерацией площадок
 * @module models/platform/platformModerationModel
 * @requires models/BaseModel
 */

const BaseModel = require('../baseModel');
const { ValidationError, NotFoundError } = require('../../utils/errors');
const logger = require('../../utils/logger');
const { MODEL_LIMITS, STATUS, RANGES, PAGINATION } = require('../../constants');

class PlatformModerationModel extends BaseModel {
  static tableName = 'platform_moderation';

  /**
   * Создает запись модерации для площадки
   * @param {number} platformId - ID площадки
   * @param {Object} moderationData - Данные модерации
   * @returns {Promise<Object>} Созданная запись
   */
  static async create(platformId, moderationData = {}) {
    const query = `
      INSERT INTO ${this.tableName} (
        platform_id,
        moderation_status,
        moderation_priority
      ) VALUES ($1, $2, $3)
      ON CONFLICT (platform_id) DO NOTHING
      RETURNING *
    `;

    const result = await this.safeQuery('get', query, [
      platformId,
      moderationData.moderation_status || 'pending',
      moderationData.moderation_priority || 'normal'
    ]);

    return result;
  }

  /**
   * Находит модерацию по ID площадки
   * @param {number} platformId - ID площадки
   * @returns {Promise<Object|null>} Данные модерации
   */
  static async findByPlatformId(platformId) {
    const query = `SELECT * FROM ${this.tableName} WHERE platform_id = $1`;
    const result = await this.safeQuery('get', query, [platformId]);
    
    if (result) {
      // Парсим JSON поля
      result.moderation_flags = this.parseJSON(result.moderation_flags);
      result.content_issues = this.parseJSON(result.content_issues);
      result.compliance_issues = this.parseJSON(result.compliance_issues);
      result.moderation_history = this.parseJSON(result.moderation_history);
    }
    
    return result;
  }

  /**
   * Обновляет статус модерации
   * @param {number} platformId - ID площадки
   * @param {string} status - Новый статус
   * @param {number} moderatorId - ID модератора
   * @param {string} notes - Заметки модератора
   * @returns {Promise<Object>} Обновленная запись
   */
  static async updateStatus(platformId, status, moderatorId, notes = null) {
    const validStatuses = ['pending', 'in_review', 'approved', 'rejected', 'requires_changes'];
    if (!validStatuses.includes(status)) {
      throw new ValidationError(`Invalid moderation status: ${status}`);
    }

    // Получаем текущие данные для истории
    const current = await this.findByPlatformId(platformId);
    if (!current) {
      throw new NotFoundError('Platform moderation not found');
    }

    // Добавляем в историю
    const history = current.moderation_history || [];
    history.push({
      timestamp: new Date().toISOString(),
      from_status: current.moderation_status,
      to_status: status,
      moderator_id: moderatorId,
      notes: notes
    });

    const query = `
      UPDATE ${this.tableName}
      SET 
        moderation_status = $1,
        moderated_by = $2,
        moderated_at = CURRENT_TIMESTAMP,
        moderation_notes = $3,
        moderation_history = $4
      WHERE platform_id = $5
      RETURNING *
    `;

    const result = await this.safeQuery('get', query, [
      status, moderatorId, notes, JSON.stringify(history), platformId
    ]);

    logger.info('Platform moderation status updated', {
      platformId,
      status,
      moderatorId
    });

    // Парсим JSON поля в ответе
    result.moderation_history = history;
    result.moderation_flags = this.parseJSON(result.moderation_flags);
    result.content_issues = this.parseJSON(result.content_issues);
    result.compliance_issues = this.parseJSON(result.compliance_issues);

    return result;
  }

  /**
   * Добавляет флаг модерации
   * @param {number} platformId - ID площадки
   * @param {string} flag - Флаг
   * @param {string} reason - Причина
   * @returns {Promise<Object>} Обновленная запись
   */
  static async addFlag(platformId, flag, reason) {
    const current = await this.findByPlatformId(platformId);
    if (!current) {
      throw new NotFoundError('Platform moderation not found');
    }

    const flags = current.moderation_flags || [];
    flags.push({
      flag,
      reason,
      added_at: new Date().toISOString()
    });

    const query = `
      UPDATE ${this.tableName}
      SET moderation_flags = $1
      WHERE platform_id = $2
      RETURNING *
    `;

    const result = await this.safeQuery('get', query, [
      JSON.stringify(flags), platformId
    ]);

    result.moderation_flags = flags;

    return result;
  }

  /**
   * Добавляет проблему контента
   * @param {number} platformId - ID площадки
   * @param {string} issue - Проблема
   * @param {string} severity - Серьезность (low, medium, high)
   * @returns {Promise<Object>} Обновленная запись
   */
  static async addContentIssue(platformId, issue, severity = 'medium') {
    const current = await this.findByPlatformId(platformId);
    if (!current) {
      throw new NotFoundError('Platform moderation not found');
    }

    const issues = current.content_issues || [];
    issues.push({
      issue,
      severity,
      detected_at: new Date().toISOString(),
      resolved: false
    });

    // Обновляем приоритет модерации если проблема серьезная
    let priority = current.moderation_priority;
    if (severity === 'high' && priority !== 'urgent') {
      priority = 'high';
    }

    const query = `
      UPDATE ${this.tableName}
      SET 
        content_issues = $1,
        moderation_priority = $2
      WHERE platform_id = $3
      RETURNING *
    `;

    const result = await this.safeQuery('get', query, [
      JSON.stringify(issues), priority, platformId
    ]);

    result.content_issues = issues;

    return result;
  }

  /**
   * Регистрирует жалобу на площадку
   * @param {number} platformId - ID площадки
   * @param {Object} reportData - Данные жалобы
   * @returns {Promise<Object>} Обновленная запись
   */
  static async addReport(platformId, reportData) {
    const { reporter_id, reason, details } = reportData;

    const query = `
      UPDATE ${this.tableName}
      SET 
        total_reports = total_reports + 1,
        last_reported_at = CURRENT_TIMESTAMP,
        moderation_priority = CASE
          WHEN total_reports >= 10 THEN 'urgent'
          WHEN total_reports >= 5 THEN 'high'
          ELSE moderation_priority
        END
      WHERE platform_id = $1
      RETURNING *
    `;

    const result = await this.safeQuery('get', query, [platformId]);

    logger.info('Platform reported', {
      platformId,
      reporterId: reporter_id,
      reason
    });

    return result;
  }

  /**
   * Находит площадки для модерации
   * @param {Object} options - Опции фильтрации
   * @returns {Promise<Object>} Результаты с пагинацией
   */
  static async findPendingModeration(options = {}) {
    const {
      priority = null,
      status = 'pending',
      page = 1,
      limit = 20
    } = options;

    const whereConditions = [`pm.moderation_status = $1`, "p.status = 'pending_review'", 'p.deleted_at IS NULL'];
    const params = [status];
    let paramIndex = 2;

    if (priority) {
      whereConditions.push(`pm.moderation_priority = $${paramIndex}`);
      params.push(priority);
      paramIndex++;
    }

    const whereClause = whereConditions.join(' AND ');
    const offset = (page - 1) * limit;

    // Получаем данные
    params.push(limit, offset);
    const dataQuery = `
      SELECT 
        pm.*,
        p.name,
        p.type,
        p.url, p.description, p.user_id, a.audience_size,
        pr.pricing_model, pr.price_cpm, pr.price_cpc, pr.price_cpa, pr.currency,
        pr.price_flat_daily, pr.price_flat_weekly, pr.price_flat_monthly,
        p.created_at as platform_created_at,
        u.username as owner_username,
        u.email as owner_email
      FROM ${this.tableName} pm
      JOIN platforms p ON pm.platform_id = p.id
      JOIN users u ON p.user_id = u.id
      LEFT JOIN platform_audience a ON p.id = a.platform_id
      LEFT JOIN platform_pricing pr ON p.id = pr.platform_id
      WHERE ${whereClause}
      ORDER BY 
        CASE pm.moderation_priority
          WHEN 'urgent' THEN 1
          WHEN 'high' THEN 2
          WHEN 'normal' THEN 3
          WHEN 'low' THEN 4
        END,
        pm.total_reports DESC,
        p.created_at ASC
      LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
    `;

    const data = await this.safeQuery('all', dataQuery, params);

    // Подсчет общего количества
    const countQuery = `
      SELECT COUNT(*) as total 
      FROM ${this.tableName} pm
      JOIN platforms p ON pm.platform_id = p.id
      WHERE ${whereClause}
    `;
    
    const { total } = await this.safeQuery('get', countQuery, params.slice(0, -2)) || { total: 0 };

    // Парсим JSON поля
    data.forEach(item => {
      item.moderation_flags = this.parseJSON(item.moderation_flags);
      item.content_issues = this.parseJSON(item.content_issues);
      item.compliance_issues = this.parseJSON(item.compliance_issues);
      item.moderation_history = this.parseJSON(item.moderation_history);
    });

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
   * Устанавливает дату следующей проверки
   * @param {number} platformId - ID площадки
   * @param {Date} date - Дата проверки
   * @returns {Promise<Object>} Обновленная запись
   */
  static async setNextReviewDate(platformId, date) {
    const query = `
      UPDATE ${this.tableName}
      SET next_review_date = $1
      WHERE platform_id = $2
      RETURNING *
    `;

    return await this.safeQuery('get', query, [date, platformId]);
  }

  /**
   * Получает статистику модерации
   * @returns {Promise<Object>} Статистика
   */
  static async getStatistics() {
    const query = `
      SELECT 
        COUNT(*) as total,
        COUNT(CASE WHEN moderation_status = 'pending' THEN 1 END) as pending,
        COUNT(CASE WHEN moderation_status = 'in_review' THEN 1 END) as in_review,
        COUNT(CASE WHEN moderation_status = 'approved' THEN 1 END) as approved,
        COUNT(CASE WHEN moderation_status = 'rejected' THEN 1 END) as rejected,
        COUNT(CASE WHEN moderation_status = 'requires_changes' THEN 1 END) as requires_changes,
        COUNT(CASE WHEN moderation_priority = 'urgent' THEN 1 END) as urgent,
        COUNT(CASE WHEN moderation_priority = 'high' THEN 1 END) as high_priority,
        COUNT(CASE WHEN total_reports > 0 THEN 1 END) as reported,
        AVG(total_reports) as avg_reports
      FROM ${this.tableName}
    `;

    const result = await this.safeQuery('get', query);
    
    return {
      total: parseInt(result.total) || 0,
      by_status: {
        pending: parseInt(result.pending) || 0,
        in_review: parseInt(result.in_review) || 0,
        approved: parseInt(result.approved) || 0,
        rejected: parseInt(result.rejected) || 0,
        requires_changes: parseInt(result.requires_changes) || 0
      },
      by_priority: {
        urgent: parseInt(result.urgent) || 0,
        high: parseInt(result.high_priority) || 0
      },
      reports: {
        total_reported: parseInt(result.reported) || 0,
        average_reports: parseFloat(result.avg_reports || 0).toFixed(2)
      }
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

module.exports = PlatformModerationModel;