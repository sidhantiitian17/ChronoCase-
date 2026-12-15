#!/usr/bin/env python3
"""Cold-tier archive: closed tickets older than N days -> one ZSTD Parquet file per run.

Retention stance for the demo:
  * Postgres is the hot tier and keeps every ticket; the live app never reads Parquet.
  * Tickets that are CLOSED or RESOLVED and older than --days (default 90) are copied to
    archive/tickets_<cutoff>.parquet with a manifest (row count, date range, sha256).
  * The copy is verified by reading the Parquet back before the run reports success.
  * Purging archived rows from Postgres is deliberately not done here: it would also have to
    delete comments, envelopes and case events, and the demo journeys rely on that history.

How the rows leave Postgres:
  * With DuckDB's postgres extension (production), DuckDB reads Postgres directly.
  * Without it (offline sandboxes), psql streams `COPY ... TO STDOUT` into a temp CSV that
    DuckDB converts. Either way no row cap applies.

Usage:
  DATABASE_URL=postgresql://user@host:5432/chronocase python3 scripts/archive_parquet.py [--days 90]
      [--now 2026-12-17T08:00:00Z] [--out archive] [--summary]
The connection string is read from the environment so it never lands in shell history or the repo.
"""
import argparse
import datetime as dt
import hashlib
import json
import os
import subprocess
import sys
import tempfile

import duckdb

COLUMNS = """
  t.id, bc."bookingRef" AS booking_ref, a.code AS agency_code, a.region AS agency_region,
  t.title, t.description, t.status, t.priority, t.queue, t.intent, t."intentSource" AS intent_source,
  t."slaState" AS sla_state, t."slackMinutes" AS slack_minutes, t.qscore,
  u.email AS assignee, t."createdAt" AS created_at, t."updatedAt" AS updated_at
"""


def select_sql(cutoff_iso: str) -> str:
    return f"""
SELECT {COLUMNS}
FROM "Ticket" t
LEFT JOIN "BookingCase" bc ON bc.id = t."bookingCaseId"
LEFT JOIN "Agency" a ON a.id = t."agencyId"
LEFT JOIN "User" u ON u.id = t."assigneeId"
WHERE t.status IN ('CLOSED', 'RESOLVED') AND t."createdAt" < TIMESTAMPTZ '{cutoff_iso}'
ORDER BY t.id"""


def parse_args(argv):
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--days", type=int, default=90, help="archive closed tickets older than this many days")
    p.add_argument("--now", help="ISO time to measure age from (defaults to now; the demo clock is 2026-12-17T08:00:00Z)")
    p.add_argument("--out", default="archive", help="output directory")
    p.add_argument("--summary", action="store_true", help="print a per-month summary queried from the Parquet file")
    return p.parse_args(argv)


def cutoff_for(now_iso, days):
    now = dt.datetime.fromisoformat(now_iso.replace("Z", "+00:00")) if now_iso else dt.datetime.now(dt.timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=dt.timezone.utc)
    return (now - dt.timedelta(days=days)).astimezone(dt.timezone.utc)


def try_postgres_extension(con, url):
    try:
        con.execute("INSTALL postgres; LOAD postgres;")
        con.execute(f"ATTACH '{url.replace(chr(39), chr(39) * 2)}' AS pg (TYPE postgres, READ_ONLY)")
        return True
    except Exception:
        return False


def export_via_psql(url, sql, csv_path):
    copy = f"COPY ({sql}) TO STDOUT WITH (FORMAT csv, HEADER true)"
    with open(csv_path, "wb") as fh:
        proc = subprocess.run(["psql", url, "-v", "ON_ERROR_STOP=1", "-X", "-q", "-c", copy], stdout=fh, stderr=subprocess.PIPE)
    if proc.returncode != 0:
        raise SystemExit(f"psql export failed: {proc.stderr.decode(errors='replace').strip()}")


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def run(argv=None):
    args = parse_args(argv if argv is not None else sys.argv[1:])
    url = os.environ.get("DATABASE_URL")
    if not url:
        raise SystemExit("Set DATABASE_URL first")
    cutoff = cutoff_for(args.now, args.days)
    cutoff_iso = cutoff.isoformat()
    os.makedirs(args.out, exist_ok=True)
    out_path = os.path.join(args.out, f"tickets_{cutoff:%Y%m%d}.parquet")
    tmp_out = out_path + ".tmp"

    started = dt.datetime.now()
    con = duckdb.connect()
    if try_postgres_extension(con, url):
        source = "duckdb-postgres"
        con.execute(f"COPY (SELECT * FROM postgres_query('pg', '{select_sql(cutoff_iso).replace(chr(39), chr(39) * 2)}')) "
                    f"TO '{tmp_out}' (FORMAT parquet, COMPRESSION zstd)")
    else:
        source = "psql-copy"
        with tempfile.TemporaryDirectory() as tmp:
            csv_path = os.path.join(tmp, "tickets.csv")
            export_via_psql(url, select_sql(cutoff_iso), csv_path)
            con.execute(f"COPY (SELECT * FROM read_csv('{csv_path}', header=true, auto_detect=true)) "
                        f"TO '{tmp_out}' (FORMAT parquet, COMPRESSION zstd)")

    # Verify by reading the file back before it replaces any earlier archive.
    rows, first, last, closed = con.execute(
        f"SELECT count(*), min(created_at), max(created_at), count(*) FILTER (WHERE status IN ('CLOSED','RESOLVED')) "
        f"FROM read_parquet('{tmp_out}')").fetchone()
    if rows != closed:
        os.remove(tmp_out)
        raise SystemExit("Archive check failed: file holds tickets that are not closed")
    os.replace(tmp_out, out_path)

    manifest = {
        "file": os.path.basename(out_path),
        "rows": rows,
        "cutoff": cutoff_iso,
        "olderThanDays": args.days,
        "createdFrom": str(first) if first is not None else None,
        "createdTo": str(last) if last is not None else None,
        "bytes": os.path.getsize(out_path),
        "sha256": sha256(out_path),
        "source": source,
        "compression": "zstd",
        "seconds": round((dt.datetime.now() - started).total_seconds(), 2),
    }
    with open(out_path.replace(".parquet", ".manifest.json"), "w") as fh:
        json.dump(manifest, fh, indent=2)
    print(json.dumps(manifest))

    if args.summary:
        for month, status, n in con.execute(
                f"SELECT strftime(created_at::TIMESTAMP, '%Y-%m') AS month, status, count(*) FROM read_parquet('{out_path}') "
                f"GROUP BY ALL ORDER BY 1, 2").fetchall():
            print(f"{month}  {status:<9} {n}")
    return manifest


if __name__ == "__main__":
    run()
