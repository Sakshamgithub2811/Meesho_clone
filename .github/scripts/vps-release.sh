#!/usr/bin/env bash
set -euo pipefail

# Run from the release checkout with its Compose environment already installed.
# Build while the current services are still serving. A failed migration keeps
# the running containers in place.
run_prisma() {
  docker compose run --rm --no-deps -T backend ./node_modules/.bin/prisma "$@"
}

docker compose build
migrate_output=""
if ! migrate_output=$(run_prisma migrate deploy 2>&1); then
  printf '%s\n' "$migrate_output" >&2
  if [[ "$migrate_output" == *"P3005"* ]]; then
    echo "Existing database has no Prisma migration history (P3005); baselining 20261210040000_core_baseline..." >&2
    if run_prisma migrate resolve --applied 20261210040000_core_baseline &&
       run_prisma migrate deploy; then
      migrate_output=""
    else
      echo "Migration failed. The new release was not started. Check the database migration history before retrying." >&2
      exit 1
    fi
  else
    echo "Migration failed. The new release was not started. Check the database migration history before retrying." >&2
    exit 1
  fi
else
  printf '%s\n' "$migrate_output"
fi

docker compose up --detach --no-build --force-recreate --remove-orphans

is_ready() {
  local status
  status=$(curl --silent --show-error --max-time 3 --output /dev/null --write-out '%{http_code}' "$1") &&
    [[ "$status" == 200 ]]
}

# Check dependencies through the backend and the storefront reverse proxy.
for ((attempt = 1; attempt <= 15; attempt++)); do
  if is_ready http://127.0.0.1:5000/api/readiness &&
     is_ready http://127.0.0.1:3000/api/readiness &&
     is_ready http://127.0.0.1:3000/; then
    exit 0
  fi
  sleep 2
done

echo "Release readiness check failed. Backend and frontend logs follow." >&2
docker compose logs --tail=80 backend frontend >&2 || true
exit 1
