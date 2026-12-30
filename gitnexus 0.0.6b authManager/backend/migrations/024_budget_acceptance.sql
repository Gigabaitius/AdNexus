-- Historical proposals retain their original price and free-text acceptance terms.
-- The target, measurement dates and price cap are the offer volume, booking
-- dates (including an agreed move) and agreed_price respectively.
ALTER TABLE placement_proposals
  ADD COLUMN acceptance_basis text CHECK (acceptance_basis IN ('placement','volume')),
  ADD COLUMN measurement_source varchar(200),
  ADD COLUMN fixed_total numeric(12,2),
  ADD CONSTRAINT agreed_measurement CHECK (
    (acceptance_basis IS NULL AND measurement_source IS NULL AND fixed_total IS NULL)
    OR (acceptance_basis IS NOT NULL AND measurement_source IS NOT NULL AND length(trim(measurement_source)) > 0
      AND fixed_total IS NOT NULL AND fixed_total BETWEEN 0 AND calculated_total
      AND (acceptance_basis <> 'volume' OR volume IS NOT NULL))
  );

-- An appealable ruling still has a NULL accepted_amount. Only final decisions
-- move an amount out of reserve. Preserve the existing aggregate for clients.
CREATE OR REPLACE VIEW campaign_budget_summary AS
SELECT c.id AS campaign_id, totals.accepted_total + totals.reserved_total AS booked_total,
  c.budget_total - (totals.accepted_total + totals.reserved_total) AS budget_remaining,
  totals.accepted_total, totals.reserved_total
FROM campaigns c
CROSS JOIN LATERAL (
  SELECT coalesce(sum(s.accepted_amount), 0.00) AS accepted_total,
    coalesce(sum(b.agreed_price) FILTER (WHERE s.accepted_amount IS NULL), 0.00) AS reserved_total
  FROM campaign_platforms b LEFT JOIN booking_settlement s ON s.booking_id = b.id
  WHERE b.campaign_id = c.id AND b.status NOT IN ('cancelled', 'rejected')
) totals WHERE c.planning_only;
