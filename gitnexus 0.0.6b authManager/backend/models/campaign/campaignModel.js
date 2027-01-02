// *project*\backend/models/campaign/campaignModel.js


/**
 * @file Модель для работы с кампаниями (PostgreSQL версия)
 * @module models/campaign/campaignModel
 * @requires models/BaseModel
 */

const BaseModel = require('../baseModel');
const { MODEL_LIMITS, STATUS, PAGINATION } = require('../../constants');

class CampaignModel extends BaseModel {
  static tableName = 'campaigns';

  /**
   * Создает новую кампанию
   * @param {Object} campaignData - Данные кампании
   * @returns {Promise<Object>} Созданная кампания
   */
  static async create(campaignData) {
    const {
      user_id, title, description, objective,
      budget_total, budget_daily, currency,
      start_date, end_date,
      external_id, external_system,
      is_test_campaign = false,
      requires_approval = true
    } = campaignData;

    return await super.create({
      user_id, title, description, objective,
      budget_total, budget_daily, currency,
      start_date, end_date,
      external_id, external_system,
      is_test_campaign, requires_approval,
      status: 'draft',
      budget_spent: 0
    });
  }

  /**
   * Находит все кампании пользователя с расширенными опциями
   * @param {number} userId - ID пользователя
   * @param {Object} options - Опции фильтрации
   * @returns {Promise<Object>} Результат с пагинацией
   */
  static async findByUserId(userId, options = {}) {
    const {
      status = null,
      includeDeleted = false,
      search = null,
      ...paginationOptions
    } = options;

    const where = { user_id: userId, planning_only: false };

    if (status) {
      where.status = status;
    }

    if (!includeDeleted) {
      where.deleted_at = null;
    }

    // Если есть поисковый запрос - используем PostgreSQL полнотекстовый поиск
    if (search) {
      const searchQuery = `
        SELECT c.* FROM campaigns c
        WHERE c.user_id = $1 AND NOT c.planning_only
          ${status ? 'AND c.status = $2' : ''}
          ${!includeDeleted ? 'AND c.deleted_at IS NULL' : ''}
          AND (
            c.title ILIKE $${status ? '3' : '2'} OR 
            c.description ILIKE $${status ? '3' : '2'} OR
            c.fts_vector @@ plainto_tsquery('english', $${status ? '4' : '3'})
          )
        ORDER BY c.created_at DESC
        LIMIT $${status ? '5' : '4'} OFFSET $${status ? '6' : '5'}
      `;

      const searchPattern = `%${search}%`;
      const params = [userId];
      if (status) params.push(status);
      params.push(searchPattern, search);
      params.push(paginationOptions.limit || PAGINATION.DEFAULT_LIMIT);
      params.push((paginationOptions.page - 1) * (paginationOptions.limit || PAGINATION.DEFAULT_LIMIT));

      const data = await this.safeQuery('all', searchQuery, params);

      // Подсчет общего количества для поиска
      const countQuery = searchQuery.replace(
        'SELECT c.*',
        'SELECT COUNT(*) as total'
      ).replace(/LIMIT .* OFFSET .*$/, '');

      const { total } = await this.safeQuery('get', countQuery, params.slice(0, -2)) || { total: 0 };

      return {
        data,
        pagination: {
          page: paginationOptions.page || PAGINATION.DEFAULT_PAGE,
          limit: paginationOptions.limit || PAGINATION.DEFAULT_LIMIT,
          total: parseInt(total),
          totalPages: Math.ceil(total / (paginationOptions.limit || 20))
        }
      };
    }

    return await super.findAll({ ...paginationOptions, where });
  }

  /**
   * Находит все кампании с расширенными фильтрами (для админов)
   * @param {Object} options - Опции фильтрации
   * @returns {Promise<Object>} Результат с пагинацией
   */
  static async findAll(options = {}) {
    const {
      status = null,
      includeDeleted = false,
      search = null,
      objective = null,
      budgetMin = null,
      budgetMax = null,
      dateFrom = null,
      dateTo = null,
      userId = null,
      page = 1,
      limit = 20,
      sortBy = 'created_at',
      sortOrder = 'DESC'
    } = options;

    // Строим базовые условия WHERE
    const whereConditions = [];
    const params = [];
    let paramIndex = 1;

    // Фильтр по удаленным
    if (!includeDeleted) {
      whereConditions.push('c.deleted_at IS NULL');
    }

    // Фильтр по статусу
    if (status) {
      whereConditions.push(`c.status = $${paramIndex}`);
      params.push(status);
      paramIndex++;
    }

    if (options.pendingReview) {
      whereConditions.push("c.approval_status = 'pending' AND NOT c.planning_only");
    }

    // Фильтр по пользователю (если указан)
    if (userId) {
      whereConditions.push(`c.user_id = $${paramIndex}`);
      params.push(userId);
      paramIndex++;
    }

    // Фильтр по цели
    if (objective) {
      whereConditions.push(`c.objective = $${paramIndex}`);
      params.push(objective);
      paramIndex++;
    }

    // Фильтр по бюджету
    if (budgetMin !== null) {
      whereConditions.push(`c.budget_total >= $${paramIndex}`);
      params.push(budgetMin);
      paramIndex++;
    }

    if (budgetMax !== null) {
      whereConditions.push(`c.budget_total <= $${paramIndex}`);
      params.push(budgetMax);
      paramIndex++;
    }

    // Фильтр по датам
    if (dateFrom) {
      whereConditions.push(`c.start_date >= $${paramIndex}`);
      params.push(dateFrom);
      paramIndex++;
    }

    if (dateTo) {
      whereConditions.push(`c.end_date <= $${paramIndex}`);
      params.push(dateTo);
      paramIndex++;
    }

    // Поисковый запрос
    if (search) {
      whereConditions.push(`(c.title ILIKE $${paramIndex} OR c.description ILIKE $${paramIndex})`);
      params.push(`%${search}%`);
      paramIndex++;
    }

    const whereClause = whereConditions.length > 0
      ? 'WHERE ' + whereConditions.join(' AND ')
      : '';

    // Получаем общее количество
    const countQuery = `
    SELECT COUNT(*) as total 
    FROM campaigns c 
    ${whereClause}
  `;

    const { total } = await this.safeQuery('get', countQuery, params) || { total: 0 };

    // Получаем данные с пагинацией
    const sortable = ['created_at', 'updated_at', 'id', 'title', 'status', 'objective',
      'start_date', 'end_date', 'budget_total', 'budget_spent', 'quality_score'];
    const column = sortable.includes(sortBy) ? sortBy : 'created_at';
    const direction = sortOrder === 'ASC' ? 'ASC' : 'DESC';
    params.push(limit, (page - 1) * limit);
    const dataQuery = `
    SELECT c.* 
    FROM campaigns c
    ${whereClause}
    ORDER BY c.${column} ${direction}, c.id DESC
    LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
  `;

    const data = await this.safeQuery('all', dataQuery, params);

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
   * Получает общую статистику по всем кампаниям
   * @returns {Promise<Object>} Общая статистика
   */
  static async getOverallStats() {
    const query = `
    SELECT 
      COUNT(*) as total,
      COUNT(CASE WHEN status = 'active' THEN 1 END) as active,
      COUNT(CASE WHEN status = 'draft' THEN 1 END) as draft,
      COUNT(CASE WHEN status = 'paused' THEN 1 END) as paused,
      COUNT(CASE WHEN status = 'completed' THEN 1 END) as completed,
      COUNT(CASE WHEN status = 'pending_approval' THEN 1 END) as pending_approval,
      COUNT(CASE WHEN status = 'rejected' THEN 1 END) as rejected,
      COALESCE(SUM(budget_total), 0) as total_budget,
      COALESCE(SUM(budget_spent), 0) as total_spent,
      AVG(CASE 
        WHEN budget_total > 0 
        THEN (budget_spent / budget_total * 100) 
        ELSE 0 
      END) as avg_completion_rate
    FROM campaigns
    WHERE deleted_at IS NULL
  `;

    const result = await this.safeQuery('get', query);

    return {
      total: parseInt(result.total),
      active: parseInt(result.active),
      draft: parseInt(result.draft),
      paused: parseInt(result.paused),
      completed: parseInt(result.completed),
      pending_approval: parseInt(result.pending_approval),
      rejected: parseInt(result.rejected),
      total_budget: parseFloat(result.total_budget),
      total_spent: parseFloat(result.total_spent),
      avg_completion_rate: Math.round(parseFloat(result.avg_completion_rate || 0))
    };
  }

  /**
   * Обновляет статус кампании
   * @param {number} id - ID кампании
   * @param {string} status - Новый статус
   * @returns {Promise<Object>} Обновленная кампания
   */
  static async updateStatus(id, status) {
    return await super.update(id, { status });
  }

  /**
   * Обновляет статус модерации
   * @param {number} id - ID кампании
   * @param {string} approvalStatus - Статус модерации
   * @param {number} approvedBy - ID модератора
   * @param {string} notes - Примечания
   * @returns {Promise<Object>} Обновленная кампания
   */
  static async updateApprovalStatus(id, approvalStatus, approvedBy, notes = null) {
    const updates = {
      approval_status: approvalStatus,
      approved_by: approvedBy,
      approval_notes: notes,
      approved_at: new Date().toISOString()
    };
    // Убираем null значения
    Object.keys(updates).forEach(key => {
      if (updates[key] === null || updates[key] === undefined) {
        delete updates[key];
      }
    });
    return await this.update(id, updates);
  }

  /**
   * Обновляет потраченный бюджет
   * @param {number} id - ID кампании
   * @param {number} amount - Сумма для добавления
   * @returns {Promise<Object>} Обновленная кампания
   */
  static async incrementBudgetSpent(id, amount) {
    const query = `
      UPDATE campaigns 
      SET budget_spent = budget_spent + $1 
      WHERE id = $2 AND deleted_at IS NULL
      RETURNING *
    `;

    const result = await this.safeQuery('get', query, [amount, id]);

    if (!result) {
      throw new NotFoundError('Campaign not found');
    }

    return result;
  }

  /**
   * Находит кампании для модерации с пагинацией
   * @param {Object} options - Опции пагинации
   * @returns {Promise<Object>} Результат с пагинацией
   */
  static async findPendingModeration(options = {}) {
    return this.findAll({ ...options, status: 'pending_approval', pendingReview: true });
  }

  /**
   * Находит активные кампании с истекающим бюджетом
   * @param {number} threshold - Порог в процентах
   * @returns {Promise<Array>} Массив кампаний
   */
  static async findLowBudgetCampaigns(threshold = MODEL_LIMITS.CAMPAIGN.LOW_BUDGET_THRESHOLD) {
    const query = `
      SELECT * FROM campaigns
      WHERE status = 'active' AND NOT planning_only
        AND deleted_at IS NULL
        AND (budget_spent / budget_total) > $1
    `;

    return await this.safeQuery('all', query, [(100 - threshold) / 100]);
  }

  /**
   * Находит завершающиеся кампании
   * @param {number} days - Количество дней до завершения
   * @returns {Promise<Array>} Массив кампаний
   */
  static async findEndingSoon(days = MODEL_LIMITS.CAMPAIGN.ENDING_SOON_DAYS) {
    const query = `
      SELECT * FROM campaigns
      WHERE status = 'active' AND NOT planning_only
        AND deleted_at IS NULL
        AND end_date <= CURRENT_DATE + INTERVAL '${days} days'
        AND end_date >= CURRENT_DATE
    `;

    return await this.safeQuery('all', query, []);
  }

  /**
   * Подсчитывает кампании по статусам для пользователя
   * @param {number} userId - ID пользователя
   * @returns {Promise<Object>} Объект со счетчиками
   */
  static async countByStatus(userId) {
    const query = `
      SELECT 
        status,
        COUNT(*) as count
      FROM campaigns
      WHERE user_id = $1 AND deleted_at IS NULL
      GROUP BY status
    `;

    const results = await this.safeQuery('all', query, [userId]);

    return results.reduce((acc, row) => {
      acc[row.status] = parseInt(row.count);
      return acc;
    }, {});
  }

  /**
   * Проверяет доступность имени кампании для пользователя
   * @param {number} userId - ID пользователя
   * @param {string} title - Название кампании
   * @returns {Promise<boolean>} Доступность имени
   */
  static async checkTitleAvailability(userId, title) {
    const count = await this.count({
      user_id: userId,
      title: title,
      deleted_at: null
    });

    return count === 0;
  }
}

module.exports = CampaignModel;