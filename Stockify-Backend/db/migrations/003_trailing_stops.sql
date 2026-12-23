-- Apply before enabling trailing sell orders on the API and stop-loss worker.
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS trail_unit text,
  ADD COLUMN IF NOT EXISTS trail_value numeric(14,2);
