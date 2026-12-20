const router = require('express').Router();
const Joi = require('joi');
const { authMiddleware } = require('../middleware/authMiddleware');
const validate = require('../middleware/validate');
const inbox = require('../services/notification/notificationService');

router.use(authMiddleware);
const query = Joi.object({ page: Joi.number().integer().min(1).max(1000000).default(1) });
const params = Joi.object({ id: Joi.number().integer().positive().max(2147483647).required() });

router.get('/', validate(query, 'query'), async (req, res) => {
  res.json({ success: true, ...await inbox.list(req.user.id, req.query.page) });
});
router.get('/count', async (req, res) => {
  res.json({ success: true, ...await inbox.counts(req.user.id) });
});
router.post('/read-all', async (req, res) => {
  res.json({ success: true, ...await inbox.readAll(req.user.id) });
});
router.post('/:id/read', validate(params, 'params'), async (req, res) => {
  res.json({ success: true, ...await inbox.markRead(req.user.id, req.params.id) });
});
module.exports = router;
