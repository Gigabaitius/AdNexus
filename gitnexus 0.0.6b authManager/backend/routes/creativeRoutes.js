const router = require('express').Router({ mergeParams: true });
const multer = require('multer');
const validate = require('../middleware/validate');
const { file, save, review } = require('../validation/creativeSchemas');
const { history } = require('../validation/placementSchemas');
const creatives = require('../services/campaign/bookingCreativeService');
const media = require('../services/campaign/creativeMedia');
const { AppError, AuthorizationError } = require('../utils/errors');

router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

router.get('/', validate(history, 'query'), async (req, res) => {
  res.json({ success: true, ...await creatives.list(req.user.id, req.params.bookingId, req.query.page) });
});

router.get('/files/:fileId', validate(file, 'params'), async (req, res) => {
  const { bytes, mime } = await media.read(req.user.id, req.params.bookingId, req.params.fileId);
  res.set({ 'Content-Type': mime, 'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'attachment', 'Content-Security-Policy': "default-src 'none'; sandbox" });
  res.send(bytes);
});

// Authenticate and check the booking before buffering any files. Keep limits local to this route.
async function receive(req, res, next) {
  const row = await creatives.context(req.user.id, req.params.bookingId);
  if (row.role !== 'advertiser') throw new AuthorizationError('Only the advertiser can prepare an ad');
  if (row.locked) throw new AppError(row.locked, 409);
  req.adFormat = row.ad_format;
  if (!req.is('multipart/form-data')) return next();
  const spec = media.specs[row.ad_format];
  const upload = multer({ storage: multer.memoryStorage(), limits: {
    fileSize: spec.megabytes * 1024 * 1024, files: spec.max, fields: 8,
    fieldSize: 8192, fieldNameSize: 32, parts: 9 + spec.max
  } }).array('files', spec.max);
  upload(req, res, error => {
    if (!error) return next();
    const large = error.code === 'LIMIT_FILE_SIZE';
    next(new AppError(large ? 'File exceeds ' + spec.megabytes + ' MB' : 'Invalid upload or too many files', large ? 413 : 400));
  });
}

router.put('/', receive, validate(save), async (req, res) => {
  const data = await creatives.save(req.user.id, req.params.bookingId, req.body, req.files || [], req.adFormat);
  res.json({ success: true, data });
});
router.post('/review', validate(review), async (req, res) => {
  const data = await creatives.review(req.user.id, req.params.bookingId, req.body);
  res.json({ success: true, data });
});

// Avoid exposing private copy in the shared request-body error logger.
router.use((error, req, res, next) => {
  req.body = undefined;
  next(error);
});

module.exports = router;
