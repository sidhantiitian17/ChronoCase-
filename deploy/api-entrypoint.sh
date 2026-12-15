#!/bin/sh
# Starts the API container: create or update tables, seed only an empty database, then serve.
set -eu
: "${DATABASE_URL:?DATABASE_URL is not set}"
: "${JWT_SECRET:?JWT_SECRET is not set}"

npx prisma db push --skip-generate

if [ "$(psql "$DATABASE_URL" -Atc 'SELECT count(*) FROM "Organization"')" = "0" ]; then
  echo "Empty database: seeding the demo organisation, agencies, users and journey tickets"
  npm run seed
  if [ "${SEED_BULK:-0}" = "1" ]; then
    echo "Loading 55,000 synthetic tickets"
    node ../../packages/engines/scripts/seed-55k.mjs
  fi
else
  echo "Database already seeded; leaving the data as it is"
fi

exec node src/server.mjs
