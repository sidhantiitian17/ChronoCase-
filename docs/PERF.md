# ChronoCase · performance on 55,000 tickets

These are measurements from one test run, not a benchmark or a production capacity claim. Rerun them on your own machine with the script below before quoting them anywhere else.

## How to rerun

```bash
./scripts/setup.sh --bulk          # API on :4000 with the demo seed plus 55,000 synthetic tickets
node scripts/perf.mjs              # 20 timed runs per request, 5 for the export
node scripts/perf.mjs --base http://127.0.0.1:4000 --runs 50 --export-runs 10 --json perf.json
```

The script signs in as the demo agent (Tariq) and the demo lead (Vikram), sends one warm-up request per row, then times only `GET` requests, so it changes no data. It prints the median and the 95th percentile in milliseconds. It reports the rows each request returned, and stops with an error if any request fails.

## Results, 15 Dec 2026 (latest)

Build: API `claude/backend@5381864` with engines `claude/engines@ee91e79` and web `dot/frontend@e8a33ed`, set up with `./scripts/setup.sh --no-docker --bulk` on a fresh database, then 7 timed runs per request (3 for the export). 55,010 tickets on about 29,600 booking cases, all in one organisation. Clock frozen at 17 Dec 2026 08:00 UTC. Hash n-gram embedder (the sandbox can't download FastEmbed).

Machine: cloud sandbox, 4 vCPU (Intel Xeon 2.3 GHz), Node 22.23, PostgreSQL 16 on the same machine, default Postgres settings. Timings are measured from the client, on loopback, so they include HTTP and JSON but no network.

| Request | Median ms | p95 ms | Result |
|---|---:|---:|---|
| Unassigned (triage), first page of 50 | 25.0 | 28.7 | 362 matching |
| My queue (agent), first page | 34.2 | 34.9 | 15,233 matching |
| Queue view, first page | 30.0 | 33.7 | 794 matching |
| Escalations, first page | 6.0 | 7.3 | 3 matching |
| All tickets, first page | 14.6 | 16.2 | 55,010 matching |
| All tickets, page at offset 50,000 | 93.5 | 95.9 | deep paging |
| Region MEA | 18.6 | 19.7 | 36,709 matching |
| Intent REFUND | 19.1 | 28.6 | 20,708 matching |
| Linked-case view, booking TBOH-77419 | 7.3 | 8.1 | 3 tickets |
| Largest page (500 rows) | 104.2 | 106.8 | |
| Insights themes (lead) | 14.7 | 16.7 | 8 themes |
| Full CSV export (lead, streamed) | 276.5 | 293.1 | 55,010 rows, 10.1 MB |

### What the numbers say

- **Queue views stay well under 100 ms at 55K.** First pages take 15–35 ms. Deep paging to offset 50,000 takes about 90 ms because Postgres still walks the skipped rows; keyset paging would fix that if queues ever grow far past this.
- **The export is uncapped and fast.** All 55,010 rows stream straight from Postgres `COPY` in about 0.3 s, in constant memory.
- **Insights is cached.** Building themes for a 14-day window takes 250–400 ms. The API keeps the last report per organisation and window and rebuilds it only when a ticket in the window is added, removed or edited, so repeat views take about 15 ms.
- **Booking and intent filters are indexed.** The linked-case view now takes about 7 ms (it was about 150 ms before the API added indexes on booking reference and booking case), and the intent filter about 19 ms (was about 60 ms).
- Counts differ slightly from the earlier run because bulk tickets are now routed with the organisation's own routing table, which leaves some open tickets in triage, and because escalations now hold only real escalations.

## Earlier runs

### Earlier run on `ef3d441`

Build: API `claude/backend@ef3d441` with engines `claude/engines` (themes cache included) and web `dot/frontend@d981c63`, set up with `./scripts/setup.sh --no-docker --bulk` on a fresh database. 55,010 tickets on about 29,600 booking cases, all in one organisation. Clock frozen at 17 Dec 2026 08:00 UTC. Hash n-gram embedder (the sandbox can't download FastEmbed).

Machine: cloud sandbox, 4 vCPU (Intel Xeon 2.3 GHz), Node 22.23, PostgreSQL 16 on the same machine, default Postgres settings. Timings are measured from the client, on loopback, so they include HTTP and JSON but no network.

| Request | Median ms | p95 ms | Result |
|---|---:|---:|---|
| Unassigned (triage), first page of 50 | 23.4 | 27.5 | 202 matching |
| My queue (agent), first page | 25.5 | 62.3 | 18,049 matching |
| Queue view, first page | 32.1 | 50.4 | 794 matching |
| Escalations, first page | 21.1 | 24.4 | 540 matching |
| All tickets, first page | 20.3 | 25.8 | 55,010 matching |
| All tickets, page at offset 50,000 | 72.3 | 92.3 | deep paging |
| Region MEA | 24.3 | 72.5 | 36,709 matching |
| Intent REFUND | 61.7 | 75.6 | 20,708 matching |
| Linked-case view, booking TBOH-77419 | 144.2 | 161.0 | 3 tickets |
| Largest page (500 rows) | 71.1 | 83.2 | |
| Insights themes (lead) | 15.1 | 112.3 | 8 themes |
| Full CSV export (lead, streamed) | 281.3 | 298.7 | 55,010 rows, 10.3 MB |

On API `9afe0a2` without the themes cache, the same script gave Insights themes 276 ms median (402 ms p95) and the export 262 ms median. The queue numbers were within a few milliseconds of the table above.
