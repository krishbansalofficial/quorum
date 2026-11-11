CREATE TABLE IF NOT EXISTS calibration_calls (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  market_id TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('Polymarket', 'Kalshi')),
  question TEXT NOT NULL,
  called_at TIMESTAMPTZ NOT NULL,
  committee DOUBLE PRECISION NOT NULL CHECK (committee >= 0 AND committee <= 1),
  crowd DOUBLE PRECISION NOT NULL CHECK (crowd >= 0 AND crowd <= 1)
);

CREATE INDEX IF NOT EXISTS calibration_calls_market_id_idx
  ON calibration_calls (market_id);

CREATE INDEX IF NOT EXISTS calibration_calls_called_at_idx
  ON calibration_calls (called_at);
