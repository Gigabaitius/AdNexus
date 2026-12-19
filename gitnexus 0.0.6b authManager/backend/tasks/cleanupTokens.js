// backend/tasks/cleanupTokens.js

const RefreshTokenModel = require('../models/user/userRefreshTokenModel');
const logger = require('../utils/logger');

/**
 * Очистка истекших refresh токенов
 * Запускать через cron или setInterval
 */
async function cleanupExpiredTokens() {
  try {
    const deleted = await RefreshTokenModel.cleanupExpired();
    logger.info('Cleanup expired tokens completed', { deleted });
  } catch (error) {
    logger.error('Cleanup tokens failed', { error: error.message });
  }
}

// Запуск каждые 24 часа
if (require.main === module) {
  setInterval(cleanupExpiredTokens, 24 * 60 * 60 * 1000);
  cleanupExpiredTokens(); // Первый запуск сразу
}

module.exports = cleanupExpiredTokens;