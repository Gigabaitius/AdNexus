/**
 * @file Модель для работы с ценообразованием площадок
 * @module models/platform/platformPricingModel
 * @requires models/BaseModel
 */

const { priceFields, fixedFields, metrics } = require('./publicOffer');
const { database } = require('../../config/database');
const BaseModel = require('../baseModel');
const { AppError, ValidationError, NotFoundError } = require('../../utils/errors');
const { MODEL_LIMITS, STATUS, RANGES, PAGINATION } = require('../../constants');

class PlatformPricingModel extends BaseModel {
  static tableName = 'platform_pricing';

  /**
   * Создает запись ценообразования для площадки
   * @param {number} platformId - ID площадки
   * @param {Object} pricingData - Данные ценообразования
   * @returns {Promise<Object>} Созданная запись
   */
  static async create(platformId, pricingData) {
    const {
      pricing_model,
      currency = 'USD',
      price_cpm = null,
      price_cpc = null,
      price_cpa = null,
      price_flat_daily = null,
      price_flat_weekly = null,
      price_flat_monthly = null,
      minimum_budget = 0,
      minimum_duration_days = 1,
      price_negotiable = false,
      bulk_discount_rates = {},
      seasonal_pricing = {}
    } = pricingData;

    if (!pricing_model) {
      throw new ValidationError('Pricing model is required');
    }

    const query = `
      INSERT INTO ${this.tableName} (
        platform_id, pricing_model, currency,
price_cpm, price_cpc, price_cpa,
        price_flat_daily, price_flat_weekly, price_flat_monthly,
        minimum_budget, minimum_duration_days,
        price_negotiable, bulk_discount_rates, seasonal_pricing
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
      ON CONFLICT (platform_id) DO NOTHING
      RETURNING *
    `;

    const result = await this.safeQuery('get', query, [
      platformId, pricing_model, currency,
      price_cpm, price_cpc, price_cpa,
      price_flat_daily, price_flat_weekly, price_flat_monthly,
      minimum_budget, minimum_duration_days,
      price_negotiable,
      JSON.stringify(bulk_discount_rates),
      JSON.stringify(seasonal_pricing)
    ]);

    if (result) {
      // Обновляем price_range после создания
      await this.updatePriceRange(platformId);
    }

    return result;
  }

  /**
   * Находит ценообразование по ID площадки
   * @param {number} platformId - ID площадки
   * @returns {Promise<Object|null>} Данные ценообразования
   */
  static async findByPlatformId(platformId) {
    const query = `SELECT * FROM ${this.tableName} WHERE platform_id = $1`;
    const result = await this.safeQuery('get', query, [platformId]);
    
    if (result) {
      result.bulk_discount_rates = this.parseJSON(result.bulk_discount_rates);
      result.seasonal_pricing = this.parseJSON(result.seasonal_pricing);
    }
    
    return result;
  }

  /**
   * Обновляет ценообразование
   * @param {number} platformId - ID площадки
   * @param {Object} updates - Обновляемые поля
   * @returns {Promise<Object>} Обновленная запись
   */
  static async update(platformId, updates) {
    // A complete tariff replaces stale rates. A partial edit keeps the other component.
    const current = await database.get('SELECT pricing_model, pricing_revision FROM platform_pricing WHERE platform_id = $1 FOR UPDATE', [platformId]);
    if (!current) throw new NotFoundError('Platform pricing not found');
    // Legacy edits may change the original tariff only, including via the draft form.
    if (current.pricing_revision !== (updates.pricing_revision ?? 1)) {
      throw new AppError('Pricing changed. Reopen the listing and compare the current rates before saving.', 409);
    }
    const model = updates.pricing_model || current.pricing_model;
    for (const group of [fixedFields, metrics]) {
      const provided = group.filter(name => updates['price_' + name] != null);
      const required = group === fixedFields ? ['flat_rate', 'hybrid'].includes(model) : model !== 'flat_rate';
      if (provided.length > 1 || (!required && provided.length) ||
          (group === metrics && provided.length && model !== 'hybrid' && !provided.includes(model))) {
        throw new ValidationError('Rate does not match the pricing model');
      }
      if (!required || provided.length) {
        for (const name of group) updates['price_' + name] ??= null;
      } else if (model !== current.pricing_model) {
        throw new ValidationError('Specify all rates when changing the pricing model');
      }
    }

    const allowedFields = [
      'pricing_model', 'currency',
      'price_cpm', 'price_cpc', 'price_cpa',
      'price_flat_daily', 'price_flat_weekly', 'price_flat_monthly',
      'minimum_budget', 'minimum_duration_days',
      'price_negotiable', 'bulk_discount_rates', 'seasonal_pricing'
    ];

    const fieldsToUpdate = Object.keys(updates)
      .filter(key => allowedFields.includes(key));

    if (fieldsToUpdate.length === 0) {
      return this.findByPlatformId(platformId);
    }

    const jsonFields = ['bulk_discount_rates', 'seasonal_pricing'];
    
    const setClause = fieldsToUpdate.map((field, index) => `${field} = $${index + 1}`).join(', ');
    const values = fieldsToUpdate.map(field => {
      if (jsonFields.includes(field) && typeof updates[field] === 'object') {
        return JSON.stringify(updates[field]);
      }
      return updates[field];
    });
    
    values.push(platformId);

    const query = `
      UPDATE ${this.tableName}
      SET ${setClause}, pricing_revision = pricing_revision + 1, updated_at = CURRENT_TIMESTAMP
      WHERE platform_id = $${values.length}
      RETURNING *
    `;

    const result = await this.safeQuery('get', query, values);
    
    if (!result) {
      throw new NotFoundError('Platform pricing not found');
    }

    // Обновляем price_range при изменении цен
    if (priceFields.some(key => fieldsToUpdate.includes('price_' + key))) {
      await this.updatePriceRange(platformId);
    }

    // Парсим JSON поля в ответе
    jsonFields.forEach(field => {
      if (result[field]) {
        result[field] = this.parseJSON(result[field]);
      }
    });

    return result;
  }

  /**
   * Обновляет диапазон цен
   * @param {number} platformId - ID площадки
   * @returns {Promise<string>} Новый price_range
   */
  static async updatePriceRange(platformId) {
    const pricing = await this.findByPlatformId(platformId);
    if (!pricing) return null;
    let range = 'medium';

    // Определяем диапазон на основе модели ценообразования
    if (pricing.pricing_model === 'cpm' && pricing.price_cpm) {
      if (pricing.price_cpm < RANGES.PRICE.LOW.max) range = 'low';
      else if (pricing.price_cpm > RANGES.PRICE.HIGH.max) range = 'premium';
      else if (pricing.price_cpm > RANGES.PRICE.MEDIUM.max) range = 'high';
    } else if (['flat_rate', 'hybrid'].includes(pricing.pricing_model)) {
      const dailyPrice = pricing.price_flat_daily || 
                        (pricing.price_flat_weekly / 7) || 
                        (pricing.price_flat_monthly / 30) || 0;
      
      if (dailyPrice < 50) range = 'low';
      else if (dailyPrice > 500) range = 'premium';
      else if (dailyPrice > 200) range = 'high';
    }

    await this.safeQuery('run', 
      `UPDATE ${this.tableName} SET price_range = $1 WHERE platform_id = $2`,
      [range, platformId]
    );

    return range;
  }

  /**
   * Рассчитывает стоимость бронирования
   * @param {number} platformId - ID площадки
   * @param {Date} startDate - Дата начала
   * @param {Date} endDate - Дата окончания
   * @param {Object} options - Дополнительные опции
   * @returns {Promise<Object>} Расчет стоимости
   */
  static async calculateBookingPrice(platformId, startDate, endDate, options = {}) {
    const pricing = await this.findByPlatformId(platformId);
    if (!pricing) {
      throw new NotFoundError('Platform pricing not found');
    }

    const days = Math.ceil((endDate - startDate) / (1000 * 60 * 60 * 24)) + 1;
    let total = 0;
    const details = {
      days,
      pricing_model: pricing.pricing_model,
      currency: pricing.currency,
      calculations: {}
    };

    switch (pricing.pricing_model) {
      case 'flat_rate':
        if (days >= 30 && pricing.price_flat_monthly) {
          const months = Math.floor(days / 30);
          const remainingDays = days % 30;
          const dailyRate = pricing.price_flat_daily || (pricing.price_flat_monthly / 30);
          
          details.calculations = {
            months,
            monthly_rate: pricing.price_flat_monthly,
            remaining_days: remainingDays,
            daily_rate: dailyRate
          };
          
          total = (months * pricing.price_flat_monthly) + (remainingDays * dailyRate);
        } else if (days >= 7 && pricing.price_flat_weekly) {
          const weeks = Math.floor(days / 7);
          const remainingDays = days % 7;
          const dailyRate = pricing.price_flat_daily || (pricing.price_flat_weekly / 7);
          
          details.calculations = {
            weeks,
            weekly_rate: pricing.price_flat_weekly,
            remaining_days: remainingDays,
            daily_rate: dailyRate
          };
          
          total = (weeks * pricing.price_flat_weekly) + (remainingDays * dailyRate);
        } else {
          const dailyRate = pricing.price_flat_daily || 0;
          details.calculations = { daily_rate: dailyRate };
          total = days * dailyRate;
        }
        break;

      case 'cpm':
        // Для CPM нужна оценка показов
        const estimatedImpressions = options.estimatedImpressions || 0;
        details.calculations = {
          cpm_rate: pricing.price_cpm,
          estimated_impressions: estimatedImpressions
        };
        total = (estimatedImpressions / 1000) * pricing.price_cpm;
        details.is_estimate = true;
        break;

      case 'cpc':
        // Для CPC нужна оценка кликов
        const estimatedClicks = options.estimatedClicks || 0;
        details.calculations = {
          cpc_rate: pricing.price_cpc,
          estimated_clicks: estimatedClicks
        };
        total = estimatedClicks * pricing.price_cpc;
        details.is_estimate = true;
        break;

      case 'cpa':
        // Для CPA нужна оценка конверсий
        const estimatedConversions = options.estimatedConversions || 0;
        details.calculations = {
          cpa_rate: pricing.price_cpa,
          estimated_conversions: estimatedConversions
        };
        total = estimatedConversions * pricing.price_cpa;
        details.is_estimate = true;
        break;
    }

    // Применяем скидки за объем
    if (pricing.bulk_discount_rates && total > 0) {
      const discount = this.calculateBulkDiscount(total, pricing.bulk_discount_rates);
      if (discount > 0) {
        details.calculations.discount = discount;
        details.calculations.original_total = total;
        total = total * (1 - discount / 100);
      }
    }

    // Применяем сезонные цены
    if (pricing.seasonal_pricing) {
      const seasonalAdjustment = this.calculateSeasonalAdjustment(
        startDate, 
        endDate, 
        pricing.seasonal_pricing
      );
      if (seasonalAdjustment !== 1) {
        details.calculations.seasonal_adjustment = seasonalAdjustment;
        total = total * seasonalAdjustment;
      }
    }

    // Проверяем минимальный бюджет
    if (total < pricing.minimum_budget) {
      details.minimum_budget_applied = true;
      total = pricing.minimum_budget;
    }

    return {
      total: Math.round(total * 100) / 100,
      currency: pricing.currency,
      details,
      negotiable: pricing.price_negotiable
    };
  }

  /**
   * Рассчитывает скидку за объем
   * @private
   * @param {number} amount - Сумма заказа
   * @param {Object} discountRates - Таблица скидок
   * @returns {number} Процент скидки
   */
  static calculateBulkDiscount(amount, discountRates) {
    let maxDiscount = 0;
    
    Object.entries(discountRates).forEach(([threshold, discount]) => {
      if (amount >= parseFloat(threshold) && discount > maxDiscount) {
        maxDiscount = discount;
      }
    });
    
    return maxDiscount;
  }

  /**
   * Рассчитывает сезонную корректировку цены
   * @private
   * @param {Date} startDate - Дата начала
   * @param {Date} endDate - Дата окончания
   * @param {Object} seasonalPricing - Сезонные цены
   * @returns {number} Коэффициент корректировки
   */
  static calculateSeasonalAdjustment(startDate, endDate, seasonalPricing) {
    // Упрощенная логика - берем максимальный коэффициент за период
    let maxAdjustment = 1;
    
    Object.entries(seasonalPricing).forEach(([season, adjustment]) => {
      // В реальном приложении здесь была бы более сложная логика
      // определения пересечения дат с сезонами
      if (adjustment > maxAdjustment) {
        maxAdjustment = adjustment;
      }
    });
    
    return maxAdjustment;
  }

  /**
   * Находит площадки по диапазону цен
   * @param {string} priceRange - Диапазон цен
   * @returns {Promise<Array>} Массив ID площадок
   */
  static async findByPriceRange(priceRange) {
    const query = `
      SELECT platform_id 
      FROM ${this.tableName}
      WHERE price_range = $1
    `;

    const results = await this.safeQuery('all', query, [priceRange]);
    return results.map(row => row.platform_id);
  }

  /**
   * Находит площадки с возможностью торга
   * @returns {Promise<Array>} Массив ID площадок
   */
  static async findNegotiable() {
    const query = `
      SELECT platform_id 
      FROM ${this.tableName}
      WHERE price_negotiable = TRUE
    `;

    const results = await this.safeQuery('all', query);
    return results.map(row => row.platform_id);
  }

  /**
   * Получает статистику цен
   * @param {Object} filters - Фильтры
   * @returns {Promise<Object>} Статистика
   */
  static async getPriceStatistics(filters = {}) {
    const { pricing_model, currency = 'USD' } = filters;
    
    let whereConditions = [`currency = $1`];
    const params = [currency];
    let paramIndex = 2;

    if (pricing_model) {
      whereConditions.push(`pricing_model = $${paramIndex}`);
      params.push(pricing_model);
    }

    const whereClause = whereConditions.join(' AND ');

    const query = `
      SELECT 
        COUNT(*) as total,
        AVG(COALESCE(price_cpm, 0)) as avg_cpm,
        AVG(COALESCE(price_cpc, 0)) as avg_cpc,
        AVG(COALESCE(price_cpa, 0)) as avg_cpa,
        AVG(COALESCE(price_flat_daily, 0)) as avg_daily,
        MIN(COALESCE(minimum_budget, 0)) as min_budget,
        MAX(COALESCE(minimum_budget, 0)) as max_budget,
        COUNT(CASE WHEN price_negotiable = TRUE THEN 1 END) as negotiable_count
      FROM ${this.tableName}
      WHERE ${whereClause}
    `;

    const result = await this.safeQuery('get', query, params);
    
    return {
      total: parseInt(result.total) || 0,
      averages: {
        cpm: parseFloat(result.avg_cpm) || 0,
        cpc: parseFloat(result.avg_cpc) || 0,
        cpa: parseFloat(result.avg_cpa) || 0,
        daily: parseFloat(result.avg_daily) || 0
      },
      budget_range: {
        min: parseFloat(result.min_budget) || 0,
        max: parseFloat(result.max_budget) || 0
      },
      negotiable_percentage: result.total > 0 
        ? Math.round((result.negotiable_count / result.total) * 100)
        : 0
    };
  }

  /**
   * Парсит JSON строку безопасно
   * @private
   * @param {string} jsonString - JSON строка
   * @returns {Object|Array|null} Распарсенный объект
   */
  static parseJSON(jsonString) {
    try {
      return jsonString ? JSON.parse(jsonString) : null;
    } catch (e) {
      return null;
    }
  }
}

module.exports = PlatformPricingModel;