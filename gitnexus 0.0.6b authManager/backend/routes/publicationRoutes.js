const router = require('express').Router({ mergeParams: true });
const validate = require('../middleware/validate');
const { history } = require('../validation/placementSchemas');
const { submit, review } = require('../validation/publicationSchemas');
const publications = require('../services/campaign/publicationService');

router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

router.get('/', validate(history, 'query'), async (req, res) => {
  const result = await publications.list(req.user.id, req.params.bookingId, req.query.page);
  res.json({ success: true, ...result });
});

router.post('/', validate(submit), async (req, res) => {
  const data = await publications.submit(req.user.id, req.params.bookingId, req.body);
  res.status(201).json({ success: true, data });
});

router.post('/review', validate(review), async (req, res) => {
  const data = await publications.review(req.user.id, req.params.bookingId, req.body);
  res.json({ success: true, data });
});

// Links and comments are private to the participants.
router.use((error, req, res, next) => {
  req.body = undefined;
  next(error);
});

module.exports = router;
