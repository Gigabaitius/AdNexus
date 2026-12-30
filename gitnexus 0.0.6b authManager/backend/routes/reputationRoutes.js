const router = require('express').Router();
const Joi = require('joi');
const { requireRole } = require('../middleware/authMiddleware');
const validate = require('../middleware/validate');
const { plain } = require('../validation/contentFields');
const { id } = require('../validation/bookingReviewSchemas');
const { history, bookingId } = require('../validation/placementSchemas');
const reputation = require('../services/campaign/reputation');
const reliability = require('../services/campaign/reliability');

const reviewer = requireRole(['admin','moderator']);
const params = validate(bookingId,'params');
const feedbackId = validate(Joi.object({id}),'params');
const text = plain(500).required();
const stars = Joi.number().strict().integer().min(1).max(5);
const feedback = Joi.object({score:stars.required(),owner_score:stars,body:text});
const action = (...choices) => validate(Joi.object({
  revision:id, reason:text, action:Joi.string().valid(...choices).required()
}));

router.use((req,res,next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
const filters = Joi.object({
  role:Joi.string().valid('advertiser','publisher'), id:id.optional(), before:id.optional()
}).oxor('id','before').prefs({stripUnknown:false});
router.get('/history', validate(filters,'query'), async (req,res) => {
  res.json({success:true,...await reliability.history(req.user.id,req.query)});
});
router.get('/reviews', reviewer, validate(history,'query'), async (req,res) => {
  res.json({success:true,...await reputation.queue(req.user.id,req.query.page)});
});
router.post('/reviews/:id', reviewer, feedbackId, action('hidden','approved'), async (req,res) => {
  res.json({success:true,data:await reputation.act(req.user.id,req.params.id,req.body,true)});
});
router.post('/feedback/:id', feedbackId, action('reported','appeal'), async (req,res) => {
  res.json({success:true,data:await reputation.act(req.user.id,req.params.id,req.body)});
});
router.get('/:bookingId', params, async (req,res) => {
  res.json({success:true,data:await reputation.read(req.user.id,req.params.bookingId)});
});
router.post('/:bookingId', params, validate(feedback), async (req,res) => {
  res.status(201).json({success:true,data:await reputation.submit(req.user.id,req.params.bookingId,req.body)});
});
router.use((error,req,res,next) => {
  req.body = undefined;
  next(error);
});
module.exports = router;
