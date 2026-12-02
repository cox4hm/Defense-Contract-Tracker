-- Version 3 (nationwide) one-time changes for databases that started out as Hampton Roads only.
-- Re-running this file is harmless: everything sits behind the schema_version check.
DO $$ BEGIN
    IF coalesce((SELECT value FROM settings WHERE key = 'schema_version'), '') <> '3' THEN
        -- totals and breakdowns were for Hampton Roads; the next update reloads them nationwide
        DELETE FROM monthly_totals;
        DELETE FROM fy_totals;
        DELETE FROM category_totals;
        -- version 2 defaults sized for one region
        UPDATE settings SET value = '3000'      WHERE key = 'detail_max_per_run' AND value = '1500';
        UPDATE settings SET value = '30'        WHERE key = 'full_refresh_days'  AND value = '7';
        UPDATE settings SET value = '250000000' WHERE key = 'big_award_threshold' AND value = '100000000';
        UPDATE settings SET description = 'New contracts at least this large appear in "What changed".'
         WHERE key = 'big_award_threshold';
        UPDATE settings SET value = '' WHERE key = 'data_scope';   -- forces a full nationwide download
        INSERT INTO settings (key, value, description)
        VALUES ('schema_version', '3', 'Database layout version (set by db/init/05_nationwide.sql).')
        ON CONFLICT (key) DO UPDATE SET value = '3';
    END IF;
END $$;
