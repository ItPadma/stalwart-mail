#!/usr/bin/env bash
# Office email backup: databases + Stalwart volumes -> restic.
# Usage:  ~/projects/office-email/infra/scripts/backup.sh "note about this backup"
set -euo pipefail

INFRA_DIR="$(cd "$(dirname "$0")/.." && pwd)"
STAGING="$HOME/backups/staging"
REPO="$HOME/backups/restic-repo"
NOTE="${1:-manual}"

cd "$INFRA_DIR"
mkdir -p "$STAGING"

restart_services() {
  echo ">> Starting Stalwart and Keycloak again..."
  docker compose start stalwart keycloak
  sleep 20
  docker compose restart nginx
}
trap restart_services EXIT   # runs even if a step below fails

echo ">> Stopping Stalwart and Keycloak..."
docker compose stop stalwart keycloak

echo ">> Dumping databases..."
docker compose exec -T postgres pg_dump -U stalwart -d stalwart -Fc > "$STAGING/stalwart-db.dump"
docker compose exec -T postgres pg_dump -U stalwart -d keycloak -Fc > "$STAGING/keycloak-db.dump"

echo ">> Copying Stalwart volumes..."
docker run --rm -v infra_stalwart-data:/data -v "$STAGING":/backup alpine tar czf /backup/stalwart-data.tar.gz -C /data .
docker run --rm -v infra_stalwart-etc:/data -v "$STAGING":/backup alpine tar czf /backup/stalwart-etc.tar.gz -C /data .

restart_services
trap - EXIT

echo ">> Saving to restic (enter the repository password)..."
restic backup "$STAGING" --repo "$REPO" --tag "$(echo "$NOTE" | tr ' ' '-')"

echo ">> Done. Latest snapshots:"
restic snapshots --repo "$REPO" --latest 3