const Joi = require('joi');
const { campaignCreateSchema } = require('./campaignSchemas');
const { formats } = require('../models/platform/publicOffer');

const id = Joi.number().integer().positive().max(2147483647).required();
const money = Joi.number().strict().positive().precision(2).max(99999999.99);
const currency = Joi.string().valid('USD', 'EUR', 'GBP', 'RUB').required();
const date = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).custom((value, helpers) => {
  const day = new Date(value + 'T00:00:00Z');
  return Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value
    ? helpers.error('any.invalid') : value;
}).required();

exports.draft = Joi.object({
  title: campaignCreateSchema.extract('title'),
  description: campaignCreateSchema.extract('description'),
  objective: campaignCreateSchema.extract('objective'),
  budget_total: campaignCreateSchema.extract('budget_total').strict(),
  currency,
  start_date: date,
  end_date: date
}).custom((draft, helpers) => {
  if (draft.start_date < new Date().toISOString().slice(0, 10)) {
    return helpers.message({ custom: 'Start date must be today or later (UTC)' });
  }
  if (draft.end_date <= draft.start_date) {
    return helpers.message({ custom: 'End date must be after the start date' });
  }
  return draft;
});

exports.draftId = Joi.object({ draftId: id });
exports.edit = exports.draft.keys({ draft_version: id });
exports.send = Joi.object({
  draft_version: id.optional().default(1),
  campaignId: id,
  platforms: Joi.array().items(Joi.object({
    id,
    format: Joi.string().valid(...formats).required(),
    model: Joi.string().valid('cpm', 'cpc', 'cpa', 'flat_rate', 'hybrid').required(),
    rate: money.required(),
    period: Joi.string().valid('daily', 'weekly', 'monthly').allow(null),
    metric: Joi.string().valid('cpm', 'cpc', 'cpa').allow(null),
    metricRate: money.allow(null),
    currency
  })).min(1).max(20).unique('id').required(),
  message: Joi.string().trim().max(1000).allow('').default('')
});

exports.requestId = Joi.object({ requestId: id });
exports.propose = Joi.object({
  previous_id: id.allow(null),
  start_date: date,
  end_date: date,
  volume: id.optional(),
  agreed_price: money
});
exports.book = Joi.object({ proposal_id: id });
exports.month = Joi.object({ month: Joi.string().pattern(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/) });
exports.block = Joi.object({ day: date, blocked: Joi.boolean().strict().required() });
exports.decision = Joi.object({ status: Joi.string().valid('accepted', 'declined').required() });
exports.inbox = Joi.object({
  box: Joi.string().valid('incoming', 'sent').required(),
  page: Joi.number().integer().min(1).max(1000000).default(1)
});
