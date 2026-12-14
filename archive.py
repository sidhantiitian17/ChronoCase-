"""CLI and library to export minimized closed/resolved synthetic tickets (>90d) to ZSTD Parquet."""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import stat
import sys
import tempfile
import time
from collections.abc import Iterable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

import duckdb

MS_PER_DAY = 86_400_000
DEFAULT_RETENTION_DAYS = 90
OWNER_ONLY_FILE_MODE = 0o600
DEFAULT_BATCH_SIZE = 2000
ARCHIVABLE_STATUSES: tuple[str, ...] = ("CLOSED", "RESOLVED")
DEFAULT_GROUP_BY: tuple[str, ...] = ("agency", "status")

# Minimized analytical schema: excludes contacts_json (PII), owner, free-text fields, and dependencies_json.
MINIMIZED_SCHEMA: tuple[tuple[str, str], ...] = (
    ("id", "BIGINT"),
    ("tboh", "VARCHAR"),
    ("agency", "VARCHAR"),
    ("region", "VARCHAR"),
    ("priority", "VARCHAR"),
    ("intent", "VARCHAR"),
    ("confidence", "DOUBLE"),
    ("status", "VARCHAR"),
    ("queue", "VARCHAR"),
    ("slack", "DOUBLE"),
    ("sla", "VARCHAR"),
    ("score", "BIGINT"),
    ("lcd", "VARCHAR"),
    ("checkin", "VARCHAR"),
    ("theme", "VARCHAR"),
    ("bug", "VARCHAR"),
    ("created_at", "BIGINT"),
    ("updated_at", "BIGINT"),
    ("is_demo", "INTEGER"),
)

MINIMIZED_COLUMN_NAMES: tuple[str, ...] = tuple(name for name, _ in MINIMIZED_SCHEMA)
ALLOWED_GROUP_BY_COLUMNS: frozenset[str] = frozenset(MINIMIZED_COLUMN_NAMES)


class CountVerificationError(RuntimeError):
    """Raised when the exported Parquet row count does not match the SQLite source count."""


@dataclass(frozen=True)
class ArchiveResult:
    """Summary of a verified Parquet export."""

    source_count: int
    parquet_count: int
    cutoff_ms: int
    output_path: Path
    file_mode: str


class TicketSource(Protocol):
    """Read-only source yielding minimized archivable ticket batches within a consistent snapshot."""

    @contextmanager
    def open_archivable_batches(
        self, cutoff_ms: int, batch_size: int = DEFAULT_BATCH_SIZE
    ) -> Iterator[tuple[int, Iterator[list[tuple[Any, ...]]]]]:
        ...


class ParquetSink(Protocol):
    """Destination that writes ZSTD Parquet, enforces permissions, and verifies row counts."""

    def write_and_verify(
        self,
        batches: Iterable[Sequence[tuple[Any, ...]]],
        expected_count: int,
        output_path: Path,
    ) -> int:
        ...


def validate_non_negative_int(value: int, label: str) -> int:
    """Validate that a parameter is a non-negative integer (rejecting booleans)."""
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f"{label} must be a non-negative integer")
    return value


def compute_cutoff_ms(
    now_ms: int | None = None, retention_days: int = DEFAULT_RETENTION_DAYS
) -> int:
    """Compute the strict millisecond cutoff timestamp (updated_at < cutoff_ms means > retention_days old)."""
    validated_days = validate_non_negative_int(retention_days, "retention_days")
    reference_ms = int(time.time() * 1000) if now_ms is None else validate_non_negative_int(now_ms, "now_ms")
    return reference_ms - validated_days * MS_PER_DAY


def validate_group_by(group_by: Sequence[str]) -> tuple[str, ...]:
    """Validate aggregate grouping columns against the minimized column allowlist."""
    if not group_by:
        raise ValueError("group_by must contain at least one column")
    normalized: list[str] = []
    for raw_col in group_by:
        col = raw_col.strip()
        if col not in ALLOWED_GROUP_BY_COLUMNS:
            raise ValueError(f"Unsupported group_by column: {raw_col!r}")
        if col not in normalized:
            normalized.append(col)
    return tuple(normalized)


def _escape_sql_path(path: Path) -> str:
    """Escape single quotes in a filesystem path for DuckDB SQL string literals."""
    return str(path).replace("'", "''")


@contextmanager
def _open_duckdb() -> Iterator[duckdb.DuckDBPyConnection]:
    """Open an isolated in-memory DuckDB connection and ensure it is closed."""
    conn = duckdb.connect(":memory:")
    try:
        yield conn
    finally:
        conn.close()


class SqliteTicketReader:
    """Read-only SQLite reader selecting minimized closed/resolved tickets older than cutoff_ms."""

    def __init__(self, db_path: Path | str) -> None:
        self._db_path = Path(db_path)

    @contextmanager
    def open_archivable_batches(
        self, cutoff_ms: int, batch_size: int = DEFAULT_BATCH_SIZE
    ) -> Iterator[tuple[int, Iterator[list[tuple[Any, ...]]]]]:
        validate_non_negative_int(batch_size, "batch_size")
        if batch_size <= 0:
            raise ValueError("batch_size must be positive")
        if not self._db_path.is_file():
            raise FileNotFoundError(f"SQLite database not found: {self._db_path}")

        db_uri = f"{self._db_path.resolve().as_uri()}?mode=ro"
        conn = sqlite3.connect(db_uri, uri=True)
        try:
            conn.execute("PRAGMA query_only = ON")
            # Hold one read transaction across COUNT(*) and SELECT so WAL readers see one snapshot.
            conn.execute("BEGIN")
            status_placeholders = ", ".join("?" for _ in ARCHIVABLE_STATUSES)
            where_sql = f"UPPER(status) IN ({status_placeholders}) AND updated_at < ?"
            params: tuple[Any, ...] = (*ARCHIVABLE_STATUSES, cutoff_ms)

            count_row = conn.execute(f"SELECT COUNT(*) FROM tickets WHERE {where_sql}", params).fetchone()
            source_count = int(count_row[0]) if count_row is not None else 0

            columns_sql = ", ".join(MINIMIZED_COLUMN_NAMES)
            cursor = conn.execute(
                f"SELECT {columns_sql} FROM tickets WHERE {where_sql} ORDER BY id ASC",
                params,
            )

            def _iter_batches() -> Iterator[list[tuple[Any, ...]]]:
                while True:
                    batch = cursor.fetchmany(batch_size)
                    if not batch:
                        break
                    yield batch

            yield source_count, _iter_batches()
        finally:
            conn.close()


class DuckDbParquetWriter:
    """Writes minimized ticket batches via DuckDB to an owner-only ZSTD Parquet file with verification."""

    def write_zstd_to_path(
        self, batches: Iterable[Sequence[tuple[Any, ...]]], target_path: Path
    ) -> None:
        """Load batches into an in-memory DuckDB table and write a ZSTD-compressed Parquet file."""
        with _open_duckdb() as duck_conn:
            columns_ddl = ", ".join(f"{name} {dtype}" for name, dtype in MINIMIZED_SCHEMA)
            duck_conn.execute(f"CREATE TABLE archived_tickets ({columns_ddl})")

            placeholders = ", ".join("?" for _ in MINIMIZED_SCHEMA)
            insert_sql = f"INSERT INTO archived_tickets VALUES ({placeholders})"
            for batch in batches:
                if batch:
                    duck_conn.executemany(insert_sql, batch)

            escaped = _escape_sql_path(target_path)
            duck_conn.execute(f"COPY archived_tickets TO '{escaped}' (FORMAT PARQUET, COMPRESSION 'ZSTD')")

    def count_parquet_rows(self, parquet_path: Path) -> int:
        """Count rows in a Parquet file via DuckDB."""
        with _open_duckdb() as duck_conn:
            escaped = _escape_sql_path(parquet_path)
            row = duck_conn.execute(f"SELECT COUNT(*) FROM read_parquet('{escaped}')").fetchone()
            return int(row[0]) if row is not None else 0

    def write_and_verify(
        self,
        batches: Iterable[Sequence[tuple[Any, ...]]],
        expected_count: int,
        output_path: Path,
    ) -> int:
        """Write to a 0o700 staging directory, verify row count, set 0o600, and replace atomically."""
        if output_path.exists() and output_path.is_dir():
            raise IsADirectoryError(f"Output path is a directory: {output_path}")

        output_path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=output_path.parent, prefix=".archive_tmp_") as tmp_dir:
            staged_path = Path(tmp_dir) / "archive.parquet"
            self.write_zstd_to_path(batches, staged_path)
            os.chmod(staged_path, OWNER_ONLY_FILE_MODE)

            parquet_count = self.count_parquet_rows(staged_path)
            if parquet_count != expected_count:
                raise CountVerificationError(
                    f"Parquet row count ({parquet_count}) does not match SQLite count ({expected_count})"
                )

            os.replace(staged_path, output_path)
            os.chmod(output_path, OWNER_ONLY_FILE_MODE)
            return parquet_count


def export_archive(
    db_path: Path | str,
    output_path: Path | str,
    *,
    retention_days: int = DEFAULT_RETENTION_DAYS,
    now_ms: int | None = None,
    batch_size: int = DEFAULT_BATCH_SIZE,
    source: TicketSource | None = None,
    writer: ParquetSink | None = None,
) -> ArchiveResult:
    """Export minimized closed/resolved tickets updated > retention_days ago without modifying SQLite."""
    cutoff_ms = compute_cutoff_ms(now_ms=now_ms, retention_days=retention_days)
    target_path = Path(output_path)
    ticket_source = source if source is not None else SqliteTicketReader(db_path)
    parquet_writer = writer if writer is not None else DuckDbParquetWriter()

    with ticket_source.open_archivable_batches(cutoff_ms, batch_size=batch_size) as (source_count, batches):
        parquet_count = parquet_writer.write_and_verify(batches, source_count, target_path)

    mode = stat.S_IMODE(os.stat(target_path).st_mode)
    return ArchiveResult(
        source_count=source_count,
        parquet_count=parquet_count,
        cutoff_ms=cutoff_ms,
        output_path=target_path,
        file_mode=oct(mode),
    )


def query_aggregate_counts(
    parquet_path: Path | str,
    group_by: Sequence[str] = DEFAULT_GROUP_BY,
) -> list[dict[str, Any]]:
    """Run an aggregate COUNT(*) query on an exported Parquet file using allowlisted columns."""
    path = Path(parquet_path)
    if not path.is_file():
        raise FileNotFoundError(f"Parquet file not found: {path}")

    validated_cols = validate_group_by(group_by)
    cols_sql = ", ".join(validated_cols)
    escaped = _escape_sql_path(path)

    with _open_duckdb() as duck_conn:
        rows = duck_conn.execute(
            f"SELECT {cols_sql}, COUNT(*) AS ticket_count "
            f"FROM read_parquet('{escaped}') "
            f"GROUP BY {cols_sql} "
            f"ORDER BY {cols_sql}"
        ).fetchall()

    return [
        {**dict(zip(validated_cols, row[:-1])), "ticket_count": int(row[-1])}
        for row in rows
    ]


def build_parser() -> argparse.ArgumentParser:
    """Construct the CLI argument parser."""
    parser = argparse.ArgumentParser(
        description=(
            "Export minimized CLOSED/RESOLVED synthetic tickets updated >90 days ago "
            "from read-only SQLite to owner-only DuckDB ZSTD Parquet."
        )
    )
    parser.add_argument("--db", type=Path, help="Path to source SQLite database (opened read-only).")
    parser.add_argument("-o", "--output", type=Path, help="Destination ZSTD Parquet file path.")
    parser.add_argument(
        "--days",
        type=int,
        default=DEFAULT_RETENTION_DAYS,
        help=f"Minimum age in days since updated_at (default: {DEFAULT_RETENTION_DAYS}).",
    )
    parser.add_argument(
        "--now-ms",
        type=int,
        default=None,
        help="Optional reference epoch timestamp in milliseconds for deterministic cutoff.",
    )
    parser.add_argument(
        "--aggregate",
        action="store_true",
        help="Run an aggregate COUNT(*) query on the exported Parquet file.",
    )
    parser.add_argument(
        "--query",
        type=Path,
        default=None,
        help="Run standalone aggregate COUNT(*) query against an existing Parquet file.",
    )
    parser.add_argument(
        "--group-by",
        type=str,
        default=None,
        help="Comma-separated minimized columns for aggregate counts (default: agency,status).",
    )
    return parser


def _parse_group_by_arg(raw_group_by: str | None) -> tuple[str, ...]:
    if raw_group_by is None:
        return DEFAULT_GROUP_BY
    parts = [part.strip() for part in raw_group_by.split(",") if part.strip()]
    return validate_group_by(parts)


def main(argv: Sequence[str] | None = None) -> int:
    """CLI entrypoint returning a POSIX exit code."""
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.query is not None and (args.db is not None or args.output is not None):
        parser.error("--query cannot be combined with --db or --output")
    if args.db is None and args.query is None:
        parser.error("Provide --db and --output to export, or --query to aggregate an existing Parquet file")
    if args.db is not None and args.output is None:
        parser.error("--output is required when --db is specified")

    try:
        if args.query is not None:
            cols = _parse_group_by_arg(args.group_by)
            aggregates = query_aggregate_counts(args.query, group_by=cols)
            print(
                json.dumps(
                    {
                        "parquet_path": str(args.query),
                        "group_by": list(cols),
                        "aggregates": aggregates,
                    }
                )
            )
            return 0

        run_aggregate = bool(args.aggregate or args.group_by is not None)
        cols = _parse_group_by_arg(args.group_by) if run_aggregate else ()

        result = export_archive(
            db_path=args.db,
            output_path=args.output,
            retention_days=args.days,
            now_ms=args.now_ms,
        )
        summary: dict[str, Any] = {
            "source_count": result.source_count,
            "parquet_count": result.parquet_count,
            "cutoff_ms": result.cutoff_ms,
            "output_path": str(result.output_path),
            "file_mode": result.file_mode,
        }
        if run_aggregate:
            summary["group_by"] = list(cols)
            summary["aggregates"] = query_aggregate_counts(result.output_path, group_by=cols)

        print(json.dumps(summary))
        return 0
    except (FileNotFoundError, IsADirectoryError, ValueError, CountVerificationError, sqlite3.Error, duckdb.Error) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
