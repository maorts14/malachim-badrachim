#!/usr/bin/env sh
set -eu

root="$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)"
cd "$root"

test -f secrets/firebase-service-account.json

docker compose --env-file .env -f docker-compose.integration.yml config --quiet
docker compose --env-file .env -f docker-compose.integration.yml pull
docker compose --env-file .env -f docker-compose.integration.yml up -d --remove-orphans
docker compose --env-file .env -f docker-compose.integration.yml ps
