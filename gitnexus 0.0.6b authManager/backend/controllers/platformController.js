/**
 * @file Контроллер для работы с площадками
 * @module controllers/platformController
 */

const platformService = require('../services/platform/platformService');
const platformModerationService = require('../services/platform/platformModerationService');
const platformVerificationService = require('../services/platform/platformVerificationService');
const PlatformPerformanceModel = require('../models/platform/platformPerformanceModel');
const PlatformPricingModel = require('../models/platform/platformPricingModel');
const PlatformAvailabilityModel = require('../models/platform/platformAvailabilityModel');
const platformValidation = require('../validation/platformValidation');
const { ValidationError, NotFoundError, BusinessError } = require('../utils/errors');
const { HTTP_STATUS, PAGINATION } = require('../constants');

class PlatformController {
  /**
   * Создает новую площадку
   * POST /api/platforms
   */
  static async createPlatform(req, res) {
    try {
      const userId = req.user.id;
      const platformData = req.body;
      console.log(`platformController.js creaPlatform got req.body:`, platformData);
      const platform = await platformService.createPlatform(userId, platformData);

      res.status(HTTP_STATUS.CREATED).json({
        success: true,
        message: 'Platform created successfully',
        data: platform
      });
    } catch (error) {
      if (error instanceof ValidationError) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          success: false,
          message: 'Validation failed',
          errors: error.errors
        });
      }

      if (error instanceof BusinessError) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          success: false,
          message: error.message,
          details: error.details
        });
      }

      console.error('Create platform error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to create platform'
      });
    }
  }


  /**
 * Получает список всех площадок (для админов)
 * GET /api/platforms/all
 */
  static async getAllPlatforms(req, res) {
    try {
      console.log(`platformController getAllPlatforms req.query:`, req.query);
      console.log(`platformController getAllPlatforms req.user:`, req.user);
      const { error, value } = platformValidation.getAllPlatforms.validate(req.query);
      if (error) {
        return res.status(400).json({
          success: false,
          message: 'Invalid query parameters',
          errors: error.details
        });
      }
      // Проверяем права доступа
      if (!req.user.is_admin && !req.user.is_moderator) {
        return res.status(403).json({
          success: false,
          message: 'Access denied. Admin or moderator rights required.'
        });
      }
      // Используем валидированные параметры
      const filters = {
        search: value.search,
        type: value.type,
        status: value.status,
        pricing_model: value.pricing_model,
        verification_status: value.verification_status,
        audience_min: value.audience_min,
        audience_max: value.audience_max,
        include_deleted: value.include_deleted
      };

      const options = {
        page: value.page,
        limit: value.limit
      };

      const result = await platformService.getAllPlatformsForAdmin(filters, options);

      res.json({
        success: true,
        data: result.platforms,
        pagination: result.pagination,
        stats: result.stats
      });

    } catch (error) {
      console.error('Get all platforms error:', error);
      res.status(500).json({
        success: false,
        message: 'Failed to fetch platforms'
      });
    }
  }

  /**
   * Получает список площадок пользователя
   * GET /api/platforms
   */
  static async getUserPlatforms(req, res) {
    try {
      const userId = req.user.id;
      const {
        page = PAGINATION.DEFAULT_PAGE,
        limit = PAGINATION.DEFAULT_LIMIT,
        status,
        type,
        search
      } = req.query;

      const result = await platformService.getUserPlatforms(userId, {
        page: parseInt(page),
        limit: parseInt(limit),
        status,
        type,
        search
      });

      res.json({
        success: true,
        data: result.platforms,
        pagination: result.pagination,
        stats: result.stats
      });
    } catch (error) {
      console.error('Get platforms error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to fetch platforms'
      });
    }
  }

  /**
   * Получает детальную информацию о площадке
   * GET /api/platforms/:id
   */
  static async getPlatform(req, res) {
    try {
      const platformId = parseInt(req.params.id);
      const userId = req.user?.id;

      const platform = await platformService.getPlatformById(platformId, userId);

      res.json({
        success: true,
        data: platform
      });
    } catch (error) {
      if (error instanceof NotFoundError) {
        return res.status(HTTP_STATUS.NOT_FOUND).json({
          success: false,
          message: 'Platform not found'
        });
      }

      if (error instanceof BusinessError) {
        return res.status(HTTP_STATUS.FORBIDDEN).json({
          success: false,
          message: error.message
        });
      }

      console.error('Get platform error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to fetch platform'
      });
    }
  }

  /**
   * Обновляет площадку
   * PUT /api/platforms/:id
   */
  static async updatePlatform(req, res) {
    try {
      const platformId = parseInt(req.params.id);
      const userId = req.user.id;
      const updates = req.body;

      const platform = await platformService.updatePlatform(platformId, userId, updates);

      res.json({
        success: true,
        message: 'Platform updated successfully',
        data: platform
      });
    } catch (error) {
      if (error instanceof ValidationError) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          success: false,
          message: 'Validation failed',
          errors: error.errors
        });
      }

      if (error instanceof NotFoundError) {
        return res.status(HTTP_STATUS.NOT_FOUND).json({
          success: false,
          message: 'Platform not found'
        });
      }

      if (error instanceof BusinessError) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          success: false,
          message: error.message
        });
      }

      console.error('Update platform error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to update platform'
      });
    }
  }

  /**
   * Удаляет площадку
   * DELETE /api/platforms/:id
   */
  static async deletePlatform(req, res) {
    try {
      const platformId = parseInt(req.params.id);
      const userId = req.user.id;

      await platformService.deletePlatform(platformId, userId);

      res.json({
        success: true,
        message: 'Platform deleted successfully'
      });
    } catch (error) {
      if (error instanceof NotFoundError) {
        return res.status(HTTP_STATUS.NOT_FOUND).json({
          success: false,
          message: 'Platform not found'
        });
      }

      if (error instanceof BusinessError) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          success: false,
          message: error.message
        });
      }

      console.error('Delete platform error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to delete platform'
      });
    }
  }

  /**
   * Управление статусом площадки
   * POST /api/platforms/:id/status
   */
  static async updatePlatformStatus(req, res) {
    try {
      const platformId = parseInt(req.params.id);
      const userId = req.user.id;
      const { action } = req.body;

      let result;
      let message;

      switch (action) {
        case 'publish':
          result = await platformService.publishPlatform(platformId, userId);
          message = 'Platform published successfully';
          break;
        case 'pause':
          result = await platformService.pausePlatform(platformId, userId);
          message = 'Platform paused successfully';
          break;
        case 'resume':
          result = await platformService.resumePlatform(platformId, userId);
          message = 'Platform resumed successfully';
          break;
        default:
          return res.status(HTTP_STATUS.BAD_REQUEST).json({
            success: false,
            message: 'Invalid action'
          });
      }

      res.json({
        success: true,
        message,
        data: result
      });
    } catch (error) {
      if (error instanceof BusinessError) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          success: false,
          message: error.message
        });
      }

      console.error('Update platform status error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to update platform status'
      });
    }
  }

  /**
   * Отправляет площадку на модерацию
   * POST /api/platforms/:id/submit-moderation
   */
  static async submitForModeration(req, res) {
    try {
      const platformId = parseInt(req.params.id);
      const userId = req.user.id;

      // Проверяем владельца
      const platform = await platformService.getPlatformById(platformId, userId);

      const result = await platformModerationService.submitForModeration(platformId);

      res.json({
        success: true,
        message: result.status === 'rejected' ?
          'Platform rejected by automatic checks' :
          'Platform submitted for moderation',
        data: result
      });
    } catch (error) {
      if (error instanceof BusinessError) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          success: false,
          message: error.message
        });
      }

      console.error('Submit for moderation error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to submit platform for moderation'
      });
    }
  }

  /**
   * Инициирует верификацию площадки
   * POST /api/platforms/:id/verify
   */
  static async initiateVerification(req, res) {
    try {
      const platformId = parseInt(req.params.id);
      const userId = req.user.id;
      const { method } = req.body;

      // Проверяем владельца
      await platformService.getPlatformById(platformId, userId);

      const instructions = await platformVerificationService.initiateVerification(
        platformId,
        method
      );

      res.json({
        success: true,
        message: 'Verification initiated',
        data: instructions
      });
    } catch (error) {
      if (error instanceof BusinessError) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          success: false,
          message: error.message
        });
      }

      console.error('Initiate verification error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to initiate verification'
      });
    }
  }

  /**
   * Проверяет верификацию
   * POST /api/platforms/:id/verify/check
   */
  static async checkVerification(req, res) {
    try {
      const platformId = parseInt(req.params.id);
      const userId = req.user.id;
      const { method, ...verificationData } = req.body;

      // Проверяем владельца
      await platformService.getPlatformById(platformId, userId);

      const result = await platformVerificationService.verifyPlatform(
        platformId,
        method,
        verificationData
      );

      res.json({
        success: true,
        message: result.message,
        data: result
      });
    } catch (error) {
      if (error instanceof BusinessError) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          success: false,
          message: error.message
        });
      }

      console.error('Check verification error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to verify platform'
      });
    }
  }

  /**
   * Поиск площадок
   * GET /api/platforms/search
   */
  static async searchPlatforms(req, res) {
    try {
      const filters = {
        query: req.query.q,
        type: req.query.type,
        status: req.query.status || 'active',
        category: req.query.category,
        minAudience: req.query.minAudience ? parseInt(req.query.minAudience) : undefined,
        maxAudience: req.query.maxAudience ? parseInt(req.query.maxAudience) : undefined,
        priceRange: req.query.priceRange,
        verificationStatus: req.query.verificationStatus,
        language: req.query.language
      };

      const options = {
        page: parseInt(req.query.page) || PAGINATION.DEFAULT_PAGE,
        limit: parseInt(req.query.limit) || PAGINATION.DEFAULT_LIMIT,
        orderBy: req.query.orderBy || 'quality_score',
        orderDir: req.query.orderDir || 'DESC'
      };

      const result = await platformService.searchPlatforms(filters, options);

      res.json({
        success: true,
        data: result.platforms,
        pagination: result.pagination
      });
    } catch (error) {
      console.error('Search platforms error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to search platforms'
      });
    }
  }

  /**
   * Получает статистику площадки
   * GET /api/platforms/:id/stats
   */
  static async getPlatformStats(req, res) {
    try {
      const platformId = parseInt(req.params.id);
      const userId = req.user?.id;
      const { period = '30d' } = req.query;

      // Проверяем доступ
      const platform = await platformService.getPlatformById(platformId, userId);

      // Получаем статистику производительности
      const performance = await PlatformPerformanceModel.findByPlatformId(platformId);

      // Получаем историю метрик
      const metricsHistory = await PlatformPerformanceModel.getMetricsHistory(
        platformId,
        period
      );

      res.json({
        success: true,
        data: {
          current: performance,
          history: metricsHistory,
          platform: {
            id: platform.id,
            name: platform.name,
            status: platform.status
          }
        }
      });
    } catch (error) {
      if (error instanceof NotFoundError) {
        return res.status(HTTP_STATUS.NOT_FOUND).json({
          success: false,
          message: 'Platform not found'
        });
      }

      console.error('Get platform stats error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to fetch platform statistics'
      });
    }
  }

  /**
   * Клонирует площадку
   * POST /api/platforms/:id/clone
   */
  static async clonePlatform(req, res) {
    try {
      const platformId = parseInt(req.params.id);
      const userId = req.user.id;
      const { name, url } = req.body;

      const clonedPlatform = await platformService.clonePlatform(
        platformId,
        userId,
        { name, url }
      );

      res.status(HTTP_STATUS.CREATED).json({
        success: true,
        message: 'Platform cloned successfully',
        data: clonedPlatform
      });
    } catch (error) {
      if (error instanceof BusinessError) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          success: false,
          message: error.message
        });
      }

      console.error('Clone platform error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to clone platform'
      });
    }
  }

  /**
   * Получает доступные слоты площадки
   * GET /api/platforms/:id/availability
   */
  static async getPlatformAvailability(req, res) {
    try {
      const platformId = parseInt(req.params.id);
      const { startDate, endDate } = req.query;

      const availability = await PlatformAvailabilityModel.findByPlatformId(platformId);

      // Получаем занятые слоты
      const bookings = await PlatformAvailabilityModel.getBookedSlots(
        platformId,
        startDate,
        endDate
      );

      res.json({
        success: true,
        data: {
          settings: availability,
          bookedSlots: bookings
        }
      });
    } catch (error) {
      console.error('Get platform availability error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to fetch platform availability'
      });
    }
  }

  /**
   * Обновляет цены площадки
   * PUT /api/platforms/:id/pricing
   */
  static async updatePlatformPricing(req, res) {
    try {
      const platformId = parseInt(req.params.id);
      const userId = req.user.id;
      const pricingData = req.body;

      // Проверяем владельца
      await platformService.getPlatformById(platformId, userId);

      // Обновляем цены
      await PlatformPricingModel.update(platformId, pricingData);

      res.json({
        success: true,
        message: 'Pricing updated successfully',
        data: await PlatformPricingModel.findByPlatformId(platformId)
      });
    } catch (error) {
      if (error instanceof BusinessError) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          success: false,
          message: error.message
        });
      }

      console.error('Update platform pricing error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to update platform pricing'
      });
    }
  }

  /**
   * Экспортирует данные площадки
   * GET /api/platforms/:id/export
   */
  static async exportPlatform(req, res) {
    try {
      const platformId = parseInt(req.params.id);
      const userId = req.user.id;
      const { format = 'json' } = req.query;

      const platform = await platformService.getPlatformById(platformId, userId);

      if (format === 'json') {
        res.json({
          success: true,
          data: platform
        });
      } else if (format === 'csv') {
        // Здесь была бы логика экспорта в CSV
        res.status(HTTP_STATUS.NOT_IMPLEMENTED).json({
          success: false,
          message: 'CSV export not implemented yet'
        });
      } else {
        res.status(HTTP_STATUS.BAD_REQUEST).json({
          success: false,
          message: 'Invalid export format'
        });
      }
    } catch (error) {
      console.error('Export platform error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to export platform'
      });
    }
  }

  /**
   * Получает статистику всех площадок пользователя
   * GET /api/platforms/statistics
   */
  static async getUserPlatformStatistics(req, res) {
    try {
      const userId = req.user.id;

      const statistics = await platformService.getUserPlatformStatistics(userId);

      res.json({
        success: true,
        data: statistics
      });
    } catch (error) {
      console.error('Get user platform statistics error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to fetch platform statistics'
      });
    }
  }

  /**
   * Жалоба на площадку
   * POST /api/platforms/:id/report
   */
  static async reportPlatform(req, res) {
    try {
      const platformId = parseInt(req.params.id);
      const reporterId = req.user.id;
      const { reason, details } = req.body;

      if (!reason) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          success: false,
          message: 'Report reason is required'
        });
      }

      const result = await platformModerationService.reportPlatform(
        platformId,
        reporterId,
        reason,
        details
      );

      res.json({
        success: true,
        message: 'Platform reported successfully',
        data: result
      });
    } catch (error) {
      if (error instanceof NotFoundError) {
        return res.status(HTTP_STATUS.NOT_FOUND).json({
          success: false,
          message: 'Platform not found'
        });
      }

      console.error('Report platform error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to report platform'
      });
    }
  }

  /**
   * Проверяет соответствие площадки политикам
   * GET /api/platforms/:id/compliance
   */
  static async checkCompliance(req, res) {
    try {
      const platformId = parseInt(req.params.id);
      const userId = req.user.id;

      // Проверяем владельца
      await platformService.getPlatformById(platformId, userId);

      const compliance = await platformModerationService.checkCompliance(platformId);

      res.json({
        success: true,
        data: compliance
      });
    } catch (error) {
      console.error('Check compliance error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to check compliance'
      });
    }
  }

  // ============== МЕТОДЫ ДЛЯ МОДЕРАТОРОВ ==============

  /**
   * Получает площадки для модерации
   * GET /api/moderation/platforms
   */
  static async getPlatformsForModeration(req, res) {
    try {
      // Проверка прав модератора
      if (!req.user.roles?.includes('moderator')) {
        return res.status(HTTP_STATUS.FORBIDDEN).json({
          success: false,
          message: 'Access denied'
        });
      }

      const options = {
        page: parseInt(req.query.page) || PAGINATION.DEFAULT_PAGE,
        limit: parseInt(req.query.limit) || PAGINATION.DEFAULT_LIMIT,
        priority: req.query.priority
      };

      const platforms = await platformModerationService.getPlatformsForModeration(options);

      res.json({
        success: true,
        data: platforms
      });
    } catch (error) {
      console.error('Get platforms for moderation error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to fetch platforms for moderation'
      });
    }
  }

  /**
   * Модерирует площадку
   * POST /api/moderation/platforms/:id
   */
  static async moderatePlatform(req, res) {
    try {
      // Проверка прав модератора
      if (!req.user.roles?.includes('moderator')) {
        return res.status(HTTP_STATUS.FORBIDDEN).json({
          success: false,
          message: 'Access denied'
        });
      }

      const platformId = parseInt(req.params.id);
      const moderatorId = req.user.id;
      const { decision, notes } = req.body;

      if (!['approved', 'rejected', 'requires_changes'].includes(decision)) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          success: false,
          message: 'Invalid moderation decision'
        });
      }

      const result = await platformModerationService.moderatePlatform(
        platformId,
        moderatorId,
        decision,
        notes
      );

      res.json({
        success: true,
        message: `Platform ${decision}`,
        data: result
      });
    } catch (error) {
      if (error instanceof NotFoundError) {
        return res.status(HTTP_STATUS.NOT_FOUND).json({
          success: false,
          message: 'Platform not found'
        });
      }

      if (error instanceof BusinessError) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          success: false,
          message: error.message
        });
      }

      console.error('Moderate platform error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to moderate platform'
      });
    }
  }

  /**
   * Получает отчет по модерации
   * GET /api/moderation/platforms/report
   */
  static async getModerationReport(req, res) {
    try {
      // Проверка прав модератора
      if (!req.user.roles?.includes('moderator')) {
        return res.status(HTTP_STATUS.FORBIDDEN).json({
          success: false,
          message: 'Access denied'
        });
      }

      const { startDate, endDate } = req.query;

      const report = await platformModerationService.generateModerationReport({
        startDate,
        endDate
      });

      res.json({
        success: true,
        data: report
      });
    } catch (error) {
      console.error('Get moderation report error:', error);
      res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
        success: false,
        message: 'Failed to generate moderation report'
      });
    }
  }
}

module.exports = PlatformController;