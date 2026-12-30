const { database } = require('../../config/database');
const { NotFoundError } = require('../../utils/errors');

// Build the timeline from the records that drive each operation. This also covers
// proposals and bookings made before change requests were introduced.
async function history(userId, requestId, page) {
  const limit = 20;
  const result = await database.get(`WITH visible AS (
    SELECT r.*, c.user_id AS advertiser, b.id AS booking_id, b.created_by, b.created_at AS booked_at
    FROM placement_requests r JOIN campaigns c ON c.id = r.campaign_id
    JOIN platforms p ON p.id = r.platform_id
    LEFT JOIN campaign_platforms b ON b.placement_request_id = r.id
    WHERE r.id = $1 AND (c.user_id = $2 OR (r.recipient_id = $2 AND p.user_id = $2))
  ), events (stage, revision, step, event, actor, happened, details) AS (
    SELECT 1, 0, 0, 'requested', advertiser, created_at, json_build_object('note', message) FROM visible
    UNION ALL
    SELECT 2, 0, 0, status, CASE WHEN status = 'withdrawn' THEN advertiser ELSE recipient_id END,
        decided_at, NULL FROM visible WHERE decided_at IS NOT NULL
    UNION ALL
    SELECT 3, t.id, 0, 'proposed', t.author_id, t.created_at,
      json_build_object('start_date', t.start_date, 'end_date', t.end_date,
        'acceptance_basis', t.acceptance_basis, 'measurement_source', t.measurement_source, 'fixed_total', t.fixed_total,
        'volume', t.volume, 'calculated_total', t.calculated_total, 'agreed_price', t.agreed_price,
        'position_name', t.position_name, 'valid_until', t.valid_until,
        'material_days', t.material_days, 'material_due', t.start_date - t.material_days,
        'platform_url', t.platform_url, 'response_days',t.response_days,
        'correction_days',t.correction_days,'dispute_days',t.dispute_days,'allow_reference', t.allow_reference, 'proof_method', t.proof_method, 'acceptance', t.acceptance,
        'currency', v.currency, 'metric', coalesce(v.metric, v.pricing_model))
      FROM visible v JOIN placement_proposals t ON t.request_id = v.id
    UNION ALL
    SELECT 3, m.id, 1, 'message', m.author_id, m.created_at, json_build_object('note', m.body)
      FROM visible v JOIN placement_messages m ON m.request_id = v.id
    UNION ALL
    SELECT 4, 0, 0, 'closed', closed_by, closed_at, json_build_object('note', close_reason)
      FROM visible WHERE closed_at IS NOT NULL
    UNION ALL
    SELECT 4, 0, 0, 'booked', created_by, booked_at AT TIME ZONE current_setting('TIMEZONE'), NULL
      FROM visible WHERE booking_id IS NOT NULL
    UNION ALL
    SELECT 5, ch.id, e.step, ch.kind || '_' || e.action, e.actor, e.happened,
      json_build_object('original_start', ch.original_start, 'original_end', ch.original_end,
        'start_date', ch.start_date, 'end_date', ch.end_date, 'note', CASE WHEN e.step = 0 THEN ch.note END)
      FROM visible v JOIN booking_changes ch ON ch.booking_id = v.booking_id
      CROSS JOIN LATERAL (VALUES (0, 'requested', ch.author_id, ch.created_at),
        (1, ch.status, ch.decided_by, ch.decided_at)) AS e(step, action, actor, happened)
      WHERE e.happened IS NOT NULL
  )
  SELECT (SELECT count(*)::int FROM events) AS total, coalesce((
    SELECT json_agg(json_build_object('event', event, 'mine', actor = $2,
      'role', CASE WHEN actor IS NULL THEN 'system' WHEN actor = v.advertiser THEN 'advertiser' ELSE 'publisher' END,
      'at', happened, 'details', details) ORDER BY happened DESC, stage DESC, revision DESC, step DESC)
    FROM (SELECT * FROM events ORDER BY happened DESC, stage DESC, revision DESC, step DESC LIMIT $3 OFFSET $4) recent
  ), '[]') AS data FROM visible v`, [requestId, userId, limit, (page - 1) * limit]);
  if (!result) throw new NotFoundError('Request not found');
  const { data, total } = result;
  return { data, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

module.exports = history;
