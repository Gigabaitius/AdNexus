// backend/utils/clientInfo.js

const UAParser = require('ua-parser-js'); // npm install ua-parser-js


/**
 * Извлекает информацию о клиенте из запроса
 * @param {Object} req - Express request
 * @returns {Object} Client information
 */
function extractClientInfo(req) {
  // 🎓 Базовая информация
  const ipAddress = getClientIp(req);
  const userAgent = req.headers['user-agent'] || 'Unknown';
  
  // 🎓 Парсинг User-Agent для читаемой информации
  const parser = new UAParser(userAgent);
  const ua = parser.getResult();
  
  const clientInfo = {
    // 🔒 Технические данные (необходимы для безопасности)
    ipAddress,
    userAgent,
    device: { // 📱 Информация об устройстве (для отображения активных сессий)
      browser: `${ua.browser.name || 'Unknown'} ${ua.browser.version || ''}`.trim(),
      os: `${ua.os.name || 'Unknown'} ${ua.os.version || ''}`.trim(),
      device: ua.device.type || 'desktop', // mobile, tablet, desktop
      vendor: ua.device.vendor,
      model: ua.device.model
    },
    // 🔍 Дополнительная информация
    timestamp: new Date(),
    language: req.headers['accept-language']?.split(',')[0] || 'unknown',
  };
  
  return clientInfo;
}

/**
 * Получает реальный IP клиента (с учётом прокси)
 * @param {Object} req - Express request
 * @returns {string} IP address
 */
function getClientIp(req) {
  // Порядок важен! От более надёжных к менее надёжным
  return req.ip || 
         req.headers['x-forwarded-for']?.split(',')[0] || 
         req.headers['x-real-ip'] || 
         req.connection.remoteAddress || 
         'unknown';
}

module.exports = {
  extractClientInfo,
  getClientIp
};