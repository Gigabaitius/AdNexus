/**
 * @file Базовый класс для всех моделей с поддержкой PostgreSQL
 * @module models/BaseModel
 * @requires config/database
 * @requires utils/errors
 */

const { database } = require('../config/database');
const { DatabaseError, NotFoundError, ValidationError } = require('../utils/errors');
const { PAGINATION } = require('../constants');


class BaseModel {
  static db = database;
  static tableName = null;

  /**
   * Выполняет транзакцию
   * @param {Function} callback - Функция с операциями транзакции
   * @returns {Promise<any>} Результат транзакции
   */
  static async transaction(callback) {
    const client = await this.db.beginTransaction();
    try {
      const result = await callback(client);
      await this.db.commit(client);
      return result;
    } catch (error) {
      await this.db.rollback(client);
      throw error;
    }
  }

  /**
   * Безопасное выполнение запроса с обработкой ошибок
   * @param {string} method - Метод БД (get, all, run)
   * @param {string} query - SQL запрос
   * @param {Array} params - Параметры запроса
   * @returns {Promise<any>} Результат запроса
   */
  static async safeQuery(method, query, params = []) {
    try {
      // Конвертация плейсхолдеров из SQLite (?) в PostgreSQL ($1, $2, etc.)
      let pgQuery = query;
      let paramIndex = 1;
      while (pgQuery.includes('?')) {
        pgQuery = pgQuery.replace('?', `$${paramIndex}`);
        paramIndex++;
      }

      return await this.db[method](pgQuery, params);
    } catch (error) {
      // Обработка ошибок PostgreSQL
      if (error.code === '23505') { // unique_violation
        throw new ValidationError('Unique constraint violation', {
          code: error.code,
          constraint: error.constraint
        });
      }
      if (error.code === '23503') { // foreign_key_violation
        throw new ValidationError('Foreign key constraint violation', {
          code: error.code,
          constraint: error.constraint
        });
      }
      if (error.code === '23502') { // not_null_violation
        throw new ValidationError('Not null constraint violation', {
          code: error.code,
          column: error.column
        });
      }
      throw new DatabaseError(`Database operation failed: ${error.message}`, {
        query,
        method,
        originalError: error
      });
    }
  }

  /**
   * Находит запись по ID
   * @param {number} id - ID записи
   * @returns {Promise<Object|null>} Найденная запись
   */
  static async findById(id) {
    const query = `SELECT * FROM ${this.tableName} WHERE id = ?`;
    return await this.safeQuery('get', query, [id]);
  }

  /**
   * Находит все записи с пагинацией
   * @param {Object} options - Опции поиска
   * @returns {Promise<Object>} Результаты с метаданными
   */
  static async findAll(options = {}) {
    const {
      page = PAGINATION.DEFAULT_PAGE, // Заменено 1
      limit = PAGINATION.DEFAULT_LIMIT, // Заменено 20
      where = {},
      orderBy = 'created_at',
      orderDir = 'DESC'
    } = options;

    const offset = (page - 1) * limit;

    // Построение WHERE условий
    const whereConditions = [];
    const whereParams = [];

    Object.entries(where).forEach(([key, value]) => {
      if (value !== undefined && value !== null) {
        whereConditions.push(`${key} = ?`);
        whereParams.push(value);
      }
    });

    const whereClause = whereConditions.length > 0
      ? `WHERE ${whereConditions.join(' AND ')}`
      : '';

    // Получаем общее количество
    const countQuery = `SELECT COUNT(*) as total FROM ${this.tableName} ${whereClause}`;
    const { total } = await this.safeQuery('get', countQuery, whereParams) || { total: 0 };

    // Получаем данные
    const dataQuery = `
      SELECT * FROM ${this.tableName} 
      ${whereClause}
      ORDER BY ${orderBy} ${orderDir}
      LIMIT ? OFFSET ?
    `;

    const data = await this.safeQuery('all', dataQuery, [...whereParams, limit, offset]);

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
   * Создает новую запись
   * @param {Object} data - Данные для создания
   * @returns {Promise<Object>} Созданная запись
   */
  static async create(data) {
    const fields = Object.keys(data);
    const placeholders = fields.map((_, index) => `$${index + 1}`).join(', ');
    const values = Object.values(data);

    const query = `
      INSERT INTO ${this.tableName} (${fields.join(', ')})
      VALUES (${placeholders})
      RETURNING *
    `;

    const result = await this.db.get(query, values);

    if (!result) {
      throw new DatabaseError('Failed to create record');
    }

    return result;
  }

  /**
   * Обновляет запись
   * @param {number} id - ID записи
   * @param {Object} updates - Обновляемые поля
   * @returns {Promise<Object>} Обновленная запись
   */
  static async update(id, updates) {
    const fields = Object.keys(updates);
    if (fields.length === 0) {
      throw new ValidationError('No fields to update');
    }

    const setClause = fields.map((field, index) => `${field} = $${index + 1}`).join(', ');
    const values = [...Object.values(updates), id];

    const query = `
      UPDATE ${this.tableName} 
      SET ${setClause} 
      WHERE id = $${fields.length + 1}
      RETURNING *
    `;

    const result = await this.db.get(query, values);

    if (!result) {
      throw new NotFoundError(`${this.tableName} record not found`);
    }

    return result;
  }

  /**
   * Удаляет запись
   * @param {number} id - ID записи
   * @returns {Promise<boolean>} Успешность удаления
   */
  static async delete(id) {
    const query = `DELETE FROM ${this.tableName} WHERE id = ?`;
    const result = await this.safeQuery('run', query, [id]);

    if (result.changes === 0) {
      throw new NotFoundError(`${this.tableName} record not found`);
    }

    return true;
  }

  /**
   * Мягкое удаление записи
   * @param {number} id - ID записи
   * @returns {Promise<Object>} Обновленная запись
   */
  static async softDelete(id) {
    return await this.update(id, { deleted_at: new Date().toISOString() });
  }

  /**
   * Подсчитывает записи
   * @param {Object} where - Условия WHERE
   * @returns {Promise<number>} Количество записей
   */
  static async count(where = {}) {
    const whereConditions = [];
    const whereParams = [];

    Object.entries(where).forEach(([key, value]) => {
      if (value !== undefined && value !== null) {
        whereConditions.push(`${key} = ?`);
        whereParams.push(value);
      }
    });

    const whereClause = whereConditions.length > 0
      ? `WHERE ${whereConditions.join(' AND ')}`
      : '';

    const query = `SELECT COUNT(*) as count FROM ${this.tableName} ${whereClause}`;
    const result = await this.safeQuery('get', query, whereParams);

    return parseInt(result?.count || 0);
  }
}

module.exports = BaseModel;

