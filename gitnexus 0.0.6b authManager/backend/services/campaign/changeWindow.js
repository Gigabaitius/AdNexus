const { today, failed } = require('./bookingScope');
const offer = require('../../models/platform/publicOffer');

// The material handoff and platform lead time can both constrain a move.
// A booking without an approved ad can still be resolved after its start.
// Once it starts, use the actual settlement cutoff instead of "No deadline".
const joins = `LEFT JOIN platform_availability av ON av.platform_id=p.id
  LEFT JOIN platform_pricing pp ON pp.platform_id=p.id
  CROSS JOIN LATERAL (
    SELECT greatest(coalesce(t.material_days,1),coalesce(av.advance_booking_days,1)) AS lead_days,
      ${offer.minimumDays} AS minimum_days, ${offer.maximumDays} AS maximum_days,
      b.end_date - b.start_date + 1 BETWEEN ${offer.minimumDays} AND ${offer.maximumDays} AS duration_allowed,
      c.end_date - (b.end_date - b.start_date) AS last_start,
      (${offer.tradable} AND c.deleted_at IS NULL AND pp.platform_id IS NOT NULL AND av.platform_id IS NOT NULL) AS published,
      CASE WHEN b.start_date > s.today THEN b.start_date - 1 ELSE s.due_on END AS respond_by
  ) window_rules
  CROSS JOIN LATERAL (
    SELECT greatest(c.start_date, s.today + window_rules.lead_days) AS first_start,
      CASE WHEN ch.status='pending' AND ch.kind='reschedule' THEN
        CASE WHEN NOT window_rules.published THEN 'platform_unavailable'
          WHEN NOT window_rules.duration_allowed THEN 'duration'
          WHEN ch.start_date < ${today} + window_rules.lead_days THEN 'too_late'
          WHEN ch.start_date < c.start_date OR ch.end_date > c.end_date OR EXISTS (
            SELECT FROM platform_blocked_days blocked WHERE blocked.platform_id=p.id
              AND blocked.day BETWEEN ch.start_date AND ch.end_date
          ) OR EXISTS (
            SELECT FROM campaign_platforms b WHERE b.platform_id=p.id AND b.id<>ch.booking_id
              AND b.status NOT IN ('cancelled','rejected') AND NOT ${failed}
              AND b.start_date<=ch.end_date AND b.end_date>=ch.start_date
          ) THEN 'dates_unavailable'
        END
      END AS blocked_reason
  ) move
  CROSS JOIN LATERAL (
    SELECT window_rules.published AND window_rules.duration_allowed AND (move.first_start < window_rules.last_start OR
        (move.first_start=window_rules.last_start AND move.first_start<>b.start_date)) AS can_reschedule,
      CASE WHEN move.blocked_reason IS NULL THEN
        least(window_rules.respond_by,ch.start_date - window_rules.lead_days) END AS due_on
  ) change_window`;

module.exports = { joins };
