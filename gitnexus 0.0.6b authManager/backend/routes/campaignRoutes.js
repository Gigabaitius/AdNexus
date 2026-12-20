/**
 * *project*\backend/routes/campaignRoutes.js
 * Маршруты для работы с кампаниями
 */

const express = require('express');
const router = express.Router();
const campaignController = require('../controllers/campaignController');
const { authMiddleware } = require('../middleware/authMiddleware');
const validate = require('../middleware/validate');
const { 
  campaignCreateSchema, 
  campaignUpdateSchema 
} = require('../validation/campaignSchemas');

// Все маршруты требуют аутентификации
router.use(authMiddleware);
router.use((req, res, next) => {
  if (!req.user || !req.user.id) {
    return res.status(401).json({
      success: false,
      message: 'User authentication required'
    });
  }
  next();
});

router.use(require('./placementRoutes'));

// Основные CRUD операции
router.post('/', validate(campaignCreateSchema), campaignController.createCampaign);
router.get('/', campaignController.getUserCampaigns);
router.get('/stats', campaignController.getUserCampaignStats);
router.get('/check-name', campaignController.checkCampaignName);
// Админский маршрут для получения ВСЕХ кампаний (должен быть перед /:id)
router.get('/all', campaignController.getAllCampaigns);
router.get('/moderation', campaignController.getModerationQueue);
router.get('/:id', campaignController.getCampaign);
router.put('/:id', validate(campaignUpdateSchema), campaignController.updateCampaign);
router.delete('/:id', campaignController.deleteCampaign);

// Управление статусом
router.post('/:id/status', campaignController.updateCampaignStatus);

// Клонирование
router.post('/:id/clone', campaignController.cloneCampaign);

// Таргетинг
router.put('/:id/targeting', campaignController.updateTargeting);
router.post('/suggest-tags', campaignController.suggestTags);
router.post('/estimate-reach', campaignController.estimateReach);

// Аналитика и производительность
router.get('/:id/analytics', campaignController.getCampaignAnalytics);
router.get('/:id/benchmarks', campaignController.getCampaignBenchmarks);
router.get('/:id/recommendations', campaignController.getRecommendations);
router.get('/:id/anomalies', campaignController.detectAnomalies);
router.get('/:id/export', campaignController.exportCampaign);
router.post('/:id/metrics', campaignController.updateMetrics);

// Площадки
router.get('/:id/matching-platforms', campaignController.getMatchingPlatforms);

// Модерация (только для админов/модераторов)
router.post('/:id/moderate', campaignController.moderateCampaign);

// Пакетные операции
router.post('/batch', campaignController.batchOperation);

module.exports = router;