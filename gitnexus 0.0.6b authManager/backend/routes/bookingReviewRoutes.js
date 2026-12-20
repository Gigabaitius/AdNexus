const express = require('express');
const validate = require('../middleware/validate');
const { history } = require('../validation/placementSchemas');

module.exports = function bookingReviewRoutes(service, { submit, review }) {
  const router = express.Router({ mergeParams: true });

  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });

  router.get('/', validate(history, 'query'), async (req, res) => {
    const result = await service.list(req.user.id, req.params.bookingId, req.query.page);
    res.json({ success: true, ...result });
  });

  router.post('/', validate(submit), async (req, res) => {
    const data = await service.submit(req.user.id, req.params.bookingId, req.body);
    res.status(201).json({ success: true, data });
  });

  router.post('/review', validate(review), async (req, res) => {
    const data = await service.review(req.user.id, req.params.bookingId, req.body);
    res.json({ success: true, data });
  });

  // Keep private submissions and comments out of the error log.
  router.use((error, req, res, next) => {
    req.body = undefined;
    next(error);
  });

  return router;
};
