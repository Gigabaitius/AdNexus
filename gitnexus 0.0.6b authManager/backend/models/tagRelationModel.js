// *project*/backend/models/tagRelationModel.js

const { database } = require('../config/database');
const db = database.main; // Используем основную БД
const { MODEL_LIMITS } = require('../constants');

class TagRelation {
  /**
   * Создает связь между двумя тегами
   * @param {number} tagId1 - ID первого тега
   * @param {number} tagId2 - ID второго тега
   * @param {number} strength - Сила связи (0-1)
   * @param {string} relationType - Тип связи ('similar', 'parent', 'related')
   * @returns {Promise<Object>} Созданная связь
   */
  static async create(tagId1, tagId2, strength = 0.5, relationType = 'related') {
    if (strength < MODEL_LIMITS.TAG.RELATION_STRENGTH_MIN || strength > MODEL_LIMITS.TAG.RELATION_STRENGTH_MAX) {
      throw new Error(`Strength must be between ${MODEL_LIMITS.TAG.RELATION_STRENGTH_MIN} and ${MODEL_LIMITS.TAG.RELATION_STRENGTH_MAX}`);
    }

    // Всегда сохраняем меньший ID первым для избежания дубликатов
    const [tag1, tag2] = tagId1 < tagId2 ? [tagId1, tagId2] : [tagId2, tagId1];

    const result = await db.run(
      `INSERT INTO tag_relations (tag1_id, tag2_id, strength, relation_type)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(tag1_id, tag2_id) 
       DO UPDATE SET strength = ?, relation_type = ?`,
      [tag1, tag2, strength, relationType, strength, relationType]
    );

    return this.findRelation(tag1, tag2);
  }

  /** Находит связь между двумя тегами
   * @param {number} tagId1 - ID первого тега
   * @param {number} tagId2 - ID второго тега
   * @returns {Promise<Object|null>} Связь или null
   */
  static async findRelation(tagId1, tagId2) {
    const [tag1, tag2] = tagId1 < tagId2 ? [tagId1, tagId2] : [tagId2, tagId1];

    return db.get(
      'SELECT * FROM tag_relations WHERE tag1_id = ? AND tag2_id = ?',
      [tag1, tag2]
    );
  }

  /** Получает все связанные теги для указанного тега
   * @param {number} tagId - ID тега
   * @param {Object} options - Опции фильтрации
   * @returns {Promise<Array>} Массив связанных тегов
   */
  static async getRelatedTags(tagId, options = {}) {
    const { limit = MODEL_LIMITS.TAG.RELATED_TAGS_LIMIT, minStrength = MODEL_LIMITS.TAG.RELATED_TAGS_MIN_STRENGTH, relationType } = options;

    let query = `
      SELECT 
        t.id, t.name, t.category, t.usage_count,
        tr.strength, tr.relation_type
      FROM tag_relations tr
      JOIN tags t ON (
        CASE 
          WHEN tr.tag1_id = ? THEN tr.tag2_id 
          ELSE tr.tag1_id 
        END = t.id
      )
      WHERE (tr.tag1_id = ? OR tr.tag2_id = ?)
      AND tr.strength >= ?
    `;

    const params = [tagId, tagId, tagId, minStrength];

    if (relationType) {
      query += ' AND tr.relation_type = ?';
      params.push(relationType);
    }

    query += ' ORDER BY tr.strength DESC, t.usage_count DESC LIMIT ?';
    params.push(limit);

    return db.all(query, params);
  }

  /** Автоматически определяет связи на основе совместного использования
   * @param {number} minCoOccurrence - Минимальное количество совместных использований
   * @returns {Promise<number>} Количество созданных связей
   */
  static async generateRelationsFromUsage(minCoOccurrence = MODEL_LIMITS.TAG.MIN_CO_OCCURRENCE) {
    // Это пример запроса для campaign_tags
    // Позже добавим аналогичную логику для platform_tags
    const coOccurrences = await db.all(`
      SELECT 
        ct1.tag_id as tag1_id,
        ct2.tag_id as tag2_id,
        COUNT(*) as count
      FROM campaign_tags ct1
      JOIN campaign_tags ct2 ON ct1.campaign_id = ct2.campaign_id
      WHERE ct1.tag_id < ct2.tag_id
      GROUP BY ct1.tag_id, ct2.tag_id
      HAVING COUNT(*) >= ?
    `, [minCoOccurrence]);

    let created = 0;
    for (const pair of coOccurrences) {
      // Нормализуем силу связи (0-1) на основе частоты
      const strength = Math.min(pair.count / 50, MODEL_LIMITS.TAG.RELATION_STRENGTH_MAX); // 50 совместных использований = максимальная сила
      await this.create(pair.tag1_id, pair.tag2_id, strength, 'similar');
      created++;
    }

    return created;
  }

  /** Получает все связи с фильтрацией
   * @param {Object} filters - Фильтры
   * @returns {Promise<Array>} Массив связей
   */
  static async getRelations(filters = {}) {
    const { tagId, relationType, minStrength = 0 } = filters;

    let query = `
    SELECT 
      tr.*,
      t1.name as tag1_name,
      t1.category as tag1_category,
      t2.name as tag2_name,
      t2.category as tag2_category
    FROM tag_relations tr
    JOIN tags t1 ON tr.tag1_id = t1.id
    JOIN tags t2 ON tr.tag2_id = t2.id
    WHERE tr.strength >= ?
  `;

    const params = [minStrength];

    if (tagId) {
      query += ' AND (tr.tag1_id = ? OR tr.tag2_id = ?)';
      params.push(tagId, tagId);
    }

    if (relationType) {
      query += ' AND tr.relation_type = ?';
      params.push(relationType);
    }

    query += ' ORDER BY tr.strength DESC LIMIT 100';

    return await this.database.all(query, params);
  }

  /** Удаляет связь между тегами
   * @param {number} tagId1 - ID первого тега
   * @param {number} tagId2 - ID второго тега
   * @returns {Promise<boolean>} Успешность удаления
   */
  static async deleteRelation(tagId1, tagId2) {
    const [tag1, tag2] = tagId1 < tagId2 ? [tagId1, tagId2] : [tagId2, tagId1];

    const result = await this.database.run(
      'DELETE FROM tag_relations WHERE tag1_id = ? AND tag2_id = ?',
      [tag1, tag2]
    );

    return result.changes > 0;
  }

  /** Получает граф связей для визуализации
   * @param {Object} options - Опции
   * @returns {Promise<Object>} Данные для визуализации
   */
  static async getRelationGraph(options = {}) {
    const { limit = 50, minStrength = 0.3 } = options;

    // Получаем топ теги по использованию
    const topTags = await this.database.all(
      'SELECT * FROM tags ORDER BY usage_count DESC LIMIT ?',
      [limit]
    );

    const tagIds = topTags.map(t => t.id);

    // Получаем связи между этими тегами
    const relations = await this.database.all(
      `SELECT * FROM tag_relations 
     WHERE tag1_id IN (${tagIds.map(() => '?').join(',')}) 
     AND tag2_id IN (${tagIds.map(() => '?').join(',')})
     AND strength >= ?`,
      [...tagIds, ...tagIds, minStrength]
    );

    // Формируем граф для визуализации
    const nodes = topTags.map(tag => ({
      id: tag.id,
      label: tag.name,
      group: tag.category,
      value: Math.log(tag.usage_count + 1) // размер узла
    }));

    const edges = relations.map(rel => ({
      from: rel.tag1_id,
      to: rel.tag2_id,
      value: rel.strength,
      title: `${rel.relation_type} (${rel.strength.toFixed(2)})`
    }));

    return { nodes, edges };
  }
}

module.exports = TagRelation;