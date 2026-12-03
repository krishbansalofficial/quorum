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
-- method: which version of the maths made the call (lib/forecast.ts METHOD_VERSION); empty = v1-linear.
-- committee_alone: the specialists' pooled call before the crowd anchor (v2+).
ALTER TABLE calibration_calls ADD COLUMN IF NOT EXISTS method TEXT;
ALTER TABLE calibration_calls ADD COLUMN IF NOT EXISTS committee_alone DOUBLE PRECISION CHECK (committee_alone >= 0 AND committee_alone <= 1);

-- Saved debates and who ran them (lib/debates.ts). Safe to re-run.
-- user_id: the account that ran it (empty for visitors and scripts). official: counts on /calibration
-- (forward tests and admin runs; every earlier row was one of ours, hence the default). script: the
-- whole debate without Scout, so the market page can show the latest one without paying for a re-run.
ALTER TABLE calibration_calls ADD COLUMN IF NOT EXISTS user_id BIGINT;
ALTER TABLE calibration_calls ADD COLUMN IF NOT EXISTS official BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE calibration_calls ADD COLUMN IF NOT EXISTS script JSONB;

CREATE INDEX IF NOT EXISTS calibration_calls_market_id_idx
  ON calibration_calls (market_id);

CREATE INDEX IF NOT EXISTS calibration_calls_called_at_idx
  ON calibration_calls (called_at);

-- Accounts (lib/auth.ts). Pro is granted by redeeming PRO_CODE, or by hand:
--   UPDATE users SET pro = true WHERE email = 'someone@example.com';
CREATE TABLE IF NOT EXISTS users (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  pro BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Admins' debates count on /calibration and skip the debate limits. Granted by hand only:
--   UPDATE users SET admin = true WHERE email = 'you@example.com';
ALTER TABLE users ADD COLUMN IF NOT EXISTS admin BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS follows (
  user_id BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('reddit', 'substack', 'bluesky')),
  handle TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, source_id)
);

-- Bluesky follows were added after the first release; widens the check on an existing table. Safe to re-run.
ALTER TABLE follows DROP CONSTRAINT IF EXISTS follows_platform_check;
ALTER TABLE follows ADD CONSTRAINT follows_platform_check CHECK (platform IN ('reddit', 'substack', 'bluesky'));

-- Earlier suggested Bluesky custom-domain handles were saved as Substack because the UI passed bare domains.
-- Repair existing follows for these curated accounts; remove duplicates if the correct Bluesky follow exists.
DELETE FROM follows wrong
USING follows correct
WHERE wrong.user_id = correct.user_id
  AND wrong.platform = 'substack'
  AND lower(wrong.handle) IN ('reuters.com', 'apnews.com')
  AND correct.source_id = 'bluesky:' || lower(wrong.handle);

UPDATE follows
SET source_id = 'bluesky:' || lower(handle), platform = 'bluesky', handle = lower(handle)
WHERE platform = 'substack'
  AND lower(handle) IN ('reuters.com', 'apnews.com');

-- Rate-limit events (lib/ratelimit.ts): debates, login/signup attempts, Pro code guesses.
CREATE TABLE IF NOT EXISTS rate_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind TEXT NOT NULL,
  client TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rate_events_lookup_idx ON rate_events (kind, client, at);
CREATE INDEX IF NOT EXISTS rate_events_at_idx ON rate_events (kind, at);
