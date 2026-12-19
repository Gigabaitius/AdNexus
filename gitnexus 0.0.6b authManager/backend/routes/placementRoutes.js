// Mounted after authentication, before the generic /:id campaign routes.
const router = require('express').Router();
const validate = require('../middleware/validate');
const schema = require('../validation/placementSchemas');
const bookings = require('../services/campaign/bookingService');
const placements = require('../services/campaign/placementService');

router.get('/drafts', async (req, res) => {
  res.json({ success: true, data: await placements.listDrafts(req.user.id) });
});
router.post('/drafts', validate(schema.draft), async (req, res) => {
  res.status(201).json({ success: true, data: await placements.createDraft(req.user.id, req.body) });
});
router.put('/drafts/:draftId', validate(schema.draftId, 'params'), validate(schema.edit), async (req, res) => {
  const data = await placements.editDraft(req.user.id, req.params.draftId, req.body);
  res.json({ success: true, data });
});
router.post('/requests/:requestId/proposals', validate(schema.requestId, 'params'), validate(schema.propose),
  async (req, res) => {
    const data = await bookings.propose(req.user.id, req.params.requestId, req.body);
    res.status(201).json({ success: true, data });
  });
router.post('/requests/:requestId/book', validate(schema.requestId, 'params'), validate(schema.book),
  async (req, res) => {
    const data = await bookings.book(req.user.id, req.params.requestId, req.body.proposal_id);
    res.status(201).json({ success: true, data });
  });
router.post('/requests/:requestId/withdraw', validate(schema.requestId, 'params'), async (req, res) => {
  const data = await placements.withdraw(req.user.id, req.params.requestId);
  res.json({ success: true, data });
});
router.get('/requests', validate(schema.inbox, 'query'), async (req, res) => {
  res.json({ success: true, ...await placements.list(req.user.id, req.query) });
});
router.post('/requests', validate(schema.send), async (req, res) => {
  res.status(201).json({ success: true, data: await placements.send(req.user.id, req.body) });
});
router.post('/requests/:requestId', validate(schema.requestId, 'params'), validate(schema.decision),
  async (req, res) => {
    const data = await placements.decide(req.user.id, req.params.requestId, req.body.status);
    res.json({ success: true, data });
  });

// Keep the private brief out of the global request-body logger on operational errors.
router.use((err, req, res, next) => {
  if (!err.isOperational) return next(err);
  res.status(err.statusCode).json({ success: false, message: err.message });
});

module.exports = router;
