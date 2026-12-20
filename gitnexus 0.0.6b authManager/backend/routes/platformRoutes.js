/**
 * @file Маршруты для работы с площадками
 * @module routes/platformRoutes
 */

const express = require('express');
const router = express.Router();
const platformController = require('../controllers/platformController');
const { authMiddleware, requireRole } = require('../middleware/authMiddleware');
const validate = require('../middleware/validate');
const platformValidation = require('../validation/platformValidation');

// Публичные маршруты
router.get('/search', validate(platformValidation.searchPlatforms, 'query'), platformController.searchPlatforms);
router.get('/:id/availability', platformController.getPlatformAvailability);

// Защищенные маршруты (требуется аутентификация)
router.use(authMiddleware);

// CRUD операции
router.post('/', 
  validate(platformValidation.createPlatform), 
  platformController.createPlatform
);

router.get('/', platformController.getUserPlatforms);
router.get('/statistics', platformController.getUserPlatformStatistics);
router.get('/all', requireRole(['admin', 'moderator']), platformController.getAllPlatforms);
router.get('/:id', platformController.getPlatform);

router.put('/:id',
  validate(platformValidation.updatePlatform),
  platformController.updatePlatform
);

router.delete('/:id', platformController.deletePlatform);

// Управление статусом
router.post('/:id/status',
  validate(platformValidation.updateStatus),
  platformController.updatePlatformStatus
);

// Модерация и верификация
router.post('/:id/submit-moderation', platformController.submitForModeration);
router.post('/:id/verify',
  validate(platformValidation.verify),
  platformController.initiateVerification
);
router.post('/:id/verify/check', platformController.checkVerification);

// Дополнительные операции
router.post('/:id/clone', platformController.clonePlatform);
router.get('/:id/stats', platformController.getPlatformStats);
router.get('/:id/export', platformController.exportPlatform);
router.put('/:id/pricing', platformController.updatePlatformPricing);
router.get('/:id/compliance', platformController.checkCompliance);

// Жалобы
router.post('/:id/report',
  validate(platformValidation.report),
  platformController.reportPlatform
);

// Маршруты для модераторов
router.get('/moderation/pending', 
  requireRole(['admin', 'moderator']),
  platformController.getPlatformsForModeration
);

router.post('/moderation/:id',
  requireRole(['admin', 'moderator']),
  validate(platformValidation.moderate),
  platformController.moderatePlatform
);

router.get('/moderation/report',
  requireRole(['admin', 'moderator']),
  platformController.getModerationReport
);

module.exports = router;