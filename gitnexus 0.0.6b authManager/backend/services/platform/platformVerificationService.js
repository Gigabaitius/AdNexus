/**
 * @file Сервис верификации площадок
 * @module services/platform/platformVerificationService
 */

const PlatformVerificationModel = require('../../models/platform/platformVerificationModel');
const PlatformModel = require('../../models/platform/platformModel');
const { BusinessError, NotFoundError } = require('../../utils/errors');
const logger = require('../../utils/logger');

class PlatformVerificationService {
  /**
   * Инициирует процесс верификации
   * @param {number} platformId - ID площадки
   * @param {string} method - Метод верификации
   * @returns {Promise<Object>} Данные для верификации
   */
  static async initiateVerification(platformId, method) {
    const platform = await PlatformModel.findById(platformId);
    
    if (!platform) {
      throw new NotFoundError('Platform not found');
    }

    if (platform.status === 'draft') {
      throw new BusinessError('Platform must be published before verification');
    }

    const validMethods = Object.values(PlatformVerificationModel.VERIFICATION_METHODS);
    if (!validMethods.includes(method)) {
      throw new BusinessError('Invalid verification method');
    }

    // Генерируем код верификации
    const verificationCode = await PlatformVerificationModel.generateVerificationCode(
      platformId,
      method
    );

    // Обновляем статус
    await PlatformVerificationModel.updateStatus(platformId, 'pending', {
      method,
      initiated_at: new Date().toISOString()
    });

    logger.info('Verification initiated', {
      platformId,
      method
    });

    // Возвращаем инструкции в зависимости от метода
    return this.getVerificationInstructions(method, verificationCode, platform);
  }

  /**
   * Проверяет верификацию
   * @param {number} platformId - ID площадки
   * @param {string} method - Метод верификации
   * @param {Object} verificationData - Данные для проверки
   * @returns {Promise<Object>} Результат верификации
   */
  static async verifyPlatform(platformId, method, verificationData) {
    const platform = await PlatformModel.findById(platformId);
    
    if (!platform) {
      throw new NotFoundError('Platform not found');
    }

    let verified = false;
    let failureReason = null;

    switch (method) {
      case PlatformVerificationModel.VERIFICATION_METHODS.META_TAG:
        verified = await this.verifyMetaTag(platform.url, verificationData.code);
        if (!verified) failureReason = 'Meta tag not found on website';
        break;

      case PlatformVerificationModel.VERIFICATION_METHODS.DNS_RECORD:
        verified = await this.verifyDnsRecord(platform.url, verificationData.code);
        if (!verified) failureReason = 'DNS record not found';
        break;

      case PlatformVerificationModel.VERIFICATION_METHODS.FILE_UPLOAD:
        verified = await this.verifyFileUpload(platform.url, verificationData.code);
        if (!verified) failureReason = 'Verification file not found';
        break;

      case PlatformVerificationModel.VERIFICATION_METHODS.OAUTH:
        verified = await this.verifyOAuth(platform.type, verificationData);
        if (!verified) failureReason = 'OAuth verification failed';
        break;

      default:
        throw new BusinessError('Invalid verification method');
    }

    // Обновляем статус верификации
    if (verified) {
      await PlatformVerificationModel.updateStatus(platformId, 'verified', {
        method,
        verified_at: new Date().toISOString()
      });

      // Обновляем уровень верификации
      await PlatformVerificationModel.verifyOwnership(platformId, true);
      const newLevel = await PlatformVerificationModel.updateVerificationLevel(platformId);

      logger.info('Platform verified successfully', {
        platformId,
        method,
        level: newLevel
      });

      return {
        verified: true,
        method,
        level: newLevel,
        message: 'Platform verified successfully'
      };
    } else {
      await PlatformVerificationModel.updateStatus(platformId, 'failed', {
        method,
        reason: failureReason
      });

      logger.warn('Platform verification failed', {
        platformId,
        method,
        reason: failureReason
      });

      return {
        verified: false,
        method,
        reason: failureReason,
        message: 'Verification failed'
      };
    }
  }

  /**
   * Проверяет аналитику площадки
   * @param {number} platformId - ID площадки
   * @param {Object} analyticsData - Данные аналитики
   * @returns {Promise<boolean>} Результат проверки
   */
  static async verifyAnalytics(platformId, analyticsData) {
    const platform = await PlatformModel.findById(platformId);
    
    if (!platform) {
      throw new NotFoundError('Platform not found');
    }

    // Проверяем соответствие данных
    const audience = await PlatformAudienceModel.findByPlatformId(platformId);
    
    if (!audience) {
      throw new BusinessError('Platform audience data not found');
    }

    // Допустимая погрешность 20%
    const tolerance = 0.2;
    const reportedSize = audience.audience_size;
    const actualSize = analyticsData.audience_size;
    
    const difference = Math.abs(reportedSize - actualSize) / reportedSize;
    
    if (difference > tolerance) {
      return false;
    }

    // Обновляем верификацию аналитики
    await PlatformVerificationModel.update(platformId, {
      analytics_verified: true,
      verification_data: {
        ...audience.verification_data,
        analytics: {
          verified_at: new Date().toISOString(),
          actual_size: actualSize,
          reported_size: reportedSize
        }
      }
    });

    await PlatformVerificationModel.updateVerificationLevel(platformId);

    return true;
  }

  /**
   * Получает инструкции для верификации
   * @private
   * @param {string} method - Метод верификации
   * @param {string} code - Код верификации
   * @param {Object} platform - Данные площадки
   * @returns {Object} Инструкции
   */
  static getVerificationInstructions(method, code, platform) {
    const instructions = {
      method,
      code,
      expires_in: '24 hours'
    };

    switch (method) {
      case PlatformVerificationModel.VERIFICATION_METHODS.META_TAG:
        instructions.steps = [
          'Add the following meta tag to your website\'s <head> section:',
          `<meta name="adnexus-verification" content="${code}" />`,
          'Make sure the tag is accessible without authentication',
          'Click "Verify" once the tag is added'
        ];
        break;

      case PlatformVerificationModel.VERIFICATION_METHODS.DNS_RECORD:
        instructions.steps = [
          'Add a TXT record to your domain\'s DNS settings:',
          `Name: _adnexus`,
          `Value: ${code}`,
          'DNS changes may take up to 48 hours to propagate',
          'Click "Verify" once the record is added'
        ];
        break;

      case PlatformVerificationModel.VERIFICATION_METHODS.FILE_UPLOAD:
        instructions.steps = [
          'Create a file with the following name and content:',
          `Filename: adnexus-verification.txt`,
          `Content: ${code}`,
          `Upload it to: ${platform.url}/adnexus-verification.txt`,
          'Make sure the file is publicly accessible',
          'Click "Verify" once the file is uploaded'
        ];
        break;

      case PlatformVerificationModel.VERIFICATION_METHODS.OAUTH:
        instructions.steps = [
          `Click the "Connect with ${platform.type}" button`,
          'Authorize AdNexus to access your account',
          'Select the correct page/channel/profile',
          'Verification will be completed automatically'
        ];
        instructions.oauth_url = `/api/platforms/${platform.id}/verify/oauth/${platform.type}`;
        break;
    }

    return instructions;
  }

  /**
   * Проверяет мета-тег на сайте
   * @private
   * @param {string} url - URL сайта
   * @param {string} code - Код верификации
   * @returns {Promise<boolean>} Найден ли тег
   */
  static async verifyMetaTag(url, code) {
    // В реальном приложении здесь был бы HTTP запрос и парсинг HTML
    // Сейчас возвращаем заглушку
    logger.info('Checking meta tag', { url, code });
    return true; // Заглушка
  }

  /**
   * Проверяет DNS запись
   * @private
   * @param {string} url - URL сайта
   * @param {string} code - Код верификации
   * @returns {Promise<boolean>} Найдена ли запись
   */
  static async verifyDnsRecord(url, code) {
    // В реальном приложении здесь была бы проверка DNS
    logger.info('Checking DNS record', { url, code });
    return true; // Заглушка
  }

  /**
   * Проверяет файл верификации
   * @private
   * @param {string} url - URL сайта
   * @param {string} code - Код верификации
   * @returns {Promise<boolean>} Найден ли файл
   */
  static async verifyFileUpload(url, code) {
    // В реальном приложении здесь был бы HTTP запрос
    logger.info('Checking verification file', { url, code });
    return true; // Заглушка
  }

  /**
   * Проверяет через OAuth
   * @private
   * @param {string} platformType - Тип площадки
   * @param {Object} oauthData - Данные OAuth
   * @returns {Promise<boolean>} Успешность верификации
   */
  static async verifyOAuth(platformType, oauthData) {
    // В реальном приложении здесь была бы интеграция с OAuth провайдерами
    logger.info('OAuth verification', { platformType });
    return true; // Заглушка
  }

  /**
   * Проверяет истекающие верификации
   * @returns {Promise<Array>} Список площадок с истекающей верификацией
   */
  static async checkExpiringVerifications() {
    return await PlatformVerificationModel.findExpiringVerifications(30);
  }

  /**
   * Обновляет истекшие верификации
   * @returns {Promise<number>} Количество обновленных записей
   */
  static async updateExpiredVerifications() {
    return await PlatformVerificationModel.checkExpiredVerifications();
  }
}

module.exports = PlatformVerificationService;