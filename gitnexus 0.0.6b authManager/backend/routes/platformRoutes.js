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
const dates = require('../validation/placementSchemas');
const platformId = validate(platformValidation.platformId, 'params');

// Публичные маршруты
router.get('/search', validate(platformValidation.searchPlatforms, 'query'), platformController.searchPlatforms);
router.get('/:id/availability', platformId, validate(dates.month, 'query'), platformController.getPlatformAvailability);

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

router.delete('/:id', platformId, platformController.deletePlatform);
router.delete('/:id/draft', platformId, validate(platformValidation.removal), platformController.discardDraft);
router.delete('/:id/retire', platformId, validate(platformValidation.removal), platformController.retirePlatform);

// Управление статусом
router.post('/:id/status',
  validate(platformValidation.updateStatus),
  platformController.updatePlatformStatus
);

// Модерация и верификация
router.post('/:id/submit-moderation', platformController.submitForModeration);
const reviewer = requireRole(['admin', 'moderator']);
router.get('/verification/pending', reviewer, validate(platformValidation.verificationPage, 'query'),
  platformController.verificationQueue);
router.post('/verification/:id', reviewer, platformId, validate(platformValidation.reviewProof),
  platformController.reviewVerification);
router.get('/:id/verify', platformId, platformController.getVerification);
router.post('/:id/verify', platformId, validate(platformValidation.verify), platformController.initiateVerification);
router.post('/:id/verify/check', platformId, validate(platformValidation.checkProof), platformController.checkVerification);

// Do not include proof codes in request-body logs.
router.use(['/verification/:id', '/:id/verify', '/:id/verify/check'], (err, req, res, next) => {
  if (req.body) delete req.body.code;
  if (!err.isOperational) return next(err);
  res.status(err.statusCode).json({ success: false, message: err.message });
});

// Дополнительные операции
router.post('/:id/clone', platformController.clonePlatform);
router.get('/:id/stats', platformController.getPlatformStats);
router.get('/:id/export', platformController.exportPlatform);
router.put('/:id/pricing', platformId, validate(platformValidation.updatePricing), platformController.updatePlatformPricing);
router.put('/:id/availability', platformId, validate(dates.block), platformController.blockDay);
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