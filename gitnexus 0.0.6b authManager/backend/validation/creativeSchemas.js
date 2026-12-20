const Joi = require('joi');
const { bookingId } = require('./placementSchemas');
const { plain, destination } = require('./contentFields');

const revision = Joi.number().integer().min(0).max(2147483647).required();
const onSubmit = field => Joi.when('action', {
  is: 'submit', then: field.required(), otherwise: field.allow('').default('')
});

exports.save = Joi.object({
  revision,
  action: Joi.string().valid('draft', 'submit').required(),
  headline: plain(120).required(),
  body: onSubmit(plain(2000)),
  cta: onSubmit(plain(40)),
  landing_url: onSubmit(destination),
  media: Joi.string().valid('keep', 'replace', 'remove').default('keep')
});
exports.review = Joi.object({
  revision,
  decision: Joi.string().valid('approved', 'changes_requested').required(),
  comment: Joi.when('decision', {
    is: 'changes_requested', then: plain(1000).required(), otherwise: plain(1000).allow('').default('')
  })
});
exports.file = bookingId.keys({ fileId: Joi.number().integer().positive().max(2147483647).required() });
