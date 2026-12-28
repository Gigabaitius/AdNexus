const router = require('express').Router();
const Joi = require('joi');
const { isIP } = require('node:net');
const { requireRole } = require('../middleware/authMiddleware');
const validate = require('../middleware/validate');
const { plain, destination } = require('../validation/contentFields');
const { draftId } = require('../validation/placementSchemas');
const objects = require('../services/campaign/adObject');

const campaign = validate(draftId, 'params');
const reviewer = requireRole(['admin', 'moderator']);
const number = Joi.number().integer().min(1).max(2147483647);
const link = destination.custom((address, helpers) => {
  const { hostname, port } = new URL(address);
  if (port || isIP(hostname) || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]+$/i.test(hostname)
      || /\.(localhost|local|internal|invalid|test|home|lan)$/i.test(hostname)) {
    return helpers.message({ custom: 'Use a public domain and the final address without redirects' });
  }
  return address;
});
const submission = Joi.object({
  previous_version: number.min(0).required(),
  kind: Joi.string().valid('product', 'service', 'website', 'channel', 'app').required(),
  name: plain(120).required(),
  offer: plain(1000).required(),
  destination: link.required(),
  represented_by: Joi.string().valid('self', 'client').required(),
  principal: plain(150).required(),
  evidence: Joi.when('represented_by', {
    is: 'client', then: plain(2000).required(), otherwise: plain(2000).allow('').default('')
  })
});
const decision = Joi.object({
  version: number.required(),
  review_round: number.default(1),
  decision: Joi.string().valid('approved', 'changes_requested', 'unavailable').required(),
  comment: Joi.when('decision', {
    is: 'approved', then: Joi.string().valid('').default(''), otherwise: plain(500).required()
  }),
  ...Object.fromEntries(['reachable', 'matches', 'authorized'].map(key => [key, Joi.when('decision', {
    is: 'approved', then: Joi.boolean().valid(true).required(), otherwise: Joi.boolean()
  })]))
});

router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
router.post('/:draftId', campaign, validate(submission), async (req, res) => {
  const data = await objects.submit(req.user.id, req.params.draftId, req.body);
  res.status(201).json({ success: true, data });
});
router.get('/pending', reviewer, validate(Joi.object({ page: number.default(1) }), 'query'), async (req, res) => {
  res.json({ success: true, ...await objects.queue(req.user.id, req.query.page) });
});
router.post('/:draftId/review', reviewer, campaign, validate(decision), async (req, res) => {
  res.json({ success: true, data: await objects.decide(req.user.id, req.params.draftId, req.body) });
});
router.use((err, req, res, next) => {
  req.body = {};
  next(err);
});
module.exports = router;
