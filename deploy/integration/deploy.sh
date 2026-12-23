#!/usr/bin/env sh
set -eu

root="$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)"
cd "$root"

: "${RESCUE_BACKEND_IMAGE:?RESCUE_BACKEND_IMAGE must be set in .env}"
: "${RESCUE_ADMIN_IMAGE:?RESCUE_ADMIN_IMAGE must be set in .env}"
test -f secrets/firebase-service-account.json

docker compose --env-file .env -f docker-compose.integration.yml pull
docker compose --env-file .env -f docker-compose.integration.yml up -d --remove-orphans
docker compose --env-file .env -f docker-compose.integration.yml ps
