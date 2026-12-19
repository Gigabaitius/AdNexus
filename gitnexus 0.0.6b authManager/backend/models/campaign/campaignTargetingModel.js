/**
 * *project*\backend/models/campaign/campaignTargetingModel.js
 * Модель для работы с таблицей campaign_targeting
 */

const BaseModel = require('../BaseModel');
const { MODEL_LIMITS, PAGINATION } = require('../../constants');

class CampaignTargetingModel extends BaseModel {
  static tableName = 'campaign_targeting';

  /** Создает запись таргетинга для кампании
   * @param {number} campaignId - ID кампании
   * @param {Object} targetingData - Данные таргетинга
   * @returns {Promise<boolean>} Успешность операции
   */
  static async create(campaignId, targetingData = {}) {
    const {
      tags = '[]',
      primary_tag = null,
      target_interests = '[]',
      target_audience = '{}',
      target_age_range = '{}',
      target_gender = 'all',
      target_locations = '[]',
      excluded_locations = '[]',
      language_targeting = '[]',
      device_targeting = '[]',
      os_targeting = '[]',
      browser_targeting = '[]',
      behavioral_targeting = '{}',
      retargeting_enabled = false,
      retargeting_settings = '{}',
      brand_safety_enabled = true,
      blocked_categories = '[]',
      blocked_domains = '[]',
      content_category = null
    } = targetingData;

    // Преобразуем массивы и объекты в JSON строки
    const processedData = {
      tags: Array.isArray(tags) ? JSON.stringify(tags) : tags,
      target_interests: Array.isArray(target_interests) ? JSON.stringify(target_interests) : target_interests,
      target_audience: typeof target_audience === 'object' ? JSON.stringify(target_audience) : target_audience,
      target_age_range: typeof target_age_range === 'object' ? JSON.stringify(target_age_range) : target_age_range,
      target_locations: Array.isArray(target_locations) ? JSON.stringify(target_locations) : target_locations,
      excluded_locations: Array.isArray(excluded_locations) ? JSON.stringify(excluded_locations) : excluded_locations,
      language_targeting: Array.isArray(language_targeting) ? JSON.stringify(language_targeting) : language_targeting,
      device_targeting: Array.isArray(device_targeting) ? JSON.stringify(device_targeting) : device_targeting,
      os_targeting: Array.isArray(os_targeting) ? JSON.stringify(os_targeting) : os_targeting,
      browser_targeting: Array.isArray(browser_targeting) ? JSON.stringify(browser_targeting) : browser_targeting,
      behavioral_targeting: typeof behavioral_targeting === 'object' ? JSON.stringify(behavioral_targeting) : behavioral_targeting,
      retargeting_settings: typeof retargeting_settings === 'object' ? JSON.stringify(retargeting_settings) : retargeting_settings,
      blocked_categories: Array.isArray(blocked_categories) ? JSON.stringify(blocked_categories) : blocked_categories,
      blocked_domains: Array.isArray(blocked_domains) ? JSON.stringify(blocked_domains) : blocked_domains,
    };

    const query = `
    INSERT INTO campaign_targeting (
      campaign_id, tags, primary_tag, target_interests,
      target_audience, target_age_range, target_gender,
      target_locations, excluded_locations, language_targeting,
      device_targeting, os_targeting, browser_targeting,
      behavioral_targeting, retargeting_enabled, retargeting_settings,
      brand_safety_enabled, blocked_categories, blocked_domains,
      content_category
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
    ON CONFLICT (campaign_id) DO NOTHING
    RETURNING campaign_id
  `;

    try {
      const result = await this.safeQuery('get', query, [
        campaignId,
        processedData.tags,
        primary_tag,
        processedData.target_interests,
        processedData.target_audience,
        processedData.target_age_range,
        target_gender,
        processedData.target_locations,
        processedData.excluded_locations,
        processedData.language_targeting,
        processedData.device_targeting,
        processedData.os_targeting,
        processedData.browser_targeting,
        processedData.behavioral_targeting,
        retargeting_enabled,
        processedData.retargeting_settings,
        brand_safety_enabled,
        processedData.blocked_categories,
        processedData.blocked_domains,
        content_category
      ]);
      return !!result;
    } catch (error) {
      if (error.code === '23505') { // unique_violation
        return false;
      }
      throw error;
    }
  }

  /** Находит таргетинг по ID кампании
   * @param {number} campaignId - ID кампании
   * @returns {Promise<Object|null>} Данные таргетинга
   */
  static async findByCampaignId(campaignId) {
  const query = `SELECT * FROM campaign_targeting WHERE campaign_id = $1`;
  return await this.safeQuery('get', query, [campaignId]);
  }

  /** Обновляет таргетинг кампании
     * @param {number} campaignId - ID кампании
     * @param {Object} updates - Обновляемые поля
     * @returns {Promise<boolean>} Успешность операции
     */
  static async update(campaignId, updates) {
    const allowedFields = [
      'tags', 'primary_tag', 'target_interests',
      'target_audience', 'target_age_range', 'target_gender',
      'target_locations', 'excluded_locations', 'language_targeting',
      'device_targeting', 'os_targeting', 'browser_targeting',
      'behavioral_targeting', 'retargeting_enabled', 'retargeting_settings',
      'brand_safety_enabled', 'blocked_categories', 'blocked_domains',
      'content_category'
    ];

    const fieldsToUpdate = Object.keys(updates)
      .filter(key => allowedFields.includes(key));

    if (fieldsToUpdate.length === 0) {
      return false;
    }

    const setClause = fieldsToUpdate.map(field => `${field} = ?`).join(', ');
    const values = fieldsToUpdate.map(field => updates[field]);
    values.push(campaignId);

    const query = `UPDATE campaign_targeting SET ${setClause} WHERE campaign_id = ?`;
    const result = await this.safeQuery('run', query, values);

    return result.changes > 0;
  }

  /** Обновляет теги кампании
   * @param {number} campaignId - ID кампании
   * @param {Array} tags - Массив тегов
   * @param {string} primaryTag - Основной тег
   * @returns {Promise<boolean>} Успешность операции
   */
  static async updateTags(campaignId, tags, primaryTag = null) {
    const query = `
      UPDATE campaign_targeting 
      SET tags = ?, primary_tag = ?
      WHERE campaign_id = ?
    `;

    const result = await this.safeQuery('run', query, [
      JSON.stringify(tags),
      primaryTag,
      campaignId
    ]);

    return result.changes > 0;
  }

  /** Находит кампании по тегам
   * @param {Array} tags - Массив тегов для поиска
   * @param {Object} options - Опции поиска
   * @returns {Promise<Array>} Массив ID кампаний
   */
  static async findCampaignsByTags(tagIds, options = {}) {
    const { includeDetails = false, limit = PAGINATION.MAX_LIMIT } = options;

    const query = `
          WITH campaign_matches AS (
              SELECT 
                  ct.campaign_id,
                  COUNT(DISTINCT ct.tag_id) as matched_tags,
                  ARRAY_AGG(t.name) as tag_names
              FROM campaign_tags ct
              JOIN tags t ON ct.tag_id = t.id
              WHERE ct.tag_id = ANY($1)
              GROUP BY ct.campaign_id
          )
          SELECT 
              c.*,
              cm.matched_tags,
              cm.tag_names,
              ${includeDetails ? `
                  cp.impressions_total,
                  cp.clicks_total,
                  cp.conversions_total
              ` : ''}
          FROM campaign_matches cm
          JOIN campaigns c ON cm.campaign_id = c.id
          ${includeDetails ? 'LEFT JOIN campaign_performance cp ON c.id = cp.campaign_id' : ''}
          WHERE c.deleted_at IS NULL
          ORDER BY cm.matched_tags DESC
          LIMIT $2
      `;

    return await this.safeQuery('all', query, [tagIds, limit]);
  }

  /** Находит кампании по геолокации
   * @param {string} location - Локация
   * @returns {Promise<Array>} Массив ID кампаний
   */
  static async findByLocation(location) {
    const query = `
      SELECT campaign_id
      FROM campaign_targeting
      WHERE target_locations::jsonb ? $1
        AND NOT (excluded_locations::jsonb ? $1)
    `;

    const results = await this.safeQuery('all', query, [location]);
    return results.map(row => row.campaign_id);
  }

  /** Находит кампании по демографии
   * @param {Object} demographics - Параметры демографии
   * @returns {Promise<Array>} Массив ID кампаний
   */
  static async findByDemographics(demographics) {
    const { age, gender } = demographics;
    let conditions = [];
    let params = [];
    let paramIndex = 1;

    if (age) {
      conditions.push(`
        (target_age_range->>'min' IS NULL OR (target_age_range->>'min')::int <= $${paramIndex})
        AND (target_age_range->>'max' IS NULL OR (target_age_range->>'max')::int >= $${paramIndex})
      `);
      params.push(age);
      paramIndex++;
    }

    if (gender) {
      conditions.push(`(target_gender = 'all' OR target_gender = $${paramIndex})`);
      params.push(gender);
      paramIndex++;
    }

    const query = `
      SELECT campaign_id
      FROM campaign_targeting
      WHERE ${conditions.join(' AND ')}
    `;

    const results = await this.safeQuery('all', query, params);
    return results.map(row => row.campaign_id);
  }
}

module.exports = CampaignTargetingModel;