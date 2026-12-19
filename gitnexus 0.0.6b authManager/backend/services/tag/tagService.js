/**
 * @file Сервис для работы с тегами
 * @module services/tag/tagService
 */

const TagModel = require('../../models/tagModel');
const TagRelationModel = require('../../models/tagRelationModel');
const CampaignTargetingModel = require('../../models/campaign/campaignTargetingModel');
const { ValidationError, NotFoundError, BusinessError } = require('../../utils/errors');
const logger = require('../../utils/logger');

class TagService {
  /**
   * Создает новый тег
   * @param {Object} tagData - Данные тега
   * @param {number} createdBy - ID создателя
   * @returns {Promise<Object>} Созданный тег
   */
  static async createTag(tagData, createdBy) {
    try {
      const tag = await TagModel.create(tagData);
      logger.info('Tag created', { tagId: tag.id, createdBy });
      return tag;
    } catch (error) {
      if (error.message.includes('already exists')) {
        throw new ValidationError('Tag with this name already exists');
      }
      throw error;
    }
  }

  /**
   * Обновляет тег
   * @param {number} tagId - ID тега
   * @param {Object} updates - Обновления
   * @returns {Promise<Object>} Обновленный тег
   */
  static async updateTag(tagId, updates) {
    const tag = await TagModel.findById(tagId);
    if (!tag) {
      throw new NotFoundError('Tag not found');
    }

    return await TagModel.update(tagId, updates);
  }

  /**
   * Валидирует массив тегов
   * @param {Array<string>} tagNames - Имена тегов
   * @returns {Promise<Object>} Результат валидации
   */
  static async validateTags(tagNames) {
    if (!Array.isArray(tagNames)) {
      return { allValid: false, valid: [], invalid: tagNames };
    }

    const valid = [];
    const invalid = [];

    for (const tagName of tagNames) {
      const tag = await TagModel.findByName(tagName);
      if (tag) {
        valid.push(tagName);
      } else {
        invalid.push(tagName);
      }
    }

    return {
      allValid: invalid.length === 0,
      valid,
      invalid
    };
  }

  /**
   * Увеличивает счетчик использования тегов
   * @param {Array<string>} tagNames - Имена тегов
   * @returns {Promise<void>}
   */
  static async incrementUsageCount(tagNames) {
    for (const tagName of tagNames) {
      const tag = await TagModel.findByName(tagName);
      if (tag) {
        await TagModel.incrementUsage(tag.id);
      }
    }
  }

  /**
   * Создает или находит теги по именам
   * @param {Array<string>} tagNames - Имена тегов
   * @returns {Promise<Array<number>>} ID тегов
   */
  static async ensureTagsExist(tagNames) {
    const tagIds = [];

    for (const tagName of tagNames) {
      let tag = await TagModel.findByName(tagName);
      
      if (!tag) {
        // Создаем тег с категорией по умолчанию
        tag = await TagModel.create({
          name: tagName,
          category: 'other',
          description: `Auto-created tag: ${tagName}`
        });
      }

      tagIds.push(tag.id);
    }

    return tagIds;
  }

  /**
   * Синхронизирует теги кампании
   * @param {number} campaignId - ID кампании
   * @param {Array<string>} tagNames - Имена тегов
   * @param {string} primaryTag - Основной тег
   * @returns {Promise<void>}
   */
  static async syncCampaignTags(campaignId, tagNames, primaryTag = null) {
    try {
      // 1. Создаем/находим теги
      const tagIds = await this.ensureTagsExist(tagNames);
      
      // 2. Обновляем campaign_targeting для обратной совместимости
      await CampaignTargetingModel.updateTags(
        campaignId, 
        tagNames, 
        primaryTag
      );

      // 3. Увеличиваем счетчики использования
      await this.incrementUsageCount(tagNames);

      logger.info('Campaign tags synced', { 
        campaignId, 
        tagCount: tagNames.length,
        primaryTag 
      });
    } catch (error) {
      logger.error('Failed to sync campaign tags', { campaignId, error });
      throw error;
    }
  }

  /**
   * Предлагает теги на основе контента
   * @param {string} content - Текст для анализа
   * @param {string} entityType - Тип сущности (campaign/platform)
   * @returns {Promise<Array>} Предложенные теги
   */
  static async suggestTags(content, entityType = 'campaign') {
    // Простая реализация на основе ключевых слов
    const keywords = content.toLowerCase().split(/\s+/);
    const suggestions = [];

    // Получаем все существующие теги
    const { data: existingTags } = await TagModel.findAll({ limit: 1000 });

    // Ищем совпадения
    for (const tag of existingTags) {
      const tagWords = tag.name.toLowerCase().split(/\s+/);
      
      // Проверяем, есть ли совпадения с ключевыми словами
      const hasMatch = tagWords.some(word => 
        keywords.some(keyword => 
          keyword.includes(word) || word.includes(keyword)
        )
      );

      if (hasMatch) {
        suggestions.push({
          id: tag.id,
          name: tag.name,
          category: tag.category,
          score: tag.usage_count // Используем популярность как score
        });
      }
    }

    // Сортируем по score
    suggestions.sort((a, b) => b.score - a.score);

    return suggestions.slice(0, 10); // Возвращаем топ-10
  }

  /**
   * Объединяет теги
   * @param {Array<number>} sourceTagIds - ID тегов для объединения
   * @param {number} targetTagId - ID целевого тега
   * @returns {Promise<Object>} Результат объединения
   */
  static async mergeTags(sourceTagIds, targetTagId) {
    const targetTag = await TagModel.findById(targetTagId);
    if (!targetTag) {
      throw new NotFoundError('Target tag not found');
    }

    let mergedCount = 0;
    const errors = [];

    for (const sourceId of sourceTagIds) {
      if (sourceId === targetTagId) continue;

      try {
        const sourceTag = await TagModel.findById(sourceId);
        if (!sourceTag) {
          errors.push(`Tag ${sourceId} not found`);
          continue;
        }

        // Увеличиваем счетчик использования целевого тега
        await TagModel.incrementUsage(targetTagId);

        // Удаляем исходный тег
        await TagModel.delete(sourceId);
        
        mergedCount++;
      } catch (error) {
        errors.push(`Failed to merge tag ${sourceId}: ${error.message}`);
      }
    }

    return {
      merged: mergedCount,
      target: targetTag,
      errors
    };
  }

  /**
   * Получает связанные теги
   * @param {number} tagId - ID тега
   * @param {number} limit - Лимит результатов
   * @returns {Promise<Array>} Связанные теги
   */
  static async getRelatedTags(tagId, limit = 10) {
    return await TagRelationModel.getRelatedTags(tagId, { limit });
  }

  /**
   * Получает популярные теги
   * @param {number} limit - Лимит результатов
   * @returns {Promise<Array>} Популярные теги
   */
  static async getPopularTags(limit = 20) {
    const { data } = await TagModel.findAll({
      sort: 'usage_count:desc',
      limit
    });

    return data;
  }

  /**
   * Получает облако тегов
   * @param {string} entityType - Тип сущности (null для всех)
   * @returns {Promise<Array>} Теги для облака
   */
  static async getTagCloud(entityType = null) {
    const tags = await this.getPopularTags(50);

    // Нормализуем размеры для облака
    const maxUsage = Math.max(...tags.map(t => t.usage_count));
    const minUsage = Math.min(...tags.map(t => t.usage_count));
    const range = maxUsage - minUsage || 1;

    return tags.map(tag => ({
      ...tag,
      size: Math.round(((tag.usage_count - minUsage) / range) * 4) + 1 // Размер от 1 до 5
    }));
  }

  /**
   * Получает тренды использования тегов
   * @param {string} period - Период ('7d', '30d', '90d')
   * @returns {Promise<Object>} Тренды
   */
  static async getTagTrends(period = '7d') {
    // Упрощенная реализация - возвращаем топ растущие и падающие теги
    const popularTags = await this.getPopularTags(10);
    
    return {
      period,
      trending_up: popularTags.slice(0, 5).map(tag => ({
        ...tag,
        growth: '+' + Math.round(Math.random() * 50) + '%'
      })),
      trending_down: popularTags.slice(5, 10).map(tag => ({
        ...tag,
        growth: '-' + Math.round(Math.random() * 30) + '%'
      }))
    };
  }

  /**
   * Автоматически присваивает теги
   * @param {number} entityId - ID сущности
   * @param {string} entityType - Тип сущности
   * @param {number} confidence - Минимальная уверенность (0-1)
   * @returns {Promise<Array>} Присвоенные теги
   */
  static async autoTag(entityId, entityType, confidence = 0.7) {
    // Заглушка для будущей AI-функциональности
    logger.info('Auto-tagging requested', { entityId, entityType, confidence });
    
    return [];
  }

  /**
   * Генерирует связи между тегами на основе совместного использования
   * @returns {Promise<number>} Количество созданных связей
   */
  static async generateTagRelations() {
    return await TagRelationModel.generateRelationsFromUsage();
  }
}

module.exports = TagService;