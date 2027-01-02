// Mounted after authentication, before the generic /:id campaign routes.
const router = require('express').Router();
const validate = require('../middleware/validate');
const pilot = require('../middleware/pilot');
const selection = require('../services/campaign/campaignSelection');
const schema = require('../validation/placementSchemas');
const calendar = require('../services/campaign/placementCalendar');
const calendarIcs = require('../services/campaign/calendarIcs');
const tasks = require('../services/campaign/accountTasks');
const management = require('../services/campaign/bookingManagement');
const history = require('../services/campaign/placementHistory');
const bookings = require('../services/campaign/bookingService');
const negotiation = require('../services/campaign/negotiation');
const replacements = require('../services/campaign/replacements');
const placements = require('../services/campaign/placementService');
const results = require('../services/campaign/campaignResults');
const resultsCsv = require('../services/campaign/resultsCsv');

router.use('/reputation', require('./reputationRoutes'));
router.use('/settlement', require('./settlementRoutes'));
router.use('/execution', require('./executionRoutes'));
router.use('/objects', require('./adObjectRoutes'));

const bookingId = validate(schema.bookingId, 'params');
router.use('/bookings/:bookingId/report', bookingId, require('./reportRoutes'));
router.use('/bookings/:bookingId/publication', bookingId, require('./publicationRoutes'));
router.use('/bookings/:bookingId/creative', bookingId, require('./creativeRoutes'));

router.get('/calendar', validate(schema.calendar, 'query'), async (req, res) => {
  const result = await calendar.list(req.user.id, req.query);
  res.set('Cache-Control', 'private, no-store').json({ success: true, ...result });
});

router.get('/calendar.ics', validate(schema.calendar, 'query'), async (req, res) => {
  const { events, filename } = await calendar.exportEvents(req.user.id, req.query);
  res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  if (!events.length) return res.status(404).json({ success: false, message: 'No matching bookings. Refresh the calendar.' });
  res.attachment(filename).type('text/calendar').send(calendarIcs(events));
});

router.get('/tasks', validate(schema.tasks, 'query'), async (req, res) => {
  const result = await tasks(req.user.id, req.query);
  res.set('Cache-Control', 'private, no-store').json({ success: true, ...result });
});

router.get('/bookings', validate(schema.bookingList, 'query'), async (req, res) => {
  res.json({ success: true, ...await management.list(req.user.id, req.query) });
});
router.get('/bookings/:bookingId/availability', bookingId, validate(schema.month, 'query'), async (req, res) => {
  const data = await management.month(req.user.id, req.params.bookingId, req.query.month);
  res.json({ success: true, data });
});
router.post('/bookings/:bookingId/changes', bookingId, validate(schema.change), async (req, res) => {
  const data = await management.requestChange(req.user.id, req.params.bookingId, req.body);
  res.status(201).json({ success: true, data });
});
router.post('/bookings/:bookingId/decision', bookingId, validate(schema.answer), async (req, res) => {
  const data = await management.decide(req.user.id, req.params.bookingId, req.body);
  res.json({ success: true, data });
});
router.get('/requests/:requestId/history', validate(schema.requestId, 'params'), validate(schema.history, 'query'),
  async (req, res) => {
    res.json({ success: true, ...await history(req.user.id, req.params.requestId, req.query.page) });
  });

const resultFilters = [validate(schema.draftId, 'params'), validate(schema.results, 'query')];
router.get('/drafts/:draftId/results', ...resultFilters, async (req, res) => {
  const data = await results(req.user.id, req.params.draftId, req.query);
  res.set('Cache-Control', 'private, no-store').json({ success: true, ...data });
});
router.get('/drafts/:draftId/results.csv', ...resultFilters, async (req, res) => {
  const { data } = await results(req.user.id, req.params.draftId, req.query, true);
  res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  res.attachment('campaign-' + req.params.draftId + '-results.csv').type('text/csv').send(resultsCsv(data));
});

const replacementPath = '/drafts/:draftId/replacements/:requestId';
const replacementId = validate(schema.replacementId, 'params');
router.get(replacementPath, replacementId, validate(schema.replacementPage,'query'), async (req,res) => {
  const {draftId,requestId} = req.params;
  const data = await replacements.preview(req.user.id,draftId,requestId,req.query.before);
  res.set('Cache-Control','private, no-store').json({success:true,data});
});
router.post(replacementPath, replacementId, validate(schema.replacementDecision),
  (req,res,next) => req.body.action==='send' ? pilot.placement(req,res,next) : next(),
  async (req,res) => {
    const {draftId,requestId} = req.params;
    const data = await replacements.decide(req.user.id,draftId,requestId,req.body);
    res.set('Cache-Control','private, no-store').status(data.replacement_id ? 201 : 200).json({success:true,data});
  });

router.post('/drafts/:draftId/lifecycle', validate(schema.draftId,'params'), validate(schema.lifecycle),
  async (req,res) => {
    const data = await require('../services/campaign/campaignLifecycle').transition(req.user.id,req.params.draftId,req.body);
    res.set('Cache-Control','private, no-store').json({success:true,data});
  });
router.get('/drafts', validate(schema.campaignList,'query'), async (req, res) => {
  res.set('Cache-Control', 'private, no-store').json({ success: true, data: await placements.listDrafts(req.user.id,req.query.archived) });
});
router.get('/drafts/selections', async (req,res) => {
  const data = await selection.destinations(req.user.id);
  res.set('Cache-Control', 'private, no-store').json({success:true,data});
});
router.post('/drafts/:draftId/selection', validate(schema.draftId, 'params'), validate(schema.selection), async (req,res) => {
  const data = await selection.change(req.user.id, req.params.draftId, req.body);
  res.set('Cache-Control', 'private, no-store').json({success:true,data});
});
router.post('/drafts/:draftId/availability', validate(schema.draftId, 'params'), validate(schema.availability),
  async (req, res) => {
    const data = await placements.preview(req.user.id, req.params.draftId, req.body);
    res.set('Cache-Control', 'private, no-store').json({ success: true, data });
  });
router.post('/drafts', validate(schema.createDraft), async (req, res) => {
  res.status(201).json({ success: true, data: await placements.createDraft(req.user.id, req.body) });
});
router.put('/drafts/:draftId', validate(schema.draftId, 'params'), validate(schema.edit), async (req, res) => {
  const data = await placements.editDraft(req.user.id, req.params.draftId, req.body);
  res.json({ success: true, data });
});
router.post('/requests/:requestId/messages', validate(schema.requestId, 'params'), validate(schema.discuss),
  async (req, res) => {
    res.status(201).json({ success: true, data: await negotiation.message(req.user.id, req.params.requestId, req.body) });
  });
router.post('/requests/:requestId/close', validate(schema.requestId, 'params'), validate(schema.closeNegotiation),
  async (req, res) => {
    res.json({ success: true, data: await negotiation.close(req.user.id, req.params.requestId, req.body) });
  });
router.post('/requests/:requestId/proposals', pilot.placement, validate(schema.requestId, 'params'), validate(schema.propose),
  async (req, res) => {
    const data = await bookings.propose(req.user.id, req.params.requestId, req.body);
    res.status(201).json({ success: true, data });
  });
router.post('/requests/:requestId/book', pilot.placement, validate(schema.requestId, 'params'), validate(schema.book),
  async (req, res) => {
    const data = await bookings.book(req.user.id, req.params.requestId, req.body.proposal_id);
    res.status(201).json({ success: true, data });
  });
router.post('/requests/:requestId/withdraw', validate(schema.requestId, 'params'), async (req, res) => {
  const data = await placements.withdraw(req.user.id, req.params.requestId);
  res.json({ success: true, data });
});
router.get('/requests', validate(schema.inbox, 'query'), async (req, res) => {
  res.json({ success: true, ...await placements.list(req.user.id, req.query) });
});
router.post('/requests', pilot.placement, validate(schema.send), async (req, res) => {
  res.status(201).json({ success: true, data: await placements.send(req.user.id, req.body) });
});
router.post('/requests/:requestId', validate(schema.requestId, 'params'), validate(schema.decision), pilot.decision,
  async (req, res) => {
    const data = await placements.decide(req.user.id, req.params.requestId, req.body.status);
    res.json({ success: true, data });
  });

// Keep the private brief out of the global request-body logger on operational errors.
router.use((err, req, res, next) => {
  if (!err.isOperational) return next(err);
  res.status(err.statusCode).json({ success: false, message: err.message });
});

module.exports = router;
