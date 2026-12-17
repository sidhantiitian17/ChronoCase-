#!/usr/bin/env bash
# One-command local setup for ChronoCase.
#
#   ./scripts/setup.sh            first run: makes local .env files with fresh random secrets,
#                                 starts PostgreSQL 16 in Docker, installs, creates the schema,
#                                 seeds the demo data, then runs the API (:4000) and web (:3101)
#   ./scripts/setup.sh --bulk     also loads the 55,000-ticket synthetic dataset (Problem 6 demo)
#   ./scripts/setup.sh --reseed   wipe and reseed the demo data on a later run
#   ./scripts/setup.sh --no-docker  use your own PostgreSQL 16: export DATABASE_URL first
#   ./scripts/setup.sh --no-start   set everything up but do not start the servers
#
# Secrets are generated on this machine and written only to gitignored .env files.
# Demo login is passwordless and loopback-only: never expose this setup to a network.
set -euo pipefail
cd "$(dirname "$0")/.."

BULK=0 RESEED=0 DOCKER=1 START=1
for arg in "$@"; do
  case "$arg" in
    --bulk) BULK=1 ;;
    --reseed) RESEED=1 ;;
    --no-docker) DOCKER=0 ;;
    --no-start) START=0 ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg (try --help)"; exit 2 ;;
  esac
done

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
need() { command -v "$1" >/dev/null 2>&1 || { echo "Missing $1. $2"; exit 1; }; }
rand_hex() { node -e "process.stdout.write(require('crypto').randomBytes($1).toString('hex'))"; }

need node "Install Node.js 22 or newer."
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' \
  || { echo "Node.js 22 or newer is needed (found $(node -v))."; exit 1; }
need npm "npm ships with Node.js."

FIRST_RUN=0
if [ "$DOCKER" = 1 ]; then
  need docker "Install Docker, or run with --no-docker and DATABASE_URL set to your own PostgreSQL 16."
  if [ ! -f .env ]; then
    say "Writing .env for the local database (random password, gitignored)"
    umask 077
    { echo "POSTGRES_USER=chronocase"; printf '%s=%s\n' POSTGRES_PASSWORD "$(rand_hex 16)"; echo "POSTGRES_DB=chronocase"; } > .env
  fi
  if grep -qE '^[A-Z_]+=<' .env; then
    echo "Your .env still has a placeholder such as <set-locally>. Fill it in, or delete .env and rerun to get generated values."
    exit 1
  fi
  # docker-compose.yml needs JWT_SECRET even to start only the database; older setups didn't write it.
  if ! grep -q '^JWT_SECRET=' .env; then
    (umask 077; printf '%s=%s\n' JWT_SECRET "$(rand_hex 32)" >> .env)
  fi
  set -a; . ./.env; set +a
  DB_URL="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@127.0.0.1:${DB_PORT:-5432}/${POSTGRES_DB:-chronocase}"
  say "Starting PostgreSQL 16"
  docker compose up -d --wait db
else
  : "${DATABASE_URL:?With --no-docker, export DATABASE_URL=postgresql://user:password@host:5432/chronocase first}"
  DB_URL="$DATABASE_URL"
fi

if [ ! -f apps/api/.env ]; then
  say "Writing apps/api/.env (fresh JWT secret, frozen demo clock, gitignored)"
  umask 077
  cat > apps/api/.env <<EOF
DATABASE_URL=$DB_URL
JWT_SECRET=${JWT_SECRET:-$(rand_hex 32)}
CLOCK_NOW=2026-12-17T08:00:00.000Z
CHRONOCASE_SIM=1
SUPPLIER_PORTAL_REPLIES=1
PORT=4000
SLA_SWEEP_MS=60000
EOF
  FIRST_RUN=1
fi
set -a; . ./apps/api/.env; set +a

export ONNXRUNTIME_NODE_INSTALL_CUDA="${ONNXRUNTIME_NODE_INSTALL_CUDA:-skip}"
say "Installing dependencies"
for dir in packages/shared packages/engines apps/api apps/web; do
  [ -f "$dir/package.json" ] || continue
  if [ -f "$dir/package-lock.json" ]; then (cd "$dir" && npm ci --no-audit --no-fund --loglevel=error)
  else (cd "$dir" && npm install --no-audit --no-fund --loglevel=error); fi
done

say "Creating the database schema"
(cd apps/api && npx prisma generate >/dev/null && npm run --silent db:push)

if [ "$FIRST_RUN" = 1 ] || [ "$RESEED" = 1 ]; then
  say "Seeding the demo agencies, users and journey tickets"
  (cd apps/api && npm run --silent seed)
  if [ "$BULK" = 1 ]; then
    say "Loading 55,000 synthetic tickets (about 5 seconds)"
    (cd packages/engines && npm run --silent seed:55k)
  fi
elif [ "$BULK" = 1 ]; then
  echo "Skipping the bulk load: the database is already seeded. Add --reseed to start fresh with --bulk."
fi

if [ -f apps/web/package.json ]; then
  say "Building the web app"
  (cd apps/web && CHRONOCASE_API_ORIGIN="http://127.0.0.1:${PORT:-4000}" npm run --silent build)
fi

if [ "$START" = 0 ]; then
  say "Ready. Start the API with: (cd apps/api && npm start)"
  exit 0
fi

port_busy() { node -e "const s=require('net').createServer().once('error',()=>process.exit(0)).once('listening',()=>s.close(()=>process.exit(1))).listen($1,'127.0.0.1')"; }
for p in "${PORT:-4000}" 3101; do
  if port_busy "$p"; then echo "Port $p is already in use. Stop whatever is running there, or set PORT in apps/api/.env."; exit 1; fi
done

say "Starting the API on http://127.0.0.1:${PORT:-4000}"
(cd apps/api && exec npm start) &
API_PID=$!
trap 'kill $API_PID 2>/dev/null; [ -n "${WEB_PID:-}" ] && kill $WEB_PID 2>/dev/null; exit 0' INT TERM EXIT
API_UP=0
for _ in $(seq 1 30); do
  kill -0 $API_PID 2>/dev/null || break
  if node -e "fetch('http://127.0.0.1:${PORT:-4000}/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"; then API_UP=1; break; fi
  sleep 1
done
[ "$API_UP" = 1 ] || { echo "The API did not start. See the messages above."; exit 1; }

if [ -f apps/web/package.json ]; then
  say "Starting the web app on http://127.0.0.1:3101 (Ctrl+C stops both)"
  (cd apps/web && CHRONOCASE_API_ORIGIN="http://127.0.0.1:${PORT:-4000}" exec npm start -- --hostname 127.0.0.1 --port 3101) &
  WEB_PID=$!
  echo "Demo accounts (no password): agency.dxb@alriyadh.ae, tariq.agent@tbo.com, priya.em@tbo.com, vikram.lead@tbo.com"
  wait $WEB_PID
else
  wait $API_PID
fi
