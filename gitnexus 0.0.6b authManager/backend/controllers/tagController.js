// *project*/backend/controllers/tagController.js

const Tag = require('../models/tagModel');
const logger = require('../utils/logger');
const { successResponse, errorResponse, paginatedResponse } = require('../utils/responseFormatter');
const { HTTP_STATUS, PAGINATION, MODEL_LIMITS } = require('../constants');

const tagController = {
  // Создание нового тега
  async createTag(req, res) {
    try {
      const { name, category, description } = req.body;

      // Проверяем, существует ли уже такой тег
      const existingTag = await Tag.findByName(name);
      if (existingTag) {
        return res.status(HTTP_STATUS.CONFLICT).json({
          success: false,
          message: 'Tag with this name already exists'
        });
      }

      const tag = await Tag.create({ name, category, description });

      logger.info(`Tag created: ${tag.name} by user ${req.user.id}`);

      res.status(HTTP_STATUS.CREATED).json({
        success: true,
        message: 'Tag created successfully',
        data: tag
      });
    } catch (error) {
      logger.error('Error creating tag:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: error.message || 'Error creating tag'
      });
    }
  },

  // Получение всех тегов с фильтрацией
  async getAllTags(req, res) {
    try {
      const filters = {
        category: req.query.category,
        search: req.query.search,
        sort: req.query.sort || 'usage_count:desc',
        page: parseInt(req.query.page) || 1,
        limit: parseInt(req.query.limit) || 20
      };

      const result = await Tag.findAll(filters);

      res.json({
        success: true,
        data: result.data,
        pagination: {
          page: filters.page,
          limit: filters.limit,
          total: result.total,
          pages: Math.ceil(result.total / filters.limit)
        }
      });
    } catch (error) {
      logger.error('Error fetching tags:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Error fetching tags',
        error: error.message
      });
    }
  },

  // Получение тега по ID
  async getTagById(req, res) {
    try {
      const tag = await Tag.findById(req.params.id);

      if (!tag) {
        return res.status(HTTP_STATUS.NOT_FOUND).json({
          success: false,
          message: 'Tag not found'
        });
      }

      res.json({
        success: true,
        data: tag
      });
    } catch (error) {
      logger.error('Error fetching tag:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Error fetching tag'
      });
    }
  },

  // Обновление тега
  async updateTag(req, res) {
    try {
      const { id } = req.params;
      const updateData = req.body;

      const existingTag = await Tag.findById(id);
      if (!existingTag) {
        return res.status(HTTP_STATUS.NOT_FOUND).json({
          success: false,
          message: 'Tag not found'
        });
      }

      // Если меняется имя, проверяем уникальность
      if (updateData.name && updateData.name !== existingTag.name) {
        const duplicateTag = await Tag.findByName(updateData.name);
        if (duplicateTag) {
          return res.status(HTTP_STATUS.CONFLICT).json({
            success: false,
            message: 'Tag with this name already exists'
          });
        }
      }

      const updatedTag = await Tag.update(id, updateData);

      logger.info(`Tag updated: ${id} by user ${req.user.id}`);

      res.json({
        success: true,
        message: 'Tag updated successfully',
        data: updatedTag
      });
    } catch (error) {
      logger.error('Error updating tag:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: error.message || 'Error updating tag'
      });
    }
  },

  // Удаление тега
  async deleteTag(req, res) {
    try {
      const { id } = req.params;

      const tag = await Tag.findById(id);
      if (!tag) {
        return res.status(HTTP_STATUS.NOT_FOUND).json({
          success: false,
          message: 'Tag not found'
        });
      }

      const deleted = await Tag.delete(id);

      if (!deleted) {
        return res.status(400).json({
          success: false,
          message: 'Could not delete tag'
        });
      }

      logger.info(`Tag deleted: ${id} by user ${req.user.id}`);

      res.json({
        success: true,
        message: 'Tag deleted successfully'
      });
    } catch (error) {
      logger.error('Error deleting tag:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: error.message || 'Error deleting tag'
      });
    }
  },

  // Получение категорий тегов
  async getCategories(req, res) {
    try {
      const categories = await Tag.getCategories();

      res.json({
        success: true,
        data: categories
      });
    } catch (error) {
      logger.error('Error fetching tag categories:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Error fetching categories'
      });
    }
  },

  // Получение популярных тегов
  async getPopularTags(req, res) {
    try {
      const limit = parseInt(req.query.limit) || 10;
      
      if (limit < 1 || limit > 100) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          success: false,
          message: 'Invalid limit parameter'
        });
      }
      
      const tags = await Tag.getPopularTags(limit);
      
      res.json({
        success: true,
        data: tags
      });
    } catch (error) {
      logger.error('Error fetching popular tags:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Error fetching popular tags'
      });
    }
  },

  // Поиск тегов с автодополнением
  async searchTags(req, res) {
    try {
      const { q } = req.query;
      const limit = parseInt(req.query.limit) || 10;
      
      if (!q || q.length < MODEL_LIMITS.TAG.NAME_MIN) {
        return res.json({
          success: true,
          data: []
        });
      }

      const tags = await Tag.searchTags(q, limit);
      
      res.json({
        success: true,
        data: tags
      });
    } catch (error) {
      logger.error('Error searching tags:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Error searching tags'
      });
    }
  },

  // Получение связей между тегами
  async getRelations(req, res) {
    try {
      const relations = await TagRelationModel.getRelations(req.query);

      res.json({
        success: true,
        data: relations
      });
    } catch (error) {
      logger.error('Error fetching tag relations:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Error fetching tag relations'
      });
    }
  },

  // Создание связи между тегами
  async createRelation(req, res) {
    try {
      const { tag1_id, tag2_id, relation_type = 'related', strength = 0.5 } = req.body;

      // Валидация
      if (!tag1_id || !tag2_id) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          success: false,
          message: 'Both tag IDs are required'
        });
      }

      if (tag1_id === tag2_id) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          success: false,
          message: 'Cannot create relation to the same tag'
        });
      }

      const relation = await TagRelationModel.create(tag1_id, tag2_id, strength, relation_type);

      res.status(HTTP_STATUS.CREATED).json({
        success: true,
        message: 'Tag relation created successfully',
        data: relation
      });
    } catch (error) {
      logger.error('Error creating tag relation:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: error.message || 'Error creating tag relation'
      });
    }
  },

  // Получение статистики использования тегов
  async getTagStats(req, res) {
    try {
      const stats = await Tag.getUsageStatistics();

      res.json({
        success: true,
        data: stats
      });
    } catch (error) {
      logger.error('Error fetching tag statistics:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Error fetching tag statistics'
      });
    }
  }
};

module.exports = tagController;