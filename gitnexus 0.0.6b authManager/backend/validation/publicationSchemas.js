const Joi = require('joi');
const { plain, destination } = require('./contentFields');

const id = Joi.number().integer().positive().max(2147483647).required();

exports.submit = Joi.object({
  previous_id: id.allow(null),
  creative_version: id,
  publication_url: destination.required(),
  note: plain(500).allow('').default('')
});

exports.review = Joi.object({
  submission_id: id,
  decision: Joi.string().valid('confirmed', 'changes_requested').required(),
  comment: Joi.when('decision', {
    is: 'changes_requested', then: plain(1000).required(), otherwise: plain(1000).allow('').default('')
  })
});
