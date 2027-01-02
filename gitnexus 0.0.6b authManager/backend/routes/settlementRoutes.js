const router = require('express').Router();
const Joi = require('joi');
const { requireRole, requireAdmin } = require('../middleware/authMiddleware');
const validate = require('../middleware/validate');
const { plain } = require('../validation/contentFields');
const { id } = require('../validation/bookingReviewSchemas');
const { history, bookingId, draftId } = require('../validation/placementSchemas');
const settlement = require('../services/campaign/settlement');
const media = require('../services/campaign/creativeMedia');
const reviewFile = require('../validation/creativeSchemas').file.keys({ caseId: id });

const reviewer = requireRole(['admin','moderator']);
const params = validate(bookingId, 'params');
const note = plain(1500).required();
const attention = history.keys({ filter: Joi.string().valid('all','unassigned','overdue').default('all') });
const revision = Joi.number().integer().strict().min(0).max(2147483647);
const transfer = Joi.object({
  case_id: id.strict(), revision: revision.required()
}).prefs({stripUnknown:false});
const statement = Joi.object({
  delivery_basis: Joi.forbidden(), publication_time: Joi.forbidden(), published_at: Joi.forbidden(),
  case_id: id.allow(null), action: Joi.string().valid('open','statement','appeal').required(), note
});
const utcSecond = Joi.string().length(20).custom((value, helpers) => {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString().replace('.000Z','Z') !== value) {
    return helpers.message({ custom: 'Use a valid time in UTC (YYYY-MM-DDTHH:mm:ssZ)' });
  }
  return value;
}).required();
const publicationTime = Joi.object({
  publication_id: id.strict(),
  verified: Joi.boolean().strict().valid(true).required(),
  source: plain(500).required(),
  published_at: utcSecond
}).prefs({stripUnknown:false});
const deliveryBasis = Joi.object({
  method: Joi.string().valid('records','other').required(),
  purpose: Joi.string().valid('delivery','concession','compensation'),
  verified: Joi.boolean().strict().valid(true),
  verified_volume: Joi.number().integer().strict().min(1).max(2147483647),
  source: plain(500).required(),
  intervals: Joi.when('method', { is:'records',
    then:Joi.array().items(Joi.object({from:utcSecond,until:utcSecond}).prefs({stripUnknown:false}))
      .min(1).max(100).required(),
    otherwise:Joi.forbidden() })
}).prefs({stripUnknown:false});
const decision = Joi.object({
  delivery_basis: deliveryBasis, publication_time: publicationTime, published_at: Joi.forbidden(),
  case_id: id, revision: revision.max(Number.MAX_SAFE_INTEGER), note, outcome: Joi.string().valid('fulfilled','partial','failed').required(),
  amount: Joi.number().strict().precision(2).min(0).max(99999999.99).required(),
  fault: Joi.string().valid('none','unknown','publisher','advertiser','both').required()
});

router.use((req,res,next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
const close = Joi.object({draft_version:id.optional().strict()}).prefs({stripUnknown:false});
router.post('/campaigns/:draftId/close', validate(draftId,'params'), validate(close), async (req,res) => {
  const data = await require('../services/campaign/campaignLifecycle').transition(req.user.id,req.params.draftId,
    {action:'close',draft_version:req.body.draft_version});
  res.json({success:true,data});
});
router.get('/attention', requireAdmin, validate(attention,'query'), async (req,res) => {
  res.json({ success:true, ...await settlement.attention(req.user.id,req.query) });
});
router.post('/attention/:bookingId', requireAdmin, params, validate(transfer), async (req,res) => {
  res.json({ success:true, data:await settlement.transfer(req.user.id,req.params.bookingId,req.body) });
});
router.get('/reviews', reviewer, validate(history,'query'), async (req,res) => {
  res.json({ success: true, ...await settlement.queue(req.user.id, req.query.page) });
});
router.get('/reviews/:bookingId', reviewer, params, async (req,res) => {
  res.json({ success: true, data: await settlement.read(req.user.id,req.params.bookingId,true) });
});
router.get('/reviews/:bookingId/:caseId/files/:fileId', reviewer, validate(reviewFile,'params'), async (req,res) => {
  const { bytes, mime } = await media.reviewFile(req.user.id, req.params);
  res.set({ 'Content-Type': mime, 'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'attachment', 'Content-Security-Policy': "default-src 'none'; sandbox" });
  res.send(bytes);
});
router.post('/reviews/:bookingId', reviewer, params, validate(decision), async (req,res) => {
  res.json({ success: true, data: await settlement.rule(req.user.id,req.params.bookingId,req.body) });
});
router.get('/:bookingId', params, async (req,res) => {
  res.json({ success: true, data: await settlement.read(req.user.id,req.params.bookingId) });
});
router.post('/:bookingId', params, validate(statement), async (req,res) => {
  res.status(201).json({ success: true, data: await settlement.submit(req.user.id,req.params.bookingId,req.body) });
});
router.use((error,req,res,next) => {
  req.body = undefined;
  next(error);
});
module.exports = router;
