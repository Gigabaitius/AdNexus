const Joi = require('joi');
const { plain } = require('./contentFields');
const { id, review } = require('./bookingReviewSchemas');

const count = Joi.number().strict().integer().min(0).max(2147483647).required();

exports.submit = Joi.object({
  previous_id: id.allow(null),
  publication_id: id,
  impressions: count,
  clicks: count.max(Joi.ref('impressions')).messages({ 'number.max': 'Clicks cannot exceed impressions' }),
  conversions: count.max(Joi.ref('clicks')).messages({ 'number.max': 'Actions cannot exceed clicks' }),
  note: plain(500).allow('').default('')
});

exports.review = review;
