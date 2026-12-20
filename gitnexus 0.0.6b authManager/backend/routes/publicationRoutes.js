const bookingReviewRoutes = require('./bookingReviewRoutes');
const publications = require('../services/campaign/publicationService');
const schemas = require('../validation/publicationSchemas');

module.exports = bookingReviewRoutes(publications, schemas);
