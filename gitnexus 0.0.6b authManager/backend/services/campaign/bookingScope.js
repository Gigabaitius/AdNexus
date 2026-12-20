const { AppError } = require('../../utils/errors');

// Both booking management and creative review must enforce the same participants.
const today = "(now() AT TIME ZONE 'UTC')::date";
const conflict = message => new AppError(message, 409);
const canChange = `b.status = 'approved' AND b.start_date > ${today}
  AND b.payment_status = 'pending' AND b.paid_amount = 0 AND b.actual_start_date IS NULL`;
const tables = `FROM campaign_platforms b
  JOIN placement_requests r ON r.id = b.placement_request_id
    AND r.platform_id = b.platform_id AND r.campaign_id = b.campaign_id
  JOIN campaigns c ON c.id = b.campaign_id
  JOIN platforms p ON p.id = b.platform_id
  JOIN platform_moderation pm ON pm.platform_id = p.id`;
const visible = `c.planning_only AND p.user_id = r.recipient_id
  AND $1 IN (c.user_id, r.recipient_id)`;

const creativeOpen = `b.status = 'approved' AND b.start_date > ${today}
  AND b.actual_start_date IS NULL AND p.deleted_at IS NULL AND c.deleted_at IS NULL`;

module.exports = { today, tables, visible, canChange, creativeOpen, conflict };
