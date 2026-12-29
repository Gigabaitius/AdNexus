const Joi = require('joi');
const { plain, destination } = require('./contentFields');
const { id, review } = require('./bookingReviewSchemas');

const serverTimes = {
  publication_time: Joi.forbidden(), published_at: Joi.forbidden(),
  submitted_at: Joi.forbidden(), reviewed_at: Joi.forbidden()
};

exports.submit = Joi.object({
  ...serverTimes,
  previous_id: id.allow(null),
  creative_version: id,
  publication_url: destination,
  evidence_reference: plain(500),
  note: plain(500).allow('').default('')
}).xor('publication_url', 'evidence_reference');

exports.review = review.keys(serverTimes);
