const Joi = require('joi');
const { plain, destination } = require('./contentFields');
const { id, review } = require('./bookingReviewSchemas');

exports.submit = Joi.object({
  previous_id: id.allow(null),
  creative_version: id,
  publication_url: destination.required(),
  note: plain(500).allow('').default('')
});

exports.review = review;
