# Data path: exports, near-realtime sync and retention

This covers Problem 6 of the challenge: exports capped at about 3K rows, no realtime sync, API limits
and an archival tax. The brief asks for an export that isn't artificially capped at demo scale, a
documented path to large extracts and near-realtime sync, and a clear retention and archival stance.

Each section says what is **built and measured** in this repo, and what is **designed but not built**.

## 1. Uncapped export (built)

`GET /api/export/tickets.csv?from=&to=&status=` (LEAD role, `export:read`) streams every matching
ticket as CSV. The columns are listed in `EXPORT_COLUMNS` in `packages/shared/src/engines.mjs`.

- **How it works:** Postgres runs `COPY (SELECT …) TO STDOUT WITH CSV HEADER`, and `pg-copy-streams`
  pipes the bytes straight into the HTTP response. Rows are never collected in Node, so memory stays
  flat whatever the row count, and there is no page size or row cap.
- **Measured:** 55,008 rows in 187 ms with about a 10 MB heap delta, on the 55K seed with local
  Postgres 16 (`packages/engines/test/api.test.mjs` checks that the row count equals the table count).
- **Safety:** filters are validated with zod first (a bad status or date gets 400), then quoted with
  `escapeLiteral`, because `COPY` takes no bind parameters. One pooled connection per export (pool
  max 4) means a burst of exports can't starve the ticket API. The connection is released when the
  stream ends, errors or the client disconnects.

### Scaling to large extracts (designed)

| Size | Approach |
|---|---|
| Up to a few million rows | Same streamed `COPY`, run against a read replica, gzip on the wire (`Content-Encoding: gzip`) |
| Tens of millions | Async export job: `COPY … TO STDOUT` written to object storage, user gets a signed link when done; resumable by keyset ranges on `id` |
| Analytics | Point DuckDB at the Parquet cold tier (section 3) plus a nightly Parquet snapshot of the hot tier, instead of pulling CSVs |

Agency isolation carries through: a requester export would add `agencyId = <their agency>` on the
server, never from a query parameter. Today only LEAD can export.

## 2. Near-realtime sync

### Today (built)

There is no push channel yet. Every state change writes an append-only `CaseEvent`
(`CREATED`, `LINKED`, `SLA_CHANGED`, `TRANSFERRED`, …), and the UI fetches fresh data after each
action and on navigation. SLA bands move through the SLA sweep (`POST /api/ops/sla-sweep` and the
demo Simulation drawer), which recomputes slack and auto-escalates at 30 minutes or less.

### Design for push (not built)

The `CaseEvent` ledger already is the change feed, so realtime is fan-out, not new bookkeeping:

1. **Publish:** an `AFTER INSERT` trigger on `CaseEvent` runs `pg_notify('case_events', json)` with
   the event id, ticket id, agency id and type (well under NOTIFY's 8 KB payload limit).
2. **Fan out:** each API instance holds one `LISTEN case_events` connection and pushes events to
   browsers over Server-Sent Events at `GET /api/stream`. SSE fits because traffic is one-way
   server-to-client, works through proxies, and reconnects by itself.
3. **Scope:** the API filters each event against the connected user before sending it. A requester
   only gets their own agency's events, and internal events never go to requesters, the same rules
   as the REST routes.
4. **Resume:** the SSE `id` is the `CaseEvent` id. On reconnect the browser sends `Last-Event-ID`,
   and the API replays newer events from the table, so nothing is lost while a laptop sleeps.
5. **Scale out:** past one Postgres, swap NOTIFY for Redis Streams or NATS. For downstream systems
   (BI, data lake), stream changes from Postgres logical replication with Debezium. No polling of the
   ticket API is needed, which removes the per-update API charges the brief mentions.

Polling would stay as the fallback: a client that can't hold an SSE connection would ask for events
newer than its last `CaseEvent` id every 30 s (a new `?after=` parameter, not built yet).

## 3. Retention and archive (built)

**Stance for the demo:** Postgres is the hot tier and keeps every ticket with its full history.
Closed or resolved tickets older than 90 days are also copied to a ZSTD-compressed Parquet cold tier.

```bash
pip install duckdb
DATABASE_URL=… python3 packages/engines/scripts/archive_parquet.py --now 2026-12-17T08:00:00Z --summary
```

- Writes `archive/tickets_<cutoff>.parquet` plus a manifest with the row count, date range, byte size
  and sha256. The file is read back and checked before it replaces an earlier archive.
- Reads Postgres directly through DuckDB's postgres extension when it is available. Otherwise psql
  streams `COPY … TO STDOUT` into a temp CSV that DuckDB converts.
- **Measured:** 45,425 tickets in a 0.97 MB file in about 1 s on the 55K seed, about 21 bytes per
  ticket. `packages/engines/test/archive.test.mjs` checks the row count against Postgres.
- **Not done on purpose:** deleting archived rows from Postgres. That would also have to remove their
  comments, envelopes and case events, and the demo journeys rely on that history. In production the
  next step would be a monthly job that deletes archived rows after the manifest checks out, keeping
  `BookingCase` rows so linking still works.

Querying the cold tier needs no server:

```sql
-- duckdb
SELECT agency_code, intent, count(*) FROM 'archive/*.parquet' GROUP BY ALL ORDER BY 3 DESC;
```

The deck's cost case rests on this: Postgres plus Parquet files on cheap storage replaces a per-GB
archival add-on.
