const router = require('express').Router();
const Joi = require('joi');
const { requireRole } = require('../middleware/authMiddleware');
const validate = require('../middleware/validate');
const { plain, destination } = require('../validation/contentFields');
const { id } = require('../validation/bookingReviewSchemas');
const { history, bookingId } = require('../validation/placementSchemas');
const execution = require('../services/campaign/execution');

const reviewer = requireRole(['admin', 'moderator']);
const params = validate(bookingId, 'params');
const page = validate(history, 'query');
const body = validate(Joi.object({
  previous_id: id.allow(null), publication_id: id.allow(null),
  start_date: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).required(),
  kind: Joi.string().valid('checked','unreachable','issue','reply','resolved','escalated','assessment',
    'removed','republished','live_again').required(),
  replacement_url: Joi.when('kind', {is:'republished',then:destination,otherwise:Joi.forbidden()}),
  created_at: Joi.forbidden(), observation: Joi.forbidden(),
  note: plain(1000).required()
}));

router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
router.get('/reviews', reviewer, page, async (req, res) => {
  res.json({ success: true, ...await execution.queue(req.user.id, req.query.page) });
});
function endpoints(path, independent) {
  router.get(path, params, page, async (req, res) => {
    res.json({ success: true, ...await execution.read(req.user.id, req.params.bookingId, req.query.page, independent) });
  });
  router.post(path, params, body, async (req, res) => {
    const data = await execution.post(req.user.id, req.params.bookingId, req.body, independent);
    res.status(201).json({ success: true, data });
  });
}
router.use('/reviews/:bookingId', reviewer);
endpoints('/reviews/:bookingId', true);
endpoints('/:bookingId', false);
router.use((error, req, res, next) => {
  req.body = undefined;
  next(error);
});
module.exports = router;
