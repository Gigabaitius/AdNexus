// *project*/backend/validators/tagValidation.js
const Joi = require('joi');
const { MODEL_LIMITS, TAG_CATEGORIES } = require('../constants');

const tagValidation = {
  createTag: Joi.object({
    name: Joi.string()
      .min(MODEL_LIMITS.TAG.NAME_MIN)
      .max(MODEL_LIMITS.TAG.NAME_MAX)
      .pattern(/^[a-zA-Zа-яА-Я0-9\s\-_]+$/)
      .required()
      .messages({
        'string.pattern.base': 'Tag name can only contain letters, numbers, spaces, hyphens and underscores'
      }),
    category: Joi.string()
      .valid(...Object.values(TAG_CATEGORIES))
      .required(),
    description: Joi.string()
      .max(MODEL_LIMITS.TAG.DESCRIPTION_MAX)
      .allow('', null)
  }),

  updateTag: Joi.object({
    name: Joi.string()
      .min(2)
      .max(50)
      .pattern(/^[a-zA-Zа-яА-Я0-9\s\-_]+$/),
    category: Joi.string()
      .valid('interest', 'demographic', 'behavior', 'industry', 'other'),
    description: Joi.string()
      .max(200)
      .allow('', null)
  }).min(1) // Хотя бы одно поле должно быть передано
};

module.exports = { tagValidation };