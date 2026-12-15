#!/bin/sh
set -e

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
API_DIR="$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)"
cd "$API_DIR"

./node_modules/.bin/prisma db push --skip-generate
node scripts/seed-if-empty.mjs
exec node src/server.mjs
