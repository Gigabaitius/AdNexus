// *project*/backend/models/tagModel.js

const BaseModel = require('./baseModel');
const { MODEL_LIMITS, PAGINATION } = require('../constants');

/**
 * Модель для работы с тегами
 * @extends BaseModel
 */
class Tag extends BaseModel {
  static tableName = 'tags';

  /** Создает новый тег
   * @param {Object} tagData - Данные тега
   * @returns {Promise<Object>} Созданный тег
   */
  static async create(tagData) {
    const { name, category, description } = tagData;
    
    // Генерируем slug из имени
    const slug = name.toLowerCase().trim().replace(/\s+/g, '-').replace(/[^\w\-]/g, '');
    
    try {
      // Используем метод create из BaseModel
      const tag = await super.create({
        name: name.toLowerCase().trim(),
        category: category || 'other',
        description: description || null,
        slug: slug,
        usage_count: 0
      });
      
      return tag;
    } catch (error) {
      if (error.code === '23505') { // unique_violation в PostgreSQL
        throw new Error('Tag with this name already exists');
      }
      throw error;
    }
  }

  /** Находит тег по ID
   * @param {number} id - ID тега
   * @returns {Promise<Object|null>}
   */
  static async findById(id) {
    return super.findById(this.tableName, id);
  }

  /** Находит тег по имени
   * @param {string} name - Имя тега
   * @returns {Promise<Object|null>}
   */
  static async findByName(name) {
    const query = `SELECT * FROM ${this.tableName} WHERE LOWER(name) = LOWER($1)`;
    return await this.safeQuery('get', query, [name.trim()]);
  }

  /** Получает все теги с фильтрацией и пагинацией
   * @param {Object} options - Опции фильтрации
   * @returns {Promise<{data: Array, total: number}>}
   */
  static async findAll(options = {}) {
    const {
      category,
      search,
      sort = 'usage_count:desc',
      page = PAGINATION.DEFAULT_PAGE,
      limit = PAGINATION.DEFAULT_LIMIT
    } = options;

    let whereClause = '1=1';
    const params = [];
    let paramIndex = 1;

    if (category) {
      whereClause += ` AND category = $${paramIndex}`;
      params.push(category);
      paramIndex++;
    }

    if (search) {
      whereClause += ` AND (name ILIKE $${paramIndex} OR description ILIKE $${paramIndex + 1})`;
      params.push(`%${search}%`, `%${search}%`);
      paramIndex += 2;
    }

    // Подсчет общего количества
    const countQuery = `SELECT COUNT(*) as count FROM ${this.tableName} WHERE ${whereClause}`;
    const countResult = await this.safeQuery('get', countQuery, params);
    const total = parseInt(countResult?.count || 0);

    // Получение данных с пагинацией
    const [field, order] = sort.split(':');
    const validFields = ['name', 'usage_count', 'created_at', 'category'];
    const sortField = validFields.includes(field) ? field : 'usage_count';
    const sortOrder = order?.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

    // Вычисляем offset правильно
    const pageNum = parseInt(page) || 1;
    const limitNum = parseInt(limit) || 20;
    const offset = (pageNum - 1) * limitNum;

    // Добавляем параметры для LIMIT и OFFSET
    const dataQuery = `
    SELECT * FROM ${this.tableName} 
    WHERE ${whereClause}
    ORDER BY ${sortField} ${sortOrder}
    LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
  `;

    params.push(limitNum, offset);
    const data = await this.safeQuery('all', dataQuery, params);

    return { data, total };
  }

  /** Обновляет тег
   * @param {number} id - ID тега
   * @param {Object} updateData - Данные для обновления
   * @returns {Promise<Object>} Обновленный тег
   */
  static async update(id, updateData) {
    const fields = [];
    const values = [];

    for (const [key, value] of Object.entries(updateData)) {
      if (value !== undefined && ['name', 'category', 'description'].includes(key)) {
        fields.push(`${key} = ?`);
        values.push(key === 'name' ? value.toLowerCase().trim() : value);
      }
    }

    if (fields.length === 0) {
      throw new Error('No fields to update');
    }

    values.push(id);

    await this.safeQuery('run',
      `UPDATE ${this.tableName} SET ${fields.join(', ')} WHERE id = ?`,
      values
    );

    return this.findById(id);
  }

  /** Удаляет тег
   * @param {number} id - ID тега
   * @returns {Promise<boolean>} Успешность удаления
   */
  static async delete(id) {
    // Проверяем использование
    const tag = await this.findById(id);
    if (!tag) return false;

    if (tag.usage_count > 0) {
      throw new Error('Cannot delete tag that is in use');
    }

    const result = await this.safeQuery('run',
      `DELETE FROM ${this.tableName} WHERE id = ?`,
      [id]
    );

    return result.changes > 0;
  }

  /** Увеличивает счетчик использования
   * @param {number} id - ID тега
   * @returns {Promise<void>}
   */
  static async incrementUsage(id) {
    await this.safeQuery('run',
      `UPDATE ${this.tableName} SET usage_count = usage_count + 1 WHERE id = ?`,
      [id]
    );
  }

  /** Уменьшает счетчик использования
   * @param {number} id - ID тега
   * @returns {Promise<void>}
   */
  static async decrementUsage(id) {
    await this.safeQuery('run',
      `UPDATE ${this.tableName} SET usage_count = MAX(0, usage_count - 1) WHERE id = ?`,
      [id]
    );
  }

  /** Получает статистику использования тегов
   * @returns {Promise<Object>} Статистика
   */
  static async getUsageStatistics() {
    const query = `
    SELECT 
      COUNT(*) as total_tags,
      COUNT(DISTINCT category) as total_categories,
      MAX(usage_count) as max_usage,
      AVG(usage_count) as avg_usage,
      COUNT(CASE WHEN usage_count = 0 THEN 1 END) as unused_tags
    FROM ${this.tableName}
  `;

    const stats = await this.safeQuery('get', query);

    // Получаем топ тегов
    const topTags = await this.safeQuery('all',
      `SELECT name, category, usage_count 
     FROM ${this.tableName} 
     ORDER BY usage_count DESC 
     LIMIT 5`
    );

    // Получаем распределение по категориям
    const categoryStats = await this.safeQuery('all',
      `SELECT category, COUNT(*) as count, SUM(usage_count) as total_usage
     FROM ${this.tableName}
     GROUP BY category
     ORDER BY total_usage DESC`
    );

    return {
      overview: stats,
      topTags,
      categories: categoryStats
    };
  }

  /** Получает популярные теги
 * @param {number} limit - Лимит результатов
 * @returns {Promise<Array>}
 */
  static async getPopularTags(limit = 10) {
    const query = `
    SELECT * FROM ${this.tableName}
    ORDER BY usage_count DESC
    LIMIT $1
  `;

    return await this.safeQuery('all', query, [parseInt(limit) || 10]);
  }

  /** Получает категории тегов
   * @returns {Promise<Array>} Массив категорий
   */
  static async getCategories() {
    const query = `
    SELECT DISTINCT category, COUNT(*) as count 
    FROM ${this.tableName} 
    GROUP BY category 
    ORDER BY count DESC
  `;

    return await this.safeQuery('all', query);
  }

  /** Поиск тегов для автодополнения
 * @param {string} query - Поисковый запрос
 * @param {number} limit - Лимит результатов
 * @returns {Promise<Array>}
 */
  static async searchTags(query, limit = 10) {
    const searchQuery = `
    SELECT * FROM ${this.tableName}
    WHERE name ILIKE $1
    ORDER BY usage_count DESC
    LIMIT $2
  `;

    return await this.safeQuery('all', searchQuery, [`%${query}%`, parseInt(limit) || 10]);
  }

  /** Находит похожие теги на основе названия
   * @param {string} tagName - Имя тега
   * @param {number} limit - Лимит результатов
   * @returns {Promise<Array>} Массив похожих тегов
   */
  static async findSimilar(tagName, limit = 5) {
    const query = `
    SELECT * FROM ${this.tableName}
    WHERE name != ? AND (
      name LIKE ? OR 
      name LIKE ? OR
      name LIKE ?
    )
    ORDER BY usage_count DESC
    LIMIT ?
  `;

    const searchTerm = tagName.toLowerCase();
    return await this.safeQuery('all', query, [
      tagName,
      `%${searchTerm}%`,
      `${searchTerm}%`,
      `%${searchTerm}`,
      limit
    ]);
  }

  /** Обновляет счетчики использования для массива тегов
   * @param {Array<number>} tagIds - ID тегов
   * @returns {Promise<void>}
   */
  static async bulkIncrementUsage(tagIds) {
    if (!tagIds || tagIds.length === 0) return;

    const placeholders = tagIds.map(() => '?').join(',');
    const query = `
    UPDATE ${this.tableName} 
    SET usage_count = usage_count + 1 
    WHERE id IN (${placeholders})
  `;

    await this.safeQuery('run', query, tagIds);
  }

  /** Подсчитывает количество тегов с фильтрами
   * @param {string} whereClause - условие WHERE
   * @param {Array} params - параметры
   * @returns {Promise<number>}
   */
  static async count(tableName, whereClause = '1=1', params = []) {
    const query = `SELECT COUNT(*) as count FROM ${tableName || this.tableName} WHERE ${whereClause}`;
    const result = await this.safeQuery('get', query, params);
    return parseInt(result?.count || 0);
  }
}

module.exports = Tag;