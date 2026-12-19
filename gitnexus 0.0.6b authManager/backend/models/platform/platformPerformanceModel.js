/**
 * @file Модель для работы с производительностью площадок
 * @module models/platform/platformPerformanceModel
 * @requires models/BaseModel
 */

const BaseModel = require('../baseModel');
const { NotFoundError } = require('../../utils/errors');
const logger = require('../../utils/logger');
const { MODEL_LIMITS, STATUS, RANGES, PAGINATION } = require('../../constants');

class PlatformPerformanceModel extends BaseModel {
  static tableName = 'platform_performance';

  /**
   * Создает запись производительности для площадки
   * @param {number} platformId - ID площадки
   * @param {Object} performanceData - Начальные данные
   * @returns {Promise<Object>} Созданная запись
   */
  static async create(platformId, performanceData = {}) {
    const query = `
      INSERT INTO ${this.tableName} (
        platform_id,
        quality_score,
        trust_score,
        performance_score
      ) VALUES (\$1, \$2, \$3, \$4)
      ON CONFLICT (platform_id) DO NOTHING
      RETURNING *
    `;

    const result = await this.safeQuery('get', query, [
      platformId,
      performanceData.quality_score || 5.0,
      performanceData.trust_score || 5.0,
      performanceData.performance_score || 5.0
    ]);

    return result;
  }

  /**
   * Находит метрики по ID площадки
   * @param {number} platformId - ID площадки
   * @returns {Promise<Object|null>} Данные производительности
   */
  static async findByPlatformId(platformId) {
    const query = `SELECT * FROM ${this.tableName} WHERE platform_id = $1`;
    return await this.safeQuery('get', query, [platformId]);
  }

  /**
   * Обновляет метрики производительности
   * @param {number} platformId - ID площадки
   * @param {Object} metrics - Новые метрики
   * @returns {Promise<Object>} Обновленная запись
   */
  static async updateMetrics(platformId, metrics) {
    const {
      impressions = 0,
      clicks = 0,
      conversions = 0,
      revenue = 0
    } = metrics;

    const query = `
      UPDATE ${this.tableName}
      SET 
        total_impressions = total_impressions + \$1,
        total_clicks = total_clicks + \$2,
        total_conversions = total_conversions + \$3,
        total_revenue = total_revenue + \$4,
        avg_ctr = CASE 
          WHEN (total_impressions + \$1) > 0 
          THEN ((total_clicks + \$2)::float / (total_impressions + \$1)) * 100
          ELSE 0 
        END,
        avg_conversion_rate = CASE 
          WHEN (total_clicks + \$2) > 0 
          THEN ((total_conversions + \$3)::float / (total_clicks + \$2)) * 100
          ELSE 0 
        END,
        last_calculated_at = CURRENT_TIMESTAMP
      WHERE platform_id = \$5
      RETURNING *
    `;

    const result = await this.safeQuery('get', query, [
      impressions, clicks, conversions, revenue, platformId
    ]);

    if (!result) {
      throw new NotFoundError('Platform performance not found');
    }

    return result;
  }

  /**
   * Обновляет рейтинг площадки
   * @param {number} platformId - ID площадки
   * @param {number} newRating - Новый рейтинг
   * @param {number} reviewsCount - Количество отзывов
   * @returns {Promise<Object>} Обновленная запись
   */
  static async updateRating(platformId, newRating, reviewsCount) {
    if (newRating < 0 || newRating > 5) {
      throw new Error('Rating must be between 0 and 5');
    }

    const query = `
      UPDATE ${this.tableName}
      SET 
        rating = \$1,
        total_reviews = \$2
      WHERE platform_id = \$3
      RETURNING *
    `;

    return await this.safeQuery('get', query, [newRating, reviewsCount, platformId]);
  }

  /**
   * Рассчитывает и обновляет quality_score
   * @param {number} platformId - ID площадки
   * @returns {Promise<number>} Новый quality_score
   */
  static async calculateQualityScore(platformId) {
    // Получаем данные площадки и связанные метрики
    const query = `
      SELECT 
        p.status,
        p.created_at,
        pp.*,
        pv.verification_status,
        pa.audience_size,
        pa.audience_verified,
        pa.engagement_rate
      FROM platforms p
      JOIN ${this.tableName} pp ON p.id = pp.platform_id
      LEFT JOIN current_platform_verification pv ON p.id = pv.platform_id
      LEFT JOIN platform_audience pa ON p.id = pa.platform_id
      WHERE p.id = \$1
    `;

    const data = await this.safeQuery('get', query, [platformId]);
    if (!data) {
      throw new NotFoundError('Platform not found');
    }

    let score = 0;

    // Верификация (3 балла)
    if (data.verification_status === 'verified') score += 3;
    else if (data.verification_status === 'pending') score += 1;

    // Размер и качество аудитории (2 балла)
    if (data.audience_size >= RANGES.AUDIENCE_SIZE.LARGE.min) score += 1;
    else if (data.audience_size >= RANGES.AUDIENCE_SIZE.MEDIUM.min) score += 0.5;
    
    if (data.audience_verified) score += 1;

    // Рейтинг (2 балла)
    if (data.rating > 0) {
      score += (data.rating / 5) * 2;
    }

    // Производительность (2 балла)
    if (data.avg_ctr > 2) score += 1;
    else if (data.avg_ctr > 1) score += 0.5;
    
    if (data.avg_conversion_rate > 2) score += 1;
    else if (data.avg_conversion_rate > 1) score += 0.5;

    // Активность (1 балл)
    if (data.total_campaigns > 10) score += 1;
    else if (data.total_campaigns > 5) score += 0.5;

    const finalScore = Math.min(10, Math.round(score * 10) / 10);

    await this.safeQuery('run',
      `UPDATE ${this.tableName} SET quality_score = $1 WHERE platform_id = $2`,
      [finalScore, platformId]
    );

    logger.info('Quality score updated', { platformId, score: finalScore });

    return finalScore;
  }

  /**
   * Рассчитывает и обновляет trust_score
   * @param {number} platformId - ID площадки
   * @returns {Promise<number>} Новый trust_score
   */
  static async calculateTrustScore(platformId) {
    const query = `
      SELECT 
        p.created_at,
        pp.*,
        pv.verification_status,
        pv.ownership_verified,
        pv.analytics_verified,
        pm.moderation_status,
        pa.audience_verified
      FROM platforms p
      JOIN ${this.tableName} pp ON p.id = pp.platform_id
      LEFT JOIN current_platform_verification pv ON p.id = pv.platform_id
      LEFT JOIN platform_moderation pm ON p.id = pm.platform_id
      LEFT JOIN platform_audience pa ON p.id = pa.platform_id
      WHERE p.id = \$1
    `;

    const data = await this.safeQuery('get', query, [platformId]);
    if (!data) {
      throw new NotFoundError('Platform not found');
    }

    let score = 0;

    // Верификация (4 балла)
    if (data.verification_status === 'verified') score += 2;
    if (data.ownership_verified) score += 1;
    if (data.audience_verified) score += 1;

    // Возраст аккаунта (2 балла)
    const accountAge = (Date.now() - new Date(data.created_at).getTime()) / TIME_INTERVALS.DAY;
    if (accountAge > 365) score += 2;
    else if (accountAge > 180) score += 1.5;
    else if (accountAge > 90) score += 1;
    else if (accountAge > 30) score += 0.5;


    // История и репутация (3 балла)
    if (data.total_campaigns > 50) score += 1.5;
    else if (data.total_campaigns > 20) score += 1;
    else if (data.total_campaigns > 10) score += 0.5;

    if (data.total_reviews > 10 && data.rating >= 4.5) score += 1.5;
    else if (data.total_reviews > 5 && data.rating >= 4.0) score += 1;
    else if (data.total_reviews > 0 && data.rating >= 3.5) score += 0.5;

    // Модерация (1 балл)
    if (data.moderation_status === 'approved') score += 1;

    const finalScore = Math.min(10, Math.round(score * 10) / 10);

    await this.safeQuery('run',
      `UPDATE ${this.tableName} SET trust_score = $1 WHERE platform_id = $2`,
      [finalScore, platformId]
    );

    logger.info('Trust score updated', { platformId, score: finalScore });

    return finalScore;
  }

  /**
   * Обновляет performance_score на основе эффективности
   * @param {number} platformId - ID площадки
   * @returns {Promise<number>} Новый performance_score
   */
  static async calculatePerformanceScore(platformId) {
    const perf = await this.findByPlatformId(platformId);
    if (!perf) {
      throw new NotFoundError('Platform performance not found');
    }

    let score = 5.0; // Базовый балл

    // CTR влияние
    if (perf.avg_ctr > 5) score += 2;
    else if (perf.avg_ctr > 3) score += 1.5;
    else if (perf.avg_ctr > 2) score += 1;
    else if (perf.avg_ctr > 1) score += 0.5;
    else if (perf.avg_ctr < 0.5) score -= 1;

    // Conversion rate влияние
    if (perf.avg_conversion_rate > 5) score += 2;
    else if (perf.avg_conversion_rate > 3) score += 1.5;
    else if (perf.avg_conversion_rate > 2) score += 1;
    else if (perf.avg_conversion_rate > 1) score += 0.5;
    else if (perf.avg_conversion_rate < 0.5) score -= 1;

    // Engagement rate влияние
    if (perf.avg_engagement_rate > 10) score += 1;
    else if (perf.avg_engagement_rate > 5) score += 0.5;
    else if (perf.avg_engagement_rate < 1) score -= 0.5;

    const finalScore = Math.max(0, Math.min(10, Math.round(score * 10) / 10));

    await this.safeQuery('run',
      `UPDATE ${this.tableName} SET performance_score = $1 WHERE platform_id = $2`,
      [finalScore, platformId]
    );

    return finalScore;
  }

  /**
   * Увеличивает счетчики кампаний
   * @param {number} platformId - ID площадки
   * @param {string} event - Тип события (start, complete)
   * @returns {Promise<Object>} Обновленная запись
   */
  static async updateCampaignCount(platformId, event) {
    let query;
    
    if (event === 'start') {
      query = `
        UPDATE ${this.tableName}
        SET 
          total_campaigns = total_campaigns + 1,
          active_campaigns_count = active_campaigns_count + 1
        WHERE platform_id = \$1
        RETURNING *
      `;
    } else if (event === 'complete') {
      query = `
        UPDATE ${this.tableName}
        SET 
          active_campaigns_count = GREATEST(0, active_campaigns_count - 1)
        WHERE platform_id = \$1
        RETURNING *
      `;
    } else {
      throw new Error('Invalid event type');
    }

    return await this.safeQuery('get', query, [platformId]);
  }

  /**
   * Находит топ площадки по метрике
   * @param {string} metric - Метрика для сортировки
   * @param {number} limit - Количество результатов
   * @returns {Promise<Array>} Массив площадок
   */
  static async findTop(metric, limit = 10) {
    const validMetrics = {
      'quality': 'quality_score',
      'trust': 'trust_score',
      'performance': 'performance_score',
      'rating': 'rating',
      'revenue': 'total_revenue',
      'campaigns': 'total_campaigns',
      'ctr': 'avg_ctr',
      'conversion': 'avg_conversion_rate'
    };

    const orderBy = validMetrics[metric] || 'quality_score';

    const query = `
      SELECT 
        pp.*,
        p.name,
        p.type,
        p.status
      FROM ${this.tableName} pp
      JOIN platforms p ON pp.platform_id = p.id
      WHERE p.status = 'active' AND p.deleted_at IS NULL
      ORDER BY pp.${orderBy} DESC NULLS LAST
      LIMIT \$1
    `;

    return await this.safeQuery('all', query, [limit]);
  }

  /**
   * Обновляет тренд производительности
   * @param {number} platformId - ID площадки
   * @returns {Promise<string>} Новый тренд
   */
  static async updatePerformanceTrend(platformId) {
    // В реальном приложении здесь был бы анализ исторических данных
    // Пока упрощенная логика на основе текущих метрик
    const perf = await this.findByPlatformId(platformId);
    if (!perf) return null;

    let trend = 'stable';
    
// Логика определения тренда (упрощенная)
    if (perf.avg_ctr > 3 && perf.avg_conversion_rate > 2) {
      trend = 'growing';
    } else if (perf.avg_ctr < 1 || perf.avg_conversion_rate < 0.5) {
      trend = 'declining';
    }

    await this.safeQuery('run',
      `UPDATE ${this.tableName} SET performance_trend = $1 WHERE platform_id = $2`,
      [trend, platformId]
    );

    return trend;
  }

  /**
   * Получает статистику производительности
   * @param {Object} filters - Фильтры
   * @returns {Promise<Object>} Статистика
   */
  static async getStatistics(filters = {}) {
    const query = `
      SELECT 
        COUNT(*) as total,
        AVG(quality_score) as avg_quality,
        AVG(trust_score) as avg_trust,
        AVG(performance_score) as avg_performance,
        AVG(rating) as avg_rating,
        SUM(total_impressions) as total_impressions,
        SUM(total_clicks) as total_clicks,
        SUM(total_conversions) as total_conversions,
        SUM(total_revenue) as total_revenue,
        AVG(avg_ctr) as overall_avg_ctr,
        AVG(avg_conversion_rate) as overall_avg_conversion
      FROM ${this.tableName} pp
      JOIN platforms p ON pp.platform_id = p.id
      WHERE p.deleted_at IS NULL
    `;

    const result = await this.safeQuery('get', query);
    
    return {
      total: parseInt(result.total) || 0,
      averages: {
        quality: parseFloat(result.avg_quality || 0).toFixed(2),
        trust: parseFloat(result.avg_trust || 0).toFixed(2),
        performance: parseFloat(result.avg_performance || 0).toFixed(2),
        rating: parseFloat(result.avg_rating || 0).toFixed(2),
        ctr: parseFloat(result.overall_avg_ctr || 0).toFixed(2),
        conversion_rate: parseFloat(result.overall_avg_conversion || 0).toFixed(2)
      },
      totals: {
        impressions: parseInt(result.total_impressions) || 0,
        clicks: parseInt(result.total_clicks) || 0,
        conversions: parseInt(result.total_conversions) || 0,
        revenue: parseFloat(result.total_revenue || 0).toFixed(2)
      }
    };
  }
}

module.exports = PlatformPerformanceModel;