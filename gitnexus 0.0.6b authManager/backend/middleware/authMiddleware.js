// *project*/backend/middleware/authMiddleware.js
// Middleware - промежуточные обработчики запросов (аутентификация, логирование, и т.д.)

const jwt = require("jsonwebtoken");
const RefreshTokenModel = require('../models/user/userRefreshTokenModel');

async function authMiddleware(req, res, next) {
  const match = /^Bearer (\S+)$/i.exec(req.get('Authorization') || '');
  let payload;
  try {
    payload = jwt.verify(match?.[1], process.env.SECRET_KEY, { algorithms: ['HS256'] });
  } catch {
    return res.status(401).json({ success: false, error: 'Invalid or expired access token' });
  }
  if (payload.sid && Number.isInteger(payload.id)) {
    req.sessionId = payload.sid;
    req.user = await RefreshTokenModel.sessionUser(payload.id, payload.sid);
  }
  if (!req.user) return res.status(401).json({ success: false, error: 'Session expired' });
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user || !req.user.is_admin) {
    return res.status(403).json({ message: "Access denied: Admins only." });
  }
  next(); // допуск, если admin
}

function requireModerator(req, res, next) {
  if (!req.user || (!req.user.is_moderator && !req.user.is_admin)) {
    return res.status(403).json({ message: "Access denied: Moderators only." });
  }
  next(); // допуск, если moder или admin
}

/**
 * Middleware для проверки ролей пользователя
 * @param {string[]} allowedRoles - Массив разрешенных ролей
 * @returns {Function} Express middleware функция
 */
const requireRole = (allowedRoles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ 
        success: false, 
        message: 'Authentication required' 
      });
    }

    const userRoles = [];
    if (req.user.is_admin) userRoles.push('admin');
    if (req.user.is_moderator) userRoles.push('moderator');
    userRoles.push('user'); // Все авторизованные пользователи имеют роль 'user'

    const hasRequiredRole = allowedRoles.some(role => userRoles.includes(role));

    if (!hasRequiredRole) {
      return res.status(403).json({ 
        success: false, 
        message: 'Insufficient permissions' 
      });
    }

    next();
  };
};

const preventRoleEscalation = (req, res, next) => {
  // Удаляем опасные поля из публичных endpoints
  if (req.body) {
    delete req.body.is_admin;
    delete req.body.is_moderator;
    delete req.body.status;
    delete req.body.email_verified;
  }
  next();
};

// Добавьте этот экспорт в существующий middleware/auth.js
module.exports = {
  authMiddleware, 
  requireAdmin,
  requireModerator,
  requireRole,
  preventRoleEscalation
};

