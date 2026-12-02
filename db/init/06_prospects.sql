-- Names of the Defense contracting offices, keyed by the six-character code that starts their
-- contract numbers (W912CH, N00024, SPE8EJ ...). Filled as the "Find buyers" search meets them.
CREATE TABLE IF NOT EXISTS office_names (
    code        text PRIMARY KEY,
    name        text NOT NULL,
    fetched_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS awards_office_prefix ON awards (left(award_id, 6)) WHERE awarding_office IS NOT NULL;
