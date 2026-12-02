-- Defense Contract Tracker: views the dashboard reads
-- Safe to re-run: app/migrate.py applies every db/init file each time the scheduler starts.

DROP MATERIALIZED VIEW IF EXISTS mv_scope, mv_parents CASCADE;
DROP FUNCTION IF EXISTS headline() CASCADE;
DROP VIEW IF EXISTS v_runway, v_company_awards, v_companies, v_region_monthly, v_monthly, v_new_awards CASCADE;
-- version 1 views
DROP VIEW IF EXISTS v_last_full_fy, v_locality_last_fy, v_region_fy, v_awards, v_company_summary,
    v_subawards, v_kits_suppliers CASCADE;
DROP FUNCTION IF EXISTS category_fy() CASCADE;

-- Companies are grouped by name with punctuation and suffixes removed: one company often holds
-- contracts under several registrations ("BAE SYSTEMS NORFOLK SHIP REPAIR INC." / "..., INC").
CREATE OR REPLACE FUNCTION company_key(name text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
    SELECT regexp_replace(
             regexp_replace(upper(coalesce(name, '?')), '[^A-Z0-9 ]', ' ', 'g'),
             '\m(INC|INCORPORATED|LLC|L L C|CORP|CORPORATION|CO|COMPANY|LTD|LP|THE)\M|\s+', '', 'g')
$$;

-- Federal fiscal quarter: Q1 is October to December
CREATE OR REPLACE FUNCTION fiscal_quarter(d date) RETURNS integer
LANGUAGE sql IMMUTABLE AS $$
    SELECT ((extract(month FROM d)::int + 2) % 12) / 3 + 1
$$;

-- Each company's parent, learned from any award page that names one. Many awards are only
-- known from search results (no parent listed), so this lets them roll up correctly too.
-- Materialized (refreshed after every update) because it scans every award.
CREATE MATERIALIZED VIEW mv_parents AS
SELECT DISTINCT ON (recipient_hash) recipient_hash, parent_hash, parent_name
FROM awards
WHERE parent_hash IS NOT NULL AND recipient_hash IS NOT NULL
ORDER BY recipient_hash, detail_at DESC NULLS LAST;
CREATE UNIQUE INDEX mv_parents_key ON mv_parents (recipient_hash);

CREATE VIEW v_company_awards AS
SELECT a.*,
       branch_label(a.awarding_subagency)                                  AS branch,
       company_key(coalesce(a.parent_name, p.parent_name, a.recipient_name)) AS company_key,
       coalesce(a.parent_name, p.parent_name, a.recipient_name)            AS company,
       -- the last day the contract can run if every option is exercised
       CASE WHEN a.potential_end_date > a.end_date THEN a.potential_end_date ELSE a.end_date END AS final_end,
       a.detail_at IS NOT NULL                                             AS has_detail,
       a.competed_code IN ('B', 'C', 'G', 'NDO')                           AS sole_source,
       a.set_aside_code IS NOT NULL AND a.set_aside_code NOT IN ('NONE', '') AS set_aside_used,
       'https://www.usaspending.gov/award/' || a.generated_id              AS link
FROM awards a
LEFT JOIN mv_parents p ON p.recipient_hash = a.recipient_hash;

-- Every tracked contract with its company and branch worked out once, so the dashboard's
-- nationwide queries don't redo that for ~200,000 rows on every page view.
CREATE MATERIALIZED VIEW mv_scope AS
SELECT * FROM v_company_awards WHERE in_scope;
CREATE UNIQUE INDEX mv_scope_id      ON mv_scope (generated_id);
CREATE INDEX mv_scope_final_end      ON mv_scope (final_end);
CREATE INDEX mv_scope_company        ON mv_scope (company_key);
CREATE INDEX mv_scope_state          ON mv_scope (pop_state);
CREATE INDEX mv_scope_start          ON mv_scope (start_date);

-- The recompete runway: contracts whose final end date (options included) falls in the next
-- runway_months. These are the ones that have to be re-bid or replaced.
CREATE VIEW v_runway AS
SELECT c.*,
       (c.final_end - current_date)                                      AS days_left,
       date_trunc('month', c.final_end)::date                            AS end_month,
       (c.potential_end_date IS NOT NULL AND c.potential_end_date > c.end_date) AS options_left
FROM mv_scope c
WHERE c.final_end >= current_date
  AND c.final_end < current_date + make_interval(months => coalesce(setting('runway_months'), '24')::int);

CREATE VIEW v_monthly AS
SELECT month, fiscal_year(month) AS fiscal_year, amount, month_is_complete(month) AS complete
FROM monthly_totals WHERE series = 'dod';

CREATE OR REPLACE FUNCTION headline()
RETURNS TABLE (
    runway_amount numeric, runway_count bigint, next6_amount numeric, next6_count bigint,
    detailed bigint, sole_source bigint, set_aside bigint, last_fy integer, last_fy_amount numeric,
    small_fy_amount numeric, scope_awards bigint, details_pending bigint
)
LANGUAGE sql STABLE AS $$
    WITH r AS (SELECT * FROM v_runway),
    fy AS (SELECT last_full_fy() AS y)
    SELECT
        (SELECT coalesce(sum(amount), 0) FROM r),
        (SELECT count(*) FROM r),
        (SELECT coalesce(sum(amount), 0) FROM r WHERE days_left < 183),
        (SELECT count(*) FROM r WHERE days_left < 183),
        (SELECT count(*) FROM r WHERE has_detail),
        (SELECT count(*) FROM r WHERE has_detail AND sole_source),
        (SELECT count(*) FROM r WHERE has_detail AND set_aside_used),
        (SELECT y FROM fy),
        (SELECT amount FROM fy_totals, fy WHERE series = 'dod' AND fiscal_year = fy.y),
        (SELECT amount FROM fy_totals, fy WHERE series = 'small_business' AND fiscal_year = fy.y),
        (SELECT count(*) FROM mv_scope),
        (SELECT count(*) FROM awards WHERE in_scope AND detail_at IS NULL
                AND amount >= coalesce(setting('detail_floor'), '0')::numeric
                AND end_date >= current_date
                AND end_date < current_date + make_interval(months => coalesce(setting('runway_months'), '24')::int))
$$;
