const router = require('express').Router();
const Joi = require('joi');
const { isIP } = require('node:net');
const { requireRole } = require('../middleware/authMiddleware');
const validate = require('../middleware/validate');
const { plain, destination } = require('../validation/contentFields');
const { draftId } = require('../validation/placementSchemas');
const objects = require('../services/campaign/adObject');

const domain = require('../services/campaign/adDomain');
const reports = require('../services/campaign/adReports');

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
    is: 'approved', then: Joi.boolean().strict().valid(true).required(), otherwise: Joi.boolean()
  })]))
});

router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
const page = validate(Joi.object({ page: number.default(1) }), 'query');
const reportId = validate(Joi.object({ id: number.required() }), 'params');
const opened = Joi.object({ version: number.required(), review_round: number.required() });
const report = Joi.object({
  version: number.required(), reason: Joi.string().valid('changed_offer','redirect').required()
}).prefs({stripUnknown:false});
const resolution = Joi.object({
  decision: Joi.string().valid('cleared','changed_offer','redirect').required(),
  checked: Joi.boolean().strict().valid(true).required()
}).prefs({stripUnknown:false});

router.get('/reports', reviewer, page, async (req,res) => {
  res.json({ success:true, ...await reports.queue(req.user.id, req.query.page) });
});
router.post('/reports/:id', reportId, validate(report), async (req,res) => {
  const data = await reports.report(req.user.id,req.params.id,req.body);
  res.status(201).json({success:true,data});
});
router.post('/reports/:id/resolve', reviewer, reportId, validate(resolution), async (req,res) => {
  res.json({success:true,data:await reports.resolve(req.user.id, req.params.id, req.body)});
});
const versioned = Joi.object({ version: number.required() }).prefs({ stripUnknown: false });
const challenge = versioned.keys({ challenge_id: Joi.string().guid().required() });
router.get('/:draftId/domain', campaign, validate(versioned, 'query'), async (req, res) => {
  res.json({ success: true, data: await domain.status(req.user.id, req.params.draftId, req.query.version) });
});
router.post('/:draftId/domain', campaign, validate(versioned), async (req, res) => {
  res.json({ success: true, data: await domain.issue(req.user.id, req.params.draftId, req.body.version) });
});
router.post('/:draftId/domain/check', campaign, validate(challenge), async (req, res) => {
  res.json({ success: true, data: await domain.check(req.user.id, req.params.draftId, req.body) });
});
router.post('/:draftId/evidence', reviewer, campaign, validate(opened), async (req,res) => {
  res.json({success:true,data:await objects.evidence(req.user.id, req.params.draftId, req.body)});
});
router.post('/:draftId', campaign, validate(submission), async (req, res) => {
  const data = await objects.submit(req.user.id, req.params.draftId, req.body);
  res.status(201).json({ success: true, data });
});
router.get('/pending', reviewer, page, async (req, res) => {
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
