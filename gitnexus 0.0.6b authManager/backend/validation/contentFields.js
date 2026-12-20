const Joi = require('joi');

const plain = max => Joi.string().trim().max(max).pattern(/^[^\0]*$/);
const destination = plain(2048).custom((value, helpers) => {
  try {
    const url = new URL(value);
    if (/^https?:\/\/[^/?#]/i.test(value) && !/[\s\\\x00-\x1f\x7f]/.test(value) && !url.username && !url.password &&
        url.href.length <= 2048) return url.href;
  } catch { /* Invalid URL */ }
  return helpers.message({ custom: 'Use an HTTP or HTTPS destination without credentials' });
});

module.exports = { plain, destination };
