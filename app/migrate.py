"""Apply db/init/*.sql to an existing database.

Docker's Postgres only runs db/init/ on a brand-new database. Every file there is written to be
re-run safely (CREATE ... IF NOT EXISTS, views dropped and recreated, ON CONFLICT seeds, one-time
changes behind a schema_version check), so the scheduler applies them all each time it starts.

    python -m app.migrate
"""
import logging
from pathlib import Path

import psycopg2

from . import config

log = logging.getLogger("migrate")
SQL_DIR = Path(__file__).resolve().parent.parent / "db" / "init"
LOCK_ID = 727002


def run():
    conn = psycopg2.connect(config.DATABASE_URL)
    conn.autocommit = True
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT pg_advisory_lock(%s)", (LOCK_ID,))
            try:
                files = sorted(SQL_DIR.glob("*.sql"))
                for f in files:
                    cur.execute(f.read_text(encoding="utf-8"))
                log.info("database layout up to date (%d files)", len(files))
                return len(files)
            finally:
                cur.execute("SELECT pg_advisory_unlock(%s)", (LOCK_ID,))
    finally:
        conn.close()


if __name__ == "__main__":
    logging.basicConfig(level=config.LOG_LEVEL, format="%(asctime)s %(levelname)s %(message)s")
    run()
