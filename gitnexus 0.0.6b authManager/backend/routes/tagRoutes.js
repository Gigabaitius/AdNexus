/**
 * @file Маршруты для работы с тегами
 * @module routes/tagRoutes
 */

const express = require('express');
const router = express.Router();
const tagController = require('../controllers/tagController');
const { authMiddleware, requireRole } = require('../middleware/authMiddleware');
const validate = require('../middleware/validate');
const { tagValidation } = require('../validation/tagValidation');

// Публичные маршруты
router.get('/', tagController.getAllTags);
router.get('/popular', tagController.getPopularTags);
router.get('/categories', tagController.getCategories);
router.get('/search', tagController.searchTags);
router.get('/:id', tagController.getTagById);

// Защищенные маршруты (требуется аутентификация)
router.use(authMiddleware);


// Связи между тегами
router.get('/relations', tagController.getRelations);
router.post('/relations', requireRole(['admin']), tagController.createRelation);

// Статистика
router.get('/stats', tagController.getTagStats);

// Создание и управление тегами (только для модераторов и админов)
router.post('/', requireRole(['moderator', 'admin']), validate(tagValidation.createTag), tagController.createTag);
router.put('/:id', requireRole(['moderator', 'admin']), validate(tagValidation.updateTag), tagController.updateTag);
router.delete('/:id', requireRole(['admin']), tagController.deleteTag);



module.exports = router;