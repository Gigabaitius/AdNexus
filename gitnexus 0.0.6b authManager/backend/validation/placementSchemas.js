const Joi = require('joi');
const { campaignCreateSchema } = require('./campaignSchemas');
const { formats } = require('../models/platform/publicOffer');

const id = Joi.number().integer().positive().max(2147483647).required();
const money = Joi.number().strict().positive().precision(2).max(99999999.99);
const currency = Joi.string().valid('USD', 'EUR', 'GBP', 'RUB').required();
const date = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).custom((value, helpers) => {
  const day = new Date(value + 'T00:00:00Z');
  return value.startsWith('0000') || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value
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
exports.campaignList = Joi.object({ archived: Joi.boolean().default(false) });
exports.lifecycle = Joi.object({
  action: Joi.string().valid('pause','resume','finish','cancel','archive','restore').required(),
  draft_version: id.strict()
}).prefs({stripUnknown:false});
exports.replacementId = Joi.object({ draftId:id, requestId:id });
exports.replacementPage = Joi.object({ before:id.optional() }).prefs({stripUnknown:false});
exports.replacementDecision = Joi.object({
  action:Joi.string().valid('send','finish').required(),
  confirmed:Joi.boolean().strict().valid(true).required(),
  // The full returned preview is compared against a newly derived one.
  choice:Joi.when('action',{is:'send',then:Joi.object({id:id.strict()}).unknown(true).required(),
    otherwise:Joi.forbidden()})
}).prefs({stripUnknown:false});
exports.availability = Joi.object({
  platforms: Joi.array().items(id).min(1).max(20).unique().required(),
  draft_version: id.optional()
});
exports.edit = exports.draft.keys({ draft_version: id });
const selectionRevision = Joi.number().integer().min(0).max(2147483647).strict();
exports.selection = Joi.object({
  revision: selectionRevision.required(),
  add: Joi.array().min(1).max(20).unique('id').items(Joi.object({
    id: id.strict(), platform_version: id.strict(), format: Joi.string().valid(...formats).required()
  }).prefs({stripUnknown:false})),
  remove: id.strict().optional()
}).xor('add','remove').prefs({stripUnknown:false});
exports.createDraft = exports.draft.keys({ selection: exports.selection.extract('add') });
exports.send = Joi.object({
  selection_revision: selectionRevision,
  object_version: id,
  draft_version: id.optional().default(1),
  campaignId: id,
  platforms: Joi.array().items(Joi.object({
    id,
    platform_version: id.optional().default(1),
    format: Joi.string().valid(...formats).required(),
    model: Joi.string().valid('cpm', 'cpc', 'cpa', 'flat_rate', 'hybrid').required(),
    rate: money.required(),
    minimum_budget: money.allow(0, null),
    period: Joi.string().valid('daily', 'weekly', 'monthly').allow(null),
    metric: Joi.string().valid('cpm', 'cpc', 'cpa').allow(null),
    metricRate: money.allow(null),
    currency
  })).min(1).max(20).unique('id').required(),
  message: Joi.string().trim().max(1000).allow('').default('')
});

const page = Joi.number().integer().min(1).max(1000000).default(1);
exports.history = Joi.object({ page });
exports.results = Joi.object({
  page,
  from: date.optional(),
  to: date.optional(),
  format: Joi.string().valid(...formats),
  sort: Joi.string().valid('impressions', 'clicks', 'conversions', 'ctr', 'conversion_rate').default('impressions')
}).custom((query, helpers) => query.from && query.to && query.from > query.to
  ? helpers.message({ custom: 'End date cannot precede start date' }) : query);

exports.tasks = Joi.object({
  page,
  role: Joi.string().valid('advertiser', 'publisher'),
  stage: Joi.string().valid('request', 'terms', 'change', 'creative', 'publication', 'report', 'settlement')
});

exports.bookingList = Joi.object({
  page, id: id.optional(),
  role: Joi.string().valid('advertiser', 'publisher'),
  report: Joi.string().valid('unavailable', 'awaiting_publication', 'awaiting_end', 'disputed', 'ready', 'submitted', 'changes_requested', 'confirmed'),
  publication: Joi.string().valid('unavailable', 'paused', 'closed', 'awaiting_ad', 'scheduled',
    'ready', 'submitted', 'changes_requested', 'confirmed'),
  creative: Joi.string().valid('empty', 'draft', 'submitted', 'changes_requested', 'approved'),
  status: Joi.string().valid('confirmed', 'pending', 'cancelled', 'ongoing', 'past', 'failed'),
  from: date.optional(),
  to: date.optional()
}).custom((query, helpers) => query.from && query.to && query.from > query.to
  ? helpers.message({ custom: 'End date cannot precede start date' }) : query);

exports.bookingId = Joi.object({ bookingId: id });
exports.change = Joi.object({
  kind: Joi.string().valid('reschedule', 'cancel').required(),
  previous_id: id.allow(null),
  start_date: Joi.when('kind', { is: 'reschedule', then: date, otherwise: Joi.forbidden() }),
  note: Joi.string().trim().max(500).allow('').default('')
});
exports.answer = Joi.object({
  change_id: id,
  decision: Joi.string().valid('approved', 'declined', 'withdrawn').required()
});

exports.requestId = Joi.object({ requestId: id });
const { plain } = require('./contentFields');
exports.discuss = Joi.object({ client_id: Joi.string().uuid().required(), body: plain(1500).required() });
exports.closeNegotiation = Joi.object({ proposal_id: id.allow(null), reason: plain(500).required() });
exports.propose = Joi.object({
  platform_version: id.optional().default(1),
  position_name: plain(180).default('Standard placement for the selected format'),
  response_days: Joi.number().integer().min(1).max(30).default(3),
  correction_days: Joi.number().integer().min(1).max(30).default(3),
  dispute_days: Joi.number().integer().min(1).max(30).default(7),
  material_days: Joi.number().integer().min(1).max(90).default(1),
  allow_reference: Joi.boolean().strict().default(false),
  proof_method: plain(300).default('Direct public link to the placement'),
  acceptance_basis: Joi.string().valid('placement','volume').default('placement'),
  measurement_source: Joi.when('acceptance_basis', {
    is: 'volume', then: plain(200).required(), otherwise: plain(200).default('Publisher declaration')
  }),
  acceptance: plain(500).default('Approved ad at the agreed position for the entire booked period'),
  valid_until: date.optional(),
  previous_id: id.allow(null),
  start_date: date,
  end_date: date,
  volume: id.optional(),
  agreed_price: money
});
exports.book = Joi.object({ proposal_id: id });
exports.month = Joi.object({ month: Joi.string().pattern(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/) });
exports.calendar = exports.month.keys({
  page,
  day: date.pattern(/^[1-9]/).optional(),
  role: Joi.string().valid('advertiser', 'publisher'),
  platform_id: id.optional()
}).custom((query, helpers) => query.month && query.day && query.day.slice(0, 7) !== query.month
  ? helpers.message({ custom: 'Selected day must be in the requested month' }) : query);

exports.block = Joi.object({ day: date, blocked: Joi.boolean().strict().required() });
exports.decision = Joi.object({ status: Joi.string().valid('accepted', 'declined').required() });
exports.inbox = Joi.object({
  material_days: Joi.number().integer().min(1).max(90),
  id: id.optional(),
  box: Joi.string().valid('incoming', 'sent').required(),
  page
});
