"""Deterministic unit, boundary, security, and CLI tests for archive.py."""

from __future__ import annotations

import io
import json
import os
import sqlite3
import stat
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

import duckdb

import archive

NOW_MS = 1_700_000_000_000
MS_PER_DAY = 86_400_000
CUTOFF_90D_MS = NOW_MS - 90 * MS_PER_DAY

TICKETS_DDL = """
CREATE TABLE tickets (
  id INTEGER PRIMARY KEY,
  tboh TEXT NOT NULL,
  agency TEXT NOT NULL,
  region TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  priority TEXT NOT NULL,
  intent TEXT NOT NULL,
  confidence REAL NOT NULL,
  status TEXT NOT NULL,
  queue TEXT NOT NULL,
  owner TEXT,
  reason TEXT NOT NULL,
  slack REAL NOT NULL,
  sla TEXT NOT NULL,
  score INTEGER NOT NULL,
  contacts_json TEXT NOT NULL,
  lcd TEXT NOT NULL,
  checkin TEXT NOT NULL,
  dependencies_json TEXT NOT NULL,
  theme TEXT NOT NULL,
  bug TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  is_demo INTEGER NOT NULL DEFAULT 0
);
"""


def _insert_ticket(
    conn: sqlite3.Connection,
    *,
    ticket_id: int,
    status: str,
    updated_at: int,
    agency: str = "DXB",
    region: str = "UAE",
    priority: str = "NORMAL",
    intent: str = "AMENDMENT",
    confidence: float = 0.91,
    queue: str = "L1_OPS",
    owner: str | None = "tariq",
    slack: float = 12.5,
    sla: str = "MET",
    score: int = 0,
    bug: str | None = None,
    theme: str = "Date Amendment",
    created_at: int | None = None,
    is_demo: int = 0,
) -> None:
    created = created_at if created_at is not None else updated_at - MS_PER_DAY
    contacts = json.dumps([{"name": "Sensitive Guest", "role": "AGENCY", "email": "guest@secret.example"}])
    conn.execute(
        """
        INSERT INTO tickets (
          id, tboh, agency, region, title, description, priority, intent, confidence,
          status, queue, owner, reason, slack, sla, score, contacts_json, lcd, checkin,
          dependencies_json, theme, bug, created_at, updated_at, is_demo
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            ticket_id,
            f"TBOH-SYN-{10000 + ticket_id}",
            agency,
            region,
            f"Confidential title #{ticket_id}",
            f"Confidential description with PII for #{ticket_id}",
            priority,
            intent,
            confidence,
            status,
            queue,
            owner,
            "Internal SLA note",
            slack,
            sla,
            score,
            contacts,
            "2023-08-01T10:00:00.000Z",
            "2023-08-02T14:00:00.000Z",
            '["finance"]',
            theme,
            bug,
            created,
            updated_at,
            is_demo,
        ),
    )


def _create_test_db(db_path: Path, rows_fn) -> None:
    conn = sqlite3.connect(db_path)
    try:
        conn.executescript(TICKETS_DDL)
        rows_fn(conn)
        conn.commit()
    finally:
        conn.close()


class _MismatchedParquetWriter(archive.DuckDbParquetWriter):
    """Test double simulating a Parquet row count verification mismatch."""

    def count_parquet_rows(self, parquet_path: Path) -> int:
        return super().count_parquet_rows(parquet_path) + 1


class ArchiveTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp_dir = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_deterministic_90_day_and_status_boundaries(self) -> None:
        db_path = self.tmp_dir / "tickets.sqlite"
        out_path = self.tmp_dir / "archive.parquet"

        def seed(conn: sqlite3.Connection) -> None:
            # Eligible: strictly > 90 days ago AND closed/resolved
            _insert_ticket(conn, ticket_id=1, status="CLOSED", updated_at=CUTOFF_90D_MS - 1, agency="DXB")
            _insert_ticket(
                conn,
                ticket_id=2,
                status="RESOLVED",
                updated_at=CUTOFF_90D_MS - MS_PER_DAY,
                agency="LON",
                region="UK",
                bug="PROD-BUG-409",
                is_demo=1,
            )
            # Ineligible boundary: exactly 90 days ago (not > 90 days)
            _insert_ticket(conn, ticket_id=3, status="CLOSED", updated_at=CUTOFF_90D_MS)
            _insert_ticket(conn, ticket_id=4, status="RESOLVED", updated_at=CUTOFF_90D_MS + 1)
            # Ineligible status: old, but active/non-terminal
            _insert_ticket(conn, ticket_id=5, status="OPEN", updated_at=CUTOFF_90D_MS - 10 * MS_PER_DAY)
            _insert_ticket(conn, ticket_id=6, status="IN_PROGRESS", updated_at=CUTOFF_90D_MS - 10 * MS_PER_DAY)
            _insert_ticket(conn, ticket_id=7, status="PENDING_FINANCE", updated_at=CUTOFF_90D_MS - 10 * MS_PER_DAY)
            _insert_ticket(conn, ticket_id=8, status="ON_HOLD", updated_at=CUTOFF_90D_MS - 10 * MS_PER_DAY)
            _insert_ticket(conn, ticket_id=9, status="ESCALATED", updated_at=CUTOFF_90D_MS - 10 * MS_PER_DAY)
            _insert_ticket(conn, ticket_id=10, status="RETURNED", updated_at=CUTOFF_90D_MS - 10 * MS_PER_DAY)

        _create_test_db(db_path, seed)

        result = archive.export_archive(db_path=db_path, output_path=out_path, retention_days=90, now_ms=NOW_MS)

        self.assertEqual(result.cutoff_ms, CUTOFF_90D_MS)
        self.assertEqual(result.source_count, 2)
        self.assertEqual(result.parquet_count, 2)

        duck = duckdb.connect(":memory:")
        try:
            exported_ids = [
                row[0]
                for row in duck.execute(
                    f"SELECT id FROM read_parquet('{str(out_path).replace(chr(39), chr(39) * 2)}') ORDER BY id ASC"
                ).fetchall()
            ]
        finally:
            duck.close()
        self.assertEqual(exported_ids, [1, 2])

    def test_minimized_schema_excludes_pii_and_roundtrips_values(self) -> None:
        db_path = self.tmp_dir / "min.sqlite"
        out_path = self.tmp_dir / "min.parquet"

        def seed(conn: sqlite3.Connection) -> None:
            _insert_ticket(
                conn,
                ticket_id=42,
                status="RESOLVED",
                updated_at=CUTOFF_90D_MS - 5000,
                created_at=CUTOFF_90D_MS - 100_000,
                agency="SIN",
                region="APAC",
                priority="HIGH",
                intent="XML_SYNC",
                confidence=0.93,
                queue="XML_TECH",
                slack=3.25,
                sla="MET",
                score=0,
                bug="PROD-BUG-409",
                theme="Hotelbeds XML",
                is_demo=1,
            )
            _insert_ticket(
                conn,
                ticket_id=43,
                status="CLOSED",
                updated_at=CUTOFF_90D_MS - 1000,
                created_at=CUTOFF_90D_MS - 50_000,
                agency="RUH",
                region="KSA",
                bug=None,
                is_demo=0,
            )

        _create_test_db(db_path, seed)

        archive.export_archive(db_path=db_path, output_path=out_path, retention_days=90, now_ms=NOW_MS)

        duck = duckdb.connect(":memory:")
        try:
            escaped = str(out_path).replace("'", "''")
            rel = duck.execute(f"SELECT * FROM read_parquet('{escaped}') ORDER BY id ASC")
            col_names = [desc[0] for desc in rel.description]
            rows = rel.fetchall()
            compressions = {
                r[0]
                for r in duck.execute(f"SELECT DISTINCT compression FROM parquet_metadata('{escaped}')").fetchall()
            }
        finally:
            duck.close()

        self.assertEqual(col_names, list(archive.MINIMIZED_COLUMN_NAMES))
        for excluded in ("contacts_json", "owner", "title", "description", "reason", "dependencies_json"):
            self.assertNotIn(excluded, col_names)
        self.assertEqual(compressions, {"ZSTD"})

        self.assertEqual(len(rows), 2)
        row = dict(zip(col_names, rows[0]))
        self.assertEqual(row["id"], 42)
        self.assertEqual(row["tboh"], "TBOH-SYN-10042")
        self.assertEqual(row["agency"], "SIN")
        self.assertEqual(row["region"], "APAC")
        self.assertEqual(row["priority"], "HIGH")
        self.assertEqual(row["intent"], "XML_SYNC")
        self.assertAlmostEqual(row["confidence"], 0.93)
        self.assertEqual(row["status"], "RESOLVED")
        self.assertEqual(row["queue"], "XML_TECH")
        self.assertAlmostEqual(row["slack"], 3.25)
        self.assertEqual(row["sla"], "MET")
        self.assertEqual(row["score"], 0)
        self.assertEqual(row["theme"], "Hotelbeds XML")
        self.assertEqual(row["bug"], "PROD-BUG-409")
        self.assertEqual(row["created_at"], CUTOFF_90D_MS - 100_000)
        self.assertEqual(row["updated_at"], CUTOFF_90D_MS - 5000)
        self.assertEqual(row["is_demo"], 1)

        row_nullable = dict(zip(col_names, rows[1]))
        self.assertEqual(row_nullable["id"], 43)
        self.assertIsNone(row_nullable["bug"])
        self.assertEqual(row_nullable["is_demo"], 0)

    def test_empty_export_writes_valid_zero_row_owner_only_parquet(self) -> None:
        db_path = self.tmp_dir / "empty.sqlite"
        out_path = self.tmp_dir / "empty.parquet"
        _create_test_db(
            db_path,
            lambda conn: _insert_ticket(conn, ticket_id=1, status="CLOSED", updated_at=CUTOFF_90D_MS),
        )

        result = archive.export_archive(db_path=db_path, output_path=out_path, retention_days=90, now_ms=NOW_MS)

        self.assertEqual(result.source_count, 0)
        self.assertEqual(result.parquet_count, 0)
        self.assertEqual(stat.S_IMODE(os.stat(out_path).st_mode), 0o600)

        duck = duckdb.connect(":memory:")
        try:
            escaped = str(out_path).replace("'", "''")
            rel = duck.execute(f"SELECT * FROM read_parquet('{escaped}')")
            self.assertEqual([d[0] for d in rel.description], list(archive.MINIMIZED_COLUMN_NAMES))
            self.assertEqual(rel.fetchall(), [])
        finally:
            duck.close()

    def test_owner_only_permissions_no_deletion_and_read_only_db(self) -> None:
        db_path = self.tmp_dir / "readonly.sqlite"
        out_path = self.tmp_dir / "nested" / "readonly.parquet"

        def seed(conn: sqlite3.Connection) -> None:
            _insert_ticket(conn, ticket_id=11, status="CLOSED", updated_at=CUTOFF_90D_MS - 5000)
            _insert_ticket(conn, ticket_id=12, status="OPEN", updated_at=NOW_MS - 1000)

        _create_test_db(db_path, seed)
        os.chmod(db_path, 0o444)
        try:
            result = archive.export_archive(db_path=db_path, output_path=out_path, retention_days=90, now_ms=NOW_MS)
        finally:
            os.chmod(db_path, 0o600)

        self.assertEqual(result.source_count, 1)
        self.assertEqual(stat.S_IMODE(os.stat(out_path).st_mode), 0o600)

        # Verify no rows were deleted or modified in SQLite
        conn = sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True)
        try:
            rows = conn.execute("SELECT id, status, updated_at FROM tickets ORDER BY id ASC").fetchall()
        finally:
            conn.close()
        self.assertEqual(rows, [(11, "CLOSED", CUTOFF_90D_MS - 5000), (12, "OPEN", NOW_MS - 1000)])

    def test_missing_db_raises_without_creating_sqlite_file(self) -> None:
        missing_db = self.tmp_dir / "does_not_exist.sqlite"
        out_path = self.tmp_dir / "out.parquet"

        with self.assertRaises(FileNotFoundError):
            archive.export_archive(db_path=missing_db, output_path=out_path, now_ms=NOW_MS)

        self.assertFalse(missing_db.exists())
        self.assertFalse(out_path.exists())

    def test_count_verification_mismatch_raises_and_leaves_no_output(self) -> None:
        db_path = self.tmp_dir / "mismatch.sqlite"
        out_path = self.tmp_dir / "mismatch.parquet"
        _create_test_db(
            db_path,
            lambda conn: _insert_ticket(conn, ticket_id=1, status="CLOSED", updated_at=CUTOFF_90D_MS - 1000),
        )

        with self.assertRaises(archive.CountVerificationError):
            archive.export_archive(
                db_path=db_path,
                output_path=out_path,
                now_ms=NOW_MS,
                writer=_MismatchedParquetWriter(),
            )

        self.assertFalse(out_path.exists())

    def test_aggregate_count_query_and_column_allowlist(self) -> None:
        db_path = self.tmp_dir / "agg.sqlite"
        out_path = self.tmp_dir / "agg.parquet"

        def seed(conn: sqlite3.Connection) -> None:
            _insert_ticket(conn, ticket_id=1, status="CLOSED", agency="DXB", updated_at=CUTOFF_90D_MS - 10)
            _insert_ticket(conn, ticket_id=2, status="CLOSED", agency="DXB", updated_at=CUTOFF_90D_MS - 20)
            _insert_ticket(conn, ticket_id=3, status="RESOLVED", agency="LON", region="UK", updated_at=CUTOFF_90D_MS - 30)

        _create_test_db(db_path, seed)
        archive.export_archive(db_path=db_path, output_path=out_path, now_ms=NOW_MS)

        agg = archive.query_aggregate_counts(out_path, group_by=("agency", "status"))
        self.assertEqual(
            agg,
            [
                {"agency": "DXB", "status": "CLOSED", "ticket_count": 2},
                {"agency": "LON", "status": "RESOLVED", "ticket_count": 1},
            ],
        )

        with self.assertRaises(ValueError):
            archive.query_aggregate_counts(out_path, group_by=("contacts_json",))
        with self.assertRaises(ValueError):
            archive.query_aggregate_counts(out_path, group_by=())

    def test_cli_export_with_optional_aggregate_and_standalone_query(self) -> None:
        db_path = self.tmp_dir / "cli.sqlite"
        out_path = self.tmp_dir / "cli.parquet"

        def seed(conn: sqlite3.Connection) -> None:
            _insert_ticket(conn, ticket_id=1, status="CLOSED", agency="DXB", updated_at=CUTOFF_90D_MS - 10)
            _insert_ticket(conn, ticket_id=2, status="RESOLVED", agency="SIN", region="APAC", updated_at=CUTOFF_90D_MS - 20)
            _insert_ticket(conn, ticket_id=3, status="OPEN", agency="DXB", updated_at=CUTOFF_90D_MS - 20)

        _create_test_db(db_path, seed)

        stdout = io.StringIO()
        with redirect_stdout(stdout):
            exit_code = archive.main(
                [
                    "--db",
                    str(db_path),
                    "--output",
                    str(out_path),
                    "--days",
                    "90",
                    "--now-ms",
                    str(NOW_MS),
                    "--aggregate",
                    "--group-by",
                    "agency,status",
                ]
            )

        self.assertEqual(exit_code, 0)
        payload = json.loads(stdout.getvalue())
        self.assertEqual(payload["source_count"], 2)
        self.assertEqual(payload["parquet_count"], 2)
        self.assertEqual(payload["file_mode"], "0o600")
        self.assertEqual(
            payload["aggregates"],
            [
                {"agency": "DXB", "status": "CLOSED", "ticket_count": 1},
                {"agency": "SIN", "status": "RESOLVED", "ticket_count": 1},
            ],
        )

        # Standalone aggregate query against existing Parquet file
        query_stdout = io.StringIO()
        with redirect_stdout(query_stdout):
            query_exit = archive.main(["--query", str(out_path), "--group-by", "status"])

        self.assertEqual(query_exit, 0)
        query_payload = json.loads(query_stdout.getvalue())
        self.assertEqual(
            query_payload["aggregates"],
            [
                {"status": "CLOSED", "ticket_count": 1},
                {"status": "RESOLVED", "ticket_count": 1},
            ],
        )

        # Export without --aggregate omits aggregates from output
        plain_out = self.tmp_dir / "plain.parquet"
        plain_stdout = io.StringIO()
        with redirect_stdout(plain_stdout):
            plain_exit = archive.main(
                ["--db", str(db_path), "--output", str(plain_out), "--now-ms", str(NOW_MS)]
            )
        self.assertEqual(plain_exit, 0)
        plain_payload = json.loads(plain_stdout.getvalue())
        self.assertNotIn("aggregates", plain_payload)
        self.assertEqual(plain_payload["source_count"], 2)

    def test_validation_guards_and_invalid_cli_arguments(self) -> None:
        with self.assertRaises(ValueError):
            archive.compute_cutoff_ms(now_ms=NOW_MS, retention_days=-1)
        with self.assertRaises(ValueError):
            archive.compute_cutoff_ms(now_ms=NOW_MS, retention_days=True)  # type: ignore[arg-type]

        db_path = self.tmp_dir / "bad_cli.sqlite"
        out_path = self.tmp_dir / "bad_cli.parquet"
        _create_test_db(db_path, lambda conn: None)

        self.assertEqual(
            archive.main(["--db", str(db_path), "--output", str(out_path), "--days", "-1"]),
            1,
        )
        with self.assertRaises(SystemExit) as ctx:
            archive.main([])
        self.assertEqual(ctx.exception.code, 2)


if __name__ == "__main__":
    unittest.main()
