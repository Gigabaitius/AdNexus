/**
 * @file Модель для работы с креативами кампаний (PostgreSQL версия)
 * @module models/campaign/campaignCreativeModel
 * @requires models/BaseModel
 */

const BaseModel = require('../baseModel');
const { MODEL_LIMITS } = require('../../constants');

class CampaignCreativeModel extends BaseModel {
  static tableName = 'campaign_creatives';

  /** Создает запись креативов для кампании
   * @param {number} campaignId - ID кампании
   * @param {Object} creativeData - Данные креативов
   * @returns {Promise<boolean>} Успешность операции
   */
  static async create(campaignId, creativeData = {}) {
    const {
      creative_assets = '[]',
      creative_rotation = 'even',
      landing_url = null,
      utm_parameters = '{}',
      deep_links = '{}',
      ab_testing_enabled = false,
      ab_variants = '[]',
      ad_formats = '[]',
      video_settings = '{}'
    } = creativeData;

    const query = `
    INSERT INTO campaign_creatives (
      campaign_id, creative_assets, creative_rotation,
      landing_url, utm_parameters, deep_links,
      ab_testing_enabled, ab_variants,
      ad_formats, video_settings
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
    ON CONFLICT (campaign_id) DO NOTHING
    RETURNING campaign_id
  `;

    try {
      const result = await this.safeQuery('get', query, [
        campaignId, creative_assets, creative_rotation,
        landing_url, utm_parameters, deep_links,
        ab_testing_enabled, ab_variants,
        ad_formats, video_settings
      ]);
      return !!result;
    } catch (error) {
      if (error.code === '23505') { // unique_violation
        return false;
      }
      throw error;
    }
  }

  /** Находит креативы по ID кампании
   * @param {number} campaignId - ID кампании
   * @returns {Promise<Object|null>} Данные креативов
   */
  static async findByCampaignId(campaignId) {
    const query = `SELECT * FROM campaign_creatives WHERE campaign_id = $1`;
    return await this.safeQuery('get', query, [campaignId]);
  }

  /** Обновляет креативы кампании
   * @param {number} campaignId - ID кампании
   * @param {Object} updates - Обновляемые поля
   * @returns {Promise<boolean>} Успешность операции
   */
  static async update(campaignId, updates) {
    const allowedFields = [
      'creative_assets', 'creative_rotation',
      'landing_url', 'utm_parameters', 'deep_links',
      'ab_testing_enabled', 'ab_variants',
      'ab_winner_variant', 'ab_confidence_level', 'ab_test_end_date',
      'ad_formats', 'video_settings'
    ];

    const fieldsToUpdate = Object.keys(updates)
      .filter(key => allowedFields.includes(key));

    if (fieldsToUpdate.length === 0) {
      return false;
    }

    const setClause = fieldsToUpdate.map((field, index) => `${field} = $${index + 1}`).join(', ');
    const values = fieldsToUpdate.map(field => updates[field]);
    values.push(campaignId);

    const query = `
      UPDATE campaign_creatives 
      SET ${setClause}, updated_at = CURRENT_TIMESTAMP
      WHERE campaign_id = $${values.length}
    `;
    const result = await this.safeQuery('run', query, values);

    return result.changes > 0;
  }


  /** Добавляет креатив к кампании
   * @param {number} campaignId - ID кампании
   * @param {Object} creative - Данные креатива
   * @returns {Promise<boolean>} Успешность операции
   */
  static async addCreative(campaignId, creative) {
    const current = await this.findByCampaignId(campaignId);
    if (!current) return false;

    let assets = [];

    try {
      // Безопасный парсинг существующих креативов
      if (current.creative_assets) {
        console.log('Current creative_assets type:', typeof current.creative_assets);
        console.log('Current creative_assets value:', current.creative_assets);
        if (typeof current.creative_assets === 'string' && current.creative_assets.trim() !== '') {
          const parsed = JSON.parse(current.creative_assets);
          if (Array.isArray(parsed)) {
            assets = parsed;
          }
        }
      }
    } catch (error) {
      console.error('Failed to parse existing creative_assets:', error);
      console.error('Raw value:', current.creative_assets);
      assets = [];
    }

    if (assets.length >= MODEL_LIMITS.CAMPAIGN.CREATIVES_MAX) {
      throw new Error(`Maximum ${MODEL_LIMITS.CAMPAIGN.CREATIVES_MAX} creatives allowed`);
    }

    assets.push(creative);
    
    // Сохраняем как JSON строку
    const updatedAssets = JSON.stringify(assets);
    console.log('Saving creative_assets:', updatedAssets);

    return await this.update(campaignId, {
      creative_assets: updatedAssets
    });
  }

  /** Устанавливает победителя A/B теста
   * @param {number} campaignId - ID кампании
   * @param {string} variantId - ID варианта-победителя
   * @param {number} confidence - Уровень доверия
   * @returns {Promise<boolean>} Успешность операции
   */
  static async setAbTestWinner(campaignId, variantId, confidence) {
    const query = `
      UPDATE campaign_creatives
      SET ab_winner_variant = $1,
          ab_confidence_level = $2,
          ab_test_end_date = CURRENT_DATE,
          updated_at = CURRENT_TIMESTAMP
      WHERE campaign_id = $3
    `;

    const result = await this.safeQuery('run', query, [variantId, confidence, campaignId]);
    return result.changes > 0;
  }

  /** Находит активные A/B тесты
   * @returns {Promise<Array>} Массив кампаний с активными тестами
   */
  static async findActiveAbTests() {
    const query = `
      SELECT campaign_id, ab_variants, ab_test_end_date
      FROM campaign_creatives
      WHERE ab_testing_enabled = TRUE
        AND ab_winner_variant IS NULL
        AND (ab_test_end_date IS NULL OR ab_test_end_date > CURRENT_DATE)
    `;

    return await this.safeQuery('all', query);
  }
}

module.exports = CampaignCreativeModel;