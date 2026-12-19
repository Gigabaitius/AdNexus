/**
 * *project*\backend/services/campaign/campaignModerationService.js
 * Сервис модерации кампаний
 */

const { database } = require('../../config/database');
const CampaignModel = require('../../models/campaign/campaignModel');
const CampaignTargetingModel = require('../../models/campaign/campaignTargetingModel');
const CampaignCreativeModel = require('../../models/campaign/campaignCreativeModel');
const NotificationService = require('../notification/notificationService');
const { BusinessError, NotFoundError } = require('../../utils/errors');
const logger = require('../../utils/logger');

class CampaignModerationService {
  // Запрещенные слова для автоматической проверки
  static PROHIBITED_WORDS = [
    'scam', 'guaranteed profit', 'get rich quick', 'pyramid scheme',
    'xxx', 'adult', 'casino', 'gambling'
  ];

  // Категории, требующие дополнительной проверки
  static SENSITIVE_CATEGORIES = [
    'finance', 'health', 'politics', 'religion', 'alcohol', 'tobacco'
  ];

  /**
   * Отправляет кампанию на модерацию
   * @param {number} campaignId - ID кампании
   * @param {number} userId - ID владельца
   * @returns {Promise<Object>} Результат отправки
   */
  static async submitForModeration(campaignId, userId) {
    return database.withTransaction(async () => {
      const row = await database.get(`SELECT title, status, planning_only FROM campaigns
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL FOR UPDATE`, [campaignId, userId]);
      if (!row) throw new NotFoundError('Campaign not found');
      if (row.planning_only) throw new BusinessError('Planning drafts cannot enter moderation');
      if (row.status !== 'draft') throw new BusinessError('Only draft campaigns can be submitted for moderation');
      const checks = await this.performAutomaticChecks(campaignId);
      const rejected = checks.status === 'rejected';
      const notes = (rejected ? checks.reasons : checks.warnings).join('; ') || null;
      await database.run(`UPDATE campaigns SET status = $2, approval_status = $3,
        approval_notes = $4, approved_at = NULL, approved_by = NULL WHERE id = $1`,
      [campaignId, rejected ? 'draft' : 'pending_approval', rejected ? 'rejected' : 'pending', notes]);
      if (rejected) {
        await NotificationService.moderation(userId, row.title, 'rejected', notes, 'campaign');
        return { status: 'rejected', automatic: true, reasons: checks.reasons };
      }
      return { status: 'pending', automatic: false, warnings: checks.warnings };
    });
  }

  /**
 * Безопасно парсит JSON строку
 * @param {string|any} data - Данные для парсинга
 * @param {any} defaultValue - Значение по умолчанию
 * @returns {any} Распарсенные данные или defaultValue
 */
  static safeJsonParse(data, defaultValue = null) {
    if (!data) return defaultValue;

    // Если уже не строка, возвращаем как есть
    if (typeof data !== 'string') return data;

    try {
      return JSON.parse(data);
    } catch (error) {
      logger.warn('Failed to parse JSON', {
        error: error.message,
        data: data.substring(0, 100) // Первые 100 символов для отладки
      });
      return defaultValue;
    }
  }

  /**
   * Выполняет автоматические проверки кампании
   * @param {number} campaignId - ID кампании
   * @returns {Promise<Object>} Результат проверок
   */
  static async performAutomaticChecks(campaignId) {
    const [campaign, targeting, creatives] = await Promise.all([
      CampaignModel.findById(campaignId),
      CampaignTargetingModel.findByCampaignId(campaignId),
      CampaignCreativeModel.findByCampaignId(campaignId)
    ]);

    const reasons = [];
    const warnings = [];

    // Проверка на запрещенные слова
    const textToCheck = `${campaign.title} ${campaign.description || ''}`.toLowerCase();

    for (const word of this.PROHIBITED_WORDS) {
      if (textToCheck.includes(word)) {
        reasons.push(`Prohibited content detected: "${word}"`);
      }
    }

    // Проверка креативов
    if (creatives) {
      let assets = [];

      try {
        // Безопасный парсинг creative_assets
        if (creatives.creative_assets) {
          // Проверяем тип данных
          if (typeof creatives.creative_assets === 'string') {
            // Пытаемся распарсить строку
            const parsed = JSON.parse(creatives.creative_assets);

            // Проверяем, что это массив
            if (Array.isArray(parsed)) {
              assets = parsed;
            } else {
              logger.warn('Creative assets is not an array after parsing', {
                campaignId,
                type: typeof parsed,
                value: parsed
              });
            }
          } else if (Array.isArray(creatives.creative_assets)) {
            // Уже массив
            assets = creatives.creative_assets;
          } else {
            logger.warn('Creative assets has unexpected type', {
              campaignId,
              type: typeof creatives.creative_assets
            });
          }
        }
      } catch (error) {
        logger.error('Failed to parse creative assets', {
          campaignId,
          error: error.message,
          rawAssets: creatives.creative_assets ?
            (typeof creatives.creative_assets === 'string' ?
              creatives.creative_assets.substring(0, 200) :
              'non-string value') :
            'null'
        });
        reasons.push('Invalid creative assets format');
      }

      if (assets.length === 0) {
        reasons.push('Campaign must have at least one creative');
      } else {
        // Проверка каждого креатива
        assets.forEach((creative, index) => {
          if (!creative || typeof creative !== 'object') {
            warnings.push(`Creative ${index + 1} has invalid format`);
            return;
          }

          // Проверка текстовых креативов на запрещенные слова
          if (creative.type === 'text' && creative.text) {
            const creativeText = `${creative.text.headline || ''} ${creative.text.body || ''}`.toLowerCase();
            for (const word of this.PROHIBITED_WORDS) {
              if (creativeText.includes(word)) {
                reasons.push(`Creative ${index + 1} contains prohibited content: "${word}"`);
                break;
              }
            }
          }
        });
      }

      // Проверка landing URL
      if (creatives.landing_url) {
        try {
          const url = new URL(creatives.landing_url);
          if (!['http:', 'https:'].includes(url.protocol)) {
            reasons.push('Landing URL must use HTTP or HTTPS protocol');
          }
        } catch (error) {
          reasons.push('Invalid landing URL');
        }
      } else {
        warnings.push('No landing URL specified');
      }
    } else {
      reasons.push('Campaign must have creatives configured');
    }

    // Проверка таргетинга
    if (targeting) {
      try {
        const tags = targeting.tags ?
          (typeof targeting.tags === 'string' ? JSON.parse(targeting.tags) : targeting.tags) : [];
        const primaryTag = targeting.primary_tag;

        if (tags.length === 0 && !primaryTag) {
          warnings.push('No targeting tags specified');
        }

        // Проверка чувствительных категорий
        if (primaryTag && this.SENSITIVE_CATEGORIES.includes(primaryTag)) {
          warnings.push(`Campaign in sensitive category: ${primaryTag}`);
        }
      } catch (error) {
        logger.warn('Failed to parse targeting tags', {
          campaignId,
          error: error.message
        });
        warnings.push('Invalid targeting configuration');
      }
    } else {
      warnings.push('No targeting configured');
    }

    // Проверка бюджета
    if (campaign.budget_total < 50) {
      warnings.push('Low campaign budget may limit effectiveness');
    }

    // Проверка длительности
    const startDate = new Date(campaign.start_date);
    const endDate = new Date(campaign.end_date);
    const durationDays = Math.ceil((endDate - startDate) / (1000 * 60 * 60 * 24));

    if (durationDays > 90) {
      warnings.push('Campaign duration exceeds 90 days');
    }

    return {
      status: reasons.length > 0 ? 'rejected' : 'passed',
      reasons,
      warnings
    };
  }

  /**
 * Модерирует кампанию
 * @param {number} campaignId - ID кампании
 * @param {number} moderatorId - ID модератора
 * @param {string} decision - Решение (approved/rejected/requires_changes)
 * @param {string} notes - Примечания
 * @returns {Promise<Object>} Результат модерации
 */
  static async moderateCampaign(campaignId, moderatorId, decision, notes = null) {
    return database.withTransaction(async () => {
      const row = await database.get(`SELECT user_id, title, status, planning_only FROM campaigns
        WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [campaignId]);
      if (!row) throw new NotFoundError('Campaign not found');
      if (row.user_id === moderatorId) throw new BusinessError('Another moderator must review the campaign');
      if (row.planning_only || row.status !== 'pending_approval') throw new BusinessError('Campaign is not pending review');
      if (!['approved', 'rejected', 'requires_changes'].includes(decision)) throw new BusinessError('Invalid decision');
      // 'approved' is an approval_status. A reviewed campaign stays a draft until launch.
      await database.run(`UPDATE campaigns SET approval_status = $2, status = 'draft', approved_by = $3,
        approval_notes = $4, approved_at = now() WHERE id = $1`, [campaignId, decision, moderatorId, notes]);
      // The baseline notify_on_campaign_approved trigger already records approvals.
      if (decision !== 'approved') {
        await NotificationService.moderation(row.user_id, row.title, decision, notes, 'campaign');
      }
      return { campaignId, decision, moderatedBy: moderatorId, notes, newStatus: 'draft', approvalStatus: decision };
    });
  }

  /**
     * Получает кампании для модерации
     * @param {Object} options - Опции
     * @returns {Promise<Object>} Список кампаний
     */
  static async getCampaignsForModeration(options = {}) {
    const { page = 1, limit = 20 } = options;

    const { data: campaigns, pagination } = await CampaignModel.findPendingModeration({ page, limit });

    // Обогащаем данные дополнительной информацией
    const enrichedCampaigns = await Promise.all(
      campaigns.map(async (campaign) => {
        const [targeting, creatives] = await Promise.all([
          CampaignTargetingModel.findByCampaignId(campaign.id),
          CampaignCreativeModel.findByCampaignId(campaign.id)
        ]);

        // Выполняем быструю проверку
        const quickCheck = await this.performAutomaticChecks(campaign.id);

        return {
          ...campaign,
          targeting: {
            tags: JSON.parse(targeting?.tags || '[]'),
            primary_tag: targeting?.primary_tag
          },
          creatives: {
            count: JSON.parse(creatives?.creative_assets || '[]').length,
            landing_url: creatives?.landing_url
          },
          autoCheck: {
            hasIssues: quickCheck.reasons.length > 0,
            warningsCount: quickCheck.warnings.length
          }
        };
      })
    );

    return {
      campaigns: enrichedCampaigns,
      pagination: { ...pagination, totalCount: pagination.total }
    };
  }

  /**
   * Получает историю модерации кампании
   * @param {number} campaignId - ID кампании
   * @returns {Promise<Array>} История модерации
   */
  static async getModerationHistory(campaignId) {
    // Здесь должна быть логика получения истории из отдельной таблицы
    // Временно возвращаем пустой массив
    return [];
  }

  /**
   * Проверяет креативы на соответствие политикам
   * @param {Array} creatives - Массив креативов
   * @returns {Object} Результат проверки
   */
  static validateCreatives(creatives) {
    const issues = [];
    const warnings = [];

    creatives.forEach((creative, index) => {
      // Проверка размеров изображений
      if (creative.type === 'image') {
        if (!creative.dimensions) {
          warnings.push(`Creative ${index + 1}: Missing image dimensions`);
        } else {
          const { width, height } = creative.dimensions;
          if (width < 300 || height < 250) {
            issues.push(`Creative ${index + 1}: Image too small (min 300x250)`);
          }
          if (width > 1920 || height > 1080) {
            warnings.push(`Creative ${index + 1}: Large image may slow loading`);
          }
        }
      }

      // Проверка видео
      if (creative.type === 'video') {
        if (!creative.duration) {
          issues.push(`Creative ${index + 1}: Missing video duration`);
        } else if (creative.duration > 120) {
          issues.push(`Creative ${index + 1}: Video too long (max 2 minutes)`);
        }

        if (creative.file_size > 50 * 1024 * 1024) {
          issues.push(`Creative ${index + 1}: Video file too large (max 50MB)`);
        }
      }

      // Проверка текста
      if (creative.type === 'text' || creative.text) {
        const text = creative.text;
        if (text.headline && text.headline.length > 100) {
          issues.push(`Creative ${index + 1}: Headline too long (max 100 chars)`);
        }
        if (text.body && text.body.length > 500) {
          issues.push(`Creative ${index + 1}: Body text too long (max 500 chars)`);
        }

        // Проверка на caps lock
        if (text.headline && text.headline === text.headline.toUpperCase()) {
          warnings.push(`Creative ${index + 1}: Avoid using all caps in headline`);
        }
      }
    });

    return { issues, warnings };
  }

  /**
   * Генерирует отчет модерации
   * @param {Object} options - Опции отчета
   * @returns {Promise<Object>} Отчет
   */
  static async generateModerationReport(options = {}) {
    const {
      startDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
      endDate = new Date()
    } = options;

    // Здесь должна быть логика генерации отчета
    // Временно возвращаем заглушку
    return {
      period: {
        start: startDate,
        end: endDate
      },
      statistics: {
        total: 0,
        approved: 0,
        rejected: 0,
        pending: 0,
        averageTime: 0
      },
      moderators: [],
      commonIssues: []
    };
  }
}

module.exports = CampaignModerationService;