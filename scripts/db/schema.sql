CREATE TABLE IF NOT EXISTS calibration_calls (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  market_id TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('Polymarket', 'Kalshi')),
  question TEXT NOT NULL,
  called_at TIMESTAMPTZ NOT NULL,
  committee DOUBLE PRECISION NOT NULL CHECK (committee >= 0 AND committee <= 1),
  crowd DOUBLE PRECISION NOT NULL CHECK (crowd >= 0 AND crowd <= 1)
);

-- Added after the first release; safe to re-run on an existing table.
-- model: the Claude model that wrote the takes. confidence: the committee's confidence score.
-- agents: each core agent's opening/revised probability, argument and challenge (JSON).
ALTER TABLE calibration_calls ADD COLUMN IF NOT EXISTS model TEXT;
ALTER TABLE calibration_calls ADD COLUMN IF NOT EXISTS confidence DOUBLE PRECISION CHECK (confidence >= 0 AND confidence <= 1);
ALTER TABLE calibration_calls ADD COLUMN IF NOT EXISTS agents JSONB;

CREATE INDEX IF NOT EXISTS calibration_calls_market_id_idx
  ON calibration_calls (market_id);

CREATE INDEX IF NOT EXISTS calibration_calls_called_at_idx
  ON calibration_calls (called_at);
