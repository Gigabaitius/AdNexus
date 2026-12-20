const bookingReviewRoutes = require('./bookingReviewRoutes');
const reports = require('../services/campaign/reportService');
const schemas = require('../validation/reportSchemas');

module.exports = bookingReviewRoutes(reports, schemas);
