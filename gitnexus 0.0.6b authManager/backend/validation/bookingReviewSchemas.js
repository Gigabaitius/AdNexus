const Joi = require('joi');
const { plain } = require('./contentFields');

const id = Joi.number().integer().positive().max(2147483647).required();

const review = Joi.object({
  submission_id: id,
  decision: Joi.string().valid('confirmed', 'changes_requested').required(),
  comment: Joi.when('decision', {
    is: 'changes_requested', then: plain(1000).required(), otherwise: plain(1000).allow('').default('')
  })
});

module.exports = { id, review };
