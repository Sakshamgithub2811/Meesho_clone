#!/usr/bin/env bash
set -euo pipefail

# Run from the release checkout with its Compose environment already installed.
# Build while the current services are still serving. A failed migration keeps
# the running containers in place.
docker compose build
if ! docker compose run --rm --no-deps -T backend ./node_modules/.bin/prisma migrate deploy; then
  echo "Migration failed. The new release was not started. Check the database migration history before retrying." >&2
  exit 1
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
