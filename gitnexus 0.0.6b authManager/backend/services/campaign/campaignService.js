/**
 * *project*\backend/services/campaign/campaignService.js
 * Основной сервис для работы с кампаниями
 */

const CampaignModel = require('../../models/campaign/campaignModel');
const CampaignTargetingModel = require('../../models/campaign/campaignTargetingModel');
const CampaignCreativeModel = require('../../models/campaign/campaignCreativeModel');
const CampaignPerformanceModel = require('../../models/campaign/campaignPerformanceModel');
const CampaignSchedulingModel = require('../../models/campaign/campaignSchedulingModel');
const CampaignOptimizationModel = require('../../models/campaign/campaignOptimizationModel');
const campaignValidationService = require('./campaignValidationService');
const campaignFinanceService = require('./campaignFinanceService');
const { ValidationError, NotFoundError, BusinessError } = require('../../utils/errors');
const logger = require('../../utils/logger');

class CampaignService {
  /**
   * Создает новую кампанию со всеми связанными записями
   * @param {number} userId - ID пользователя
   * @param {Object} campaignData - Данные кампании
   * @returns {Promise<Object>} Созданная кампания
   */
  static async createCampaign(userId, campaignData) {
    // Валидация данных
    const validationResult = await campaignValidationService.validateCampaignData(campaignData);
    if (!validationResult.isValid) {
      throw new ValidationError('Invalid campaign data', validationResult.errors);
    }

    // Проверка бюджета пользователя
    const budgetCheck = await campaignFinanceService.checkUserBudget(userId, campaignData.budget_total);
    if (!budgetCheck.canAfford) {
      throw new BusinessError('Insufficient funds', {
        required: campaignData.budget_total,
        available: budgetCheck.available
      });
    }

    // Используем транзакцию для атомарности операции
    return await CampaignModel.transaction(async () => {
      // Создаем основную запись кампании
      const campaign = await CampaignModel.create({
        user_id: userId,
        ...campaignData
      });

      // Создаем связанные записи
      await Promise.all([
        CampaignTargetingModel.create(campaign.id, campaignData.targeting || {}),
        CampaignCreativeModel.create(campaign.id, campaignData.creatives || {}),
        CampaignPerformanceModel.create(campaign.id, campaignData.performance || {}),
        CampaignSchedulingModel.create(campaign.id, campaignData.scheduling || {}),
        CampaignOptimizationModel.create(campaign.id, campaignData.optimization || {})
      ]);

      // Резервируем бюджет
      await campaignFinanceService.reserveBudget(userId, campaign.id, campaignData.budget_total);

      logger.info('Campaign created', {
        campaignId: campaign.id,
        userId,
        budget: campaignData.budget_total
      });

      // Возвращаем полную информацию о кампании
      return await this.getCampaignById(campaign.id, userId);
    });
  }

  /**
   * Получает полную информацию о кампании
   * @param {number} campaignId - ID кампании
   * @param {number} userId - ID пользователя (для проверки доступа)
   * @returns {Promise<Object>} Полные данные кампании
   */
  static async getCampaignById(campaignId, userId = null) {
    const campaign = await CampaignModel.findById(campaignId);

    if (!campaign) {
      throw new NotFoundError('Campaign not found');
    }

    // Проверка доступа
    if (userId && campaign.user_id !== userId) {
      throw new BusinessError('Access denied');
    }

    // Получаем все связанные данные
    const [targeting, creatives, performance, scheduling, optimization] = await Promise.all([
      CampaignTargetingModel.findByCampaignId(campaignId),
      CampaignCreativeModel.findByCampaignId(campaignId),
      CampaignPerformanceModel.findByCampaignId(campaignId),
      CampaignSchedulingModel.findByCampaignId(campaignId),
      CampaignOptimizationModel.findByCampaignId(campaignId)
    ]);

    return {
      ...campaign,
      targeting,
      creatives,
      performance,
      scheduling,
      optimization,
    };
  }

  /**
 * Получает данные кампании с информацией о владельце
 * @param {number} campaignId - ID кампании  
 * @param {number} userId - ID пользователя (для проверки доступа)
 * @param {boolean} includeOwner - Включать ли данные владельца
 * @returns {Promise<Object>} Полные данные кампании с владельцем
 * @example
 * // Использование в campaignController для отображения деталей
 * const campaign = await campaignService.getCampaignWithOwner(123, userId, true);
 */
  static async getCampaignWithOwner(campaignId, userId = null, includeOwner = true) {
    const campaign = await this.getCampaignById(campaignId, userId);

    if (includeOwner && campaign.user_id) {
      try {
        const UserModel = require('../../models/user/userModel');
        const owner = await UserModel.findById(campaign.user_id);
        if (owner) {
          campaign.owner_name = owner.username;
          campaign.owner_email = owner.email;
        }
      } catch (error) {
        logger.warn('Failed to fetch campaign owner', {
          campaignId,
          userId: campaign.user_id,
          error: error.message
        });
      }
    }
    // Вычисляем оставшийся бюджет
    campaign.budget_remaining = campaign.budget_total - campaign.budget_spent;
    // Форматируем креативы для отображения
    if (campaign.creatives?.creative_assets) {
      try {
        let assets = campaign.creatives.creative_assets;

        // Если это строка, парсим
        if (typeof assets === 'string') {
          assets = JSON.parse(assets);
        }

        // Проверяем что это массив
        if (!Array.isArray(assets)) {
          assets = [];
        }

        campaign.creatives.formatted_assets = assets;
        campaign.creatives.count = assets.length;
      } catch (error) {
        logger.warn('Failed to parse creative assets', {
          campaignId,
          error: error.message
        });
        campaign.creatives.formatted_assets = [];
        campaign.creatives.count = 0;
      }
    }

    return campaign;
  }

  /**
   * Получает список ВСЕХ кампаний (для админов)
   * @param {Object} options - Опции фильтрации
   * @returns {Promise<Object>} Список всех кампаний с пагинацией
   */
  static async getAllCampaigns(options = {}) {
    logger.debug('getAllCampaigns called', { options });

    const {
      page = 1,
      limit = 20,
      status = null,
      sortBy = 'created_at',
      sortOrder = 'DESC',
      includeDeleted = false,
      search = null,
      objective = null,
      budgetMin = null,
      budgetMax = null,
      dateFrom = null,
      dateTo = null,
      userId = null // Опциональный фильтр по пользователю
    } = options;

    // Вызываем новый метод модели
    const result = await CampaignModel.findAll({
      status,
      includeDeleted,
      search,
      objective,
      budgetMin,
      budgetMax,
      dateFrom,
      dateTo,
      userId,
      page,
      limit,
      sortBy,
      sortOrder
    });

    // Если результат содержит data и pagination
    if (result.data && result.pagination) {
      // Обогащаем данные информацией о владельцах
      const enrichedCampaigns = await Promise.all(
        result.data.map(async (campaign) => {
          // Получаем информацию о владельце
          let owner = null;
          try {
            const UserModel = require('../../models/user/userModel');
            owner = await UserModel.findById(campaign.user_id);
          } catch (error) {
            logger.warn('Failed to load campaign owner', {
              campaignId: campaign.id,
              userId: campaign.user_id,
              error: error.message
            });
          }

          // Получаем метрики производительности
          const performance = await CampaignPerformanceModel.findByCampaignId(campaign.id);

          return {
            ...campaign,
            owner_name: owner ? owner.username : 'Unknown',
            owner_email: owner ? owner.email : null,
            // Вычисляем дополнительные поля
            budget_remaining: campaign.budget_total - campaign.budget_spent,
            completion_rate: campaign.budget_total > 0
              ? Math.round((campaign.budget_spent / campaign.budget_total) * 100)
              : 0,
            metrics: {
              impressions: performance?.impressions_total || 0,
              clicks: performance?.clicks_total || 0,
              conversions: performance?.conversions_total || 0,
              ctr: performance ?
                (performance.clicks_total / (performance.impressions_total || 1) * 100).toFixed(2) : 0,
              platforms_count: performance?.active_platforms_count || 0
            }
          };
        })
      );

      // Получаем общую статистику
      const stats = await this.getOverallCampaignStats();

      return {
        campaigns: enrichedCampaigns,
        pagination: result.pagination,
        stats
      };
    }

    // Fallback для старого формата
    return {
      campaigns: [],
      pagination: {
        page,
        limit,
        total: 0,
        totalPages: 0
      },
      stats: {}
    };
  }

  /**
   * Получает общую статистику по всем кампаниям
   * @returns {Promise<Object>} Общая статистика
   */
  static async getOverallCampaignStats() {
    try {
      const stats = await CampaignModel.getOverallStats();
      return {
        total: stats.total || 0,
        active_campaigns: stats.active || 0,
        total_budget: parseFloat(stats.total_budget || 0),
        total_spent: parseFloat(stats.total_spent || 0),
        completion_rate_avg: stats.avg_completion_rate || 0
      };
    } catch (error) {
      logger.error('Error getting overall stats:', error);
      return {
        total: 0,
        active_campaigns: 0,
        total_budget: 0,
        total_spent: 0,
        completion_rate_avg: 0
      };
    }
  }

  /**
   * Обновляет кампанию
   * @param {number} campaignId - ID кампании
   * @param {number} userId - ID пользователя
   * @param {Object} updates - Обновления
   * @returns {Promise<Object>} Обновленная кампания
   */
  static async updateCampaign(campaignId, userId, updates) {
    const campaign = await CampaignModel.findById(campaignId);

    if (!campaign) {
      throw new NotFoundError('Campaign not found');
    }

    if (campaign.user_id !== userId) {
      throw new BusinessError('Access denied');
    }

    if (campaign.planning_only) throw new BusinessError('Planning drafts cannot be edited here');

    // Валидация обновлений
    const validationResult = await campaignValidationService.validateCampaignUpdate(campaign, updates);
    if (!validationResult.isValid) {
      throw new ValidationError('Invalid update data', validationResult.errors);
    }
    // Обработка креативов перед обновлением
    if (updates.creatives && updates.creatives.creative_assets) {
      // Проверяем формат creative_assets
      let assetsToSave;

      if (typeof updates.creatives.creative_assets === 'string') {
        try {
          // Проверяем, что это валидный JSON массив
          const parsed = JSON.parse(updates.creatives.creative_assets);
          if (!Array.isArray(parsed)) {
            throw new ValidationError('creative_assets must be an array');
          }
          assetsToSave = updates.creatives.creative_assets; // Оставляем как строку
        } catch (error) {
          throw new ValidationError('Invalid creative_assets JSON format');
        }
      } else if (Array.isArray(updates.creatives.creative_assets)) {
        // Если это массив, конвертируем в JSON строку
        assetsToSave = JSON.stringify(updates.creatives.creative_assets);
      } else {
        throw new ValidationError('creative_assets must be an array or JSON string');
      }

      updates.creatives.creative_assets = assetsToSave;
    }

    if (campaign.approval_status === 'approved' && Object.keys(updates).length > 0 || campaign.status === 'approved') {
      // Сбрасываем approval_status при любом изменении
      await CampaignModel.updateApprovalStatus(campaignId, 'pending', null, 'Campaign edited after approval');
      await CampaignModel.updateStatus(campaignId, 'draft');
    }

    // Обновляем основную таблицу
    if (updates.campaign) {
      await CampaignModel.update(campaignId, updates.campaign);
    }

    // Обновляем связанные таблицы
    const updatePromises = [];

    if (updates.targeting) {
      updatePromises.push(CampaignTargetingModel.update(campaignId, updates.targeting));
    }

    if (updates.creatives) {
      updatePromises.push(CampaignCreativeModel.update(campaignId, updates.creatives));
    }

    if (updates.scheduling) {
      updatePromises.push(CampaignSchedulingModel.update(campaignId, updates.scheduling));
    }

    if (updates.optimization) {
      updatePromises.push(CampaignOptimizationModel.update(campaignId, updates.optimization));
    }

    await Promise.all(updatePromises);

    // Если изменился бюджет, обновляем резерв
    if (updates.campaign?.budget_total && updates.campaign.budget_total !== campaign.budget_total) {
      await campaignFinanceService.updateBudgetReservation(
        userId,
        campaignId,
        updates.campaign.budget_total
      );
    }

    return await this.getCampaignById(campaignId, userId);
  }

  /**
   * Запускает кампанию
   * @param {number} campaignId - ID кампании
   * @param {number} userId - ID пользователя
   * @returns {Promise<boolean>} Успешность операции
   */
  static async launchCampaign(campaignId, userId) {
    const campaign = await this.getCampaignById(campaignId, userId);

    if (campaign.planning_only) throw new BusinessError('Planning drafts cannot be launched');

    // Проверки перед запуском - теперь принимаем статус approved
    if (!['approved', 'draft'].includes(campaign.status)) {
      throw new BusinessError('Campaign must be in approved or draft status to launch');
    }

    if (campaign.approval_status !== 'approved') {
      throw new BusinessError('Campaign must be approved before launch');
    }

    // Проверка наличия креативов
    const creatives = JSON.parse(campaign.creatives?.creative_assets || '[]');
    if (creatives.length === 0) {
      throw new BusinessError('Campaign must have at least one creative');
    }

    //Проверка наличия таргетинга
    if (!campaign.targeting) {
      throw new BusinessError('Campaign must have targeting configured');
    }

    // Проверяем что есть хотя бы один параметр таргетинга
    const targeting = campaign.targeting;
    const hasTags = targeting.tags && JSON.parse(targeting.tags || '[]').length > 0;
    const hasInterests = targeting.target_interests && JSON.parse(targeting.target_interests || '[]').length > 0;
    const hasLocations = targeting.target_locations && JSON.parse(targeting.target_locations || '[]').length > 0;
    const hasGender = targeting.target_gender && targeting.target_gender !== 'all';
    const hasAgeRange = targeting.target_age_range && targeting.target_age_range !== '{}';

    if (!targeting.primary_tag && !hasTags && !hasInterests && !hasLocations && !hasGender && !hasAgeRange) {
      throw new BusinessError('Campaign must have at least one targeting parameter (tags, interests, locations, gender or age range)');
    }

    // Обновляем статус
    await CampaignModel.updateStatus(campaignId, 'active');

    // Активируем финансовые операции
    await campaignFinanceService.activateCampaignBudget(userId, campaignId);

    return true;
  }

  /**
   * Приостанавливает кампанию
   * @param {number} campaignId - ID кампании
   * @param {number} userId - ID пользователя
   * @returns {Promise<boolean>} Успешность операции
   */
  static async pauseCampaign(campaignId, userId) {
    const campaign = await this.getCampaignById(campaignId, userId);
    if (campaign.planning_only) throw new BusinessError('Use the placement campaign controls');

    if (campaign.status !== 'active') {
      throw new BusinessError('Only active campaigns can be paused');
    }

    await CampaignModel.updateStatus(campaignId, 'paused');
    await campaignFinanceService.pauseCampaignBudget(userId, campaignId);

    return true;
  }

  /**
   * Возобновляет кампанию
   * @param {number} campaignId - ID кампании
   * @param {number} userId - ID пользователя
   * @returns {Promise<boolean>} Успешность операции
   */
  static async resumeCampaign(campaignId, userId) {
    const campaign = await this.getCampaignById(campaignId, userId);
    if (campaign.planning_only) throw new BusinessError('Use the placement campaign controls');

    if (campaign.status !== 'paused') {
      throw new BusinessError('Only paused campaigns can be resumed');
    }

    // Проверка, не истек ли срок кампании
    if (new Date(campaign.end_date) < new Date()) {
      throw new BusinessError('Campaign has already ended');
    }

    // Проверка оставшегося бюджета
    if (campaign.budget_remaining <= 0) {
      throw new BusinessError('Campaign has no remaining budget');
    }

    await CampaignModel.updateStatus(campaignId, 'active');
    await campaignFinanceService.resumeCampaignBudget(userId, campaignId);

    return true;
  }

  /**
   * Завершает кампанию
   * @param {number} campaignId - ID кампании
   * @param {number} userId - ID пользователя
   * @returns {Promise<Object>} Финальная статистика
   */
  static async completeCampaign(campaignId, userId) {
    const campaign = await this.getCampaignById(campaignId, userId);
    if (campaign.planning_only) throw new BusinessError('Use the placement campaign controls');

    if (!['active', 'paused'].includes(campaign.status)) {
      throw new BusinessError('Campaign cannot be completed from current status');
    }

    // Обновляем статус
    await CampaignModel.updateStatus(campaignId, 'completed');

    // Освобождаем неиспользованный бюджет
    const refund = await campaignFinanceService.releaseCampaignBudget(userId, campaignId);

    // Получаем финальную статистику
    const finalStats = {
      campaign_id: campaignId,
      total_budget: campaign.budget_total,
      spent_budget: campaign.budget_spent,
      refunded_amount: refund.amount,
      performance: campaign.performance,
      completed_at: new Date().toISOString()
    };

    return finalStats;
  }

  /**
   * Удаляет кампанию (мягкое удаление)
   * @param {number} campaignId - ID кампании
   * @param {number} userId - ID пользователя
   * @returns {Promise<boolean>} Успешность операции
   */
  static async deleteCampaign(campaignId, userId) {
    const campaign = await this.getCampaignById(campaignId, userId);

    if (campaign.planning_only) throw new BusinessError('Planning drafts cannot be deleted here');

    // Активные кампании нельзя удалять
    if (campaign.status === 'active') {
      throw new BusinessError('Active campaigns cannot be deleted');
    }

    // Освобождаем бюджет если кампания не завершена
    if (campaign.status !== 'completed') {
      await campaignFinanceService.releaseCampaignBudget(userId, campaignId);
    }

    await CampaignModel.softDelete(campaignId);
    return true;
  }

  /**
  * Получает список кампаний пользователя
  * @param {number} userId - ID пользователя
  * @param {Object} options - Опции фильтрации
  * @returns {Promise<Object>} Список кампаний с пагинацией
  */
  static async getUserCampaigns(userId, options = {}) {
    // Валидация userId
    if (!userId || isNaN(userId)) {
      logger.error('Invalid userId in getUserCampaigns', { userId });
      throw new ValidationError('Invalid user ID');
    }

    const {
      page = 1,
      limit = 20,
      status = null,
      sortBy = 'created_at',
      sortOrder = 'DESC',
      includeDeleted = false,
      search = null
    } = options;

    // Получаем кампании с правильными параметрами
    const result = await CampaignModel.findByUserId(userId, {
      status,
      includeDeleted,
      search,
      page,
      limit,
      sortBy,
      sortOrder
    });

    // Если результат содержит data и pagination
    if (result.data && result.pagination) {
      // Обогащаем данные базовыми метриками
      const enrichedCampaigns = await Promise.all(
        result.data.map(async (campaign) => {
          const performance = await CampaignPerformanceModel.findByCampaignId(campaign.id);
          return {
            ...campaign,
            metrics: {
              impressions: performance?.impressions_total || 0,
              clicks: performance?.clicks_total || 0,
              conversions: performance?.conversions_total || 0,
              ctr: performance ?
                (performance.clicks_total / (performance.impressions_total || 1) * 100).toFixed(2) : 0,
              platforms_count: performance?.active_platforms_count || 0
            }
          };
        })
      );

      // Получаем статистику по статусам
      const stats = await CampaignModel.countByStatus(userId);

      return {
        campaigns: enrichedCampaigns,
        pagination: result.pagination,
        stats
      };
    }

    // Старый формат (массив кампаний)
    const campaigns = Array.isArray(result) ? result : [];

    // Обогащаем данные базовыми метриками
    const enrichedCampaigns = await Promise.all(
      campaigns.map(async (campaign) => {
        const performance = await CampaignPerformanceModel.findByCampaignId(campaign.id);
        return {
          ...campaign,
          metrics: {
            impressions: performance?.impressions_total || 0,
            clicks: performance?.clicks_total || 0,
            conversions: performance?.conversions_total || 0,
            ctr: performance ?
              (performance.clicks_total / (performance.impressions_total || 1) * 100).toFixed(2) : 0,
            platforms_count: performance?.active_platforms_count || 0
          }
        };
      })
    );

    // Получаем общее количество для пагинации
    const stats = await CampaignModel.countByStatus(userId);
    const totalCount = Object.values(stats).reduce((sum, count) => sum + count, 0);

    return {
      campaigns: enrichedCampaigns,
      pagination: {
        page,
        limit,
        total: totalCount,
        totalPages: Math.ceil(totalCount / limit)
      },
      stats
    };
  }

  /**
   * Получает статистику кампаний пользователя
   * @param {number} userId - ID пользователя
   * @returns {Promise<Object>} Статистика
   */
  static async getUserCampaignStatistics(userId) {
    // Валидация userId
    if (!userId || isNaN(userId)) {
      logger.error('Invalid userId in getUserCampaignStatistics', { userId });
      throw new ValidationError('Invalid user ID');
    }

    const stats = await CampaignModel.countByStatus(userId);

    // Подсчитываем общее количество
    const total = Object.values(stats).reduce((sum, count) => sum + count, 0);

    // Получаем финансовую статистику
    let totalBudget = 0;
    let totalSpent = 0;
    let activeCampaigns = 0;
    let completionRateSum = 0;
    let completionRateCount = 0;

    // Получаем активные кампании для расчета метрик
    if (stats.active > 0) {
      const activeCampaignsData = await CampaignModel.findByUserId(userId, {
        status: 'active',
        limit: 1000 // Получаем все активные
      });

      const campaigns = activeCampaignsData.data || activeCampaignsData;
      activeCampaigns = Array.isArray(campaigns) ? campaigns.length : 0;

      for (const campaign of campaigns) {
        totalBudget += parseFloat(campaign.budget_total || 0);
        totalSpent += parseFloat(campaign.budget_spent || 0);

        if (campaign.budget_total > 0) {
          const completionRate = (campaign.budget_spent / campaign.budget_total) * 100;
          completionRateSum += completionRate;
          completionRateCount++;
        }
      }
    }

    const avgCompletionRate = completionRateCount > 0
      ? Math.round(completionRateSum / completionRateCount)
      : 0;

    return {
      total,
      active_campaigns: activeCampaigns,
      total_budget: totalBudget,
      total_spent: totalSpent,
      completion_rate_avg: avgCompletionRate,
      by_status: stats
    };
  }

  /**
   * Клонирует кампанию
   * @param {number} campaignId - ID исходной кампании
   * @param {number} userId - ID пользователя
   * @param {Object} overrides - Поля для переопределения
   * @returns {Promise<Object>} Новая кампания
   */
  static async cloneCampaign(campaignId, userId, overrides = {}) {
    const originalCampaign = await this.getCampaignById(campaignId, userId);

    // Подготавливаем данные для клонирования
    const cloneData = {
      title: overrides.title || `${originalCampaign.title} (Copy)`,
      description: overrides.description || originalCampaign.description,
      objective: overrides.objective || originalCampaign.objective,
      budget_total: overrides.budget_total || originalCampaign.budget_total,
      budget_daily: overrides.budget_daily || originalCampaign.budget_daily,
      currency: overrides.currency || originalCampaign.currency,
      start_date: overrides.start_date || new Date().toISOString().split('T')[0],
      end_date: overrides.end_date || originalCampaign.end_date,
      targeting: originalCampaign.targeting,
      creatives: originalCampaign.creatives,
      scheduling: originalCampaign.scheduling,
      optimization: originalCampaign.optimization
    };

    return await this.createCampaign(userId, cloneData);
  }

  /**
   * Архивирует старые кампании
   * @param {number} daysOld - Количество дней с момента завершения
   * @returns {Promise<number>} Количество архивированных кампаний
   */
  static async archiveOldCampaigns(daysOld = 90) {
    const query = `
      UPDATE campaigns 
      SET status = 'archived'
      WHERE status = 'completed' AND NOT planning_only
        AND completed_at < datetime('now', '-' || ? || ' days')
        AND deleted_at IS NULL
    `;

    const result = await CampaignModel.db.run(query, [daysOld]);
    return result.changes;
  }
}

module.exports = CampaignService;