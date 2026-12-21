const Joi = require('joi');
const { plain } = require('./contentFields');
const { id, review } = require('./bookingReviewSchemas');

const count = Joi.number().strict().integer().min(0).max(2147483647).required();

exports.submit = Joi.object({
  previous_id: id.allow(null),
  publication_id: id,
  source: plain(200).default('Publisher declaration'),
  proposed_amount: Joi.number().strict().precision(2).positive().max(99999999.99),
  impressions: count,
  clicks: count.max(Joi.ref('impressions')).messages({ 'number.max': 'Clicks cannot exceed impressions' }),
  conversions: count.max(Joi.ref('clicks')).messages({ 'number.max': 'Actions cannot exceed clicks' }),
  note: plain(500).allow('').default('')
});

exports.review = review;
