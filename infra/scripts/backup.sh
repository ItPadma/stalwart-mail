cd ~/projects/office-email/infra
docker compose stop stalwart keycloak
docker compose exec -T postgres pg_dump -U stalwart -d stalwart -Fc > ~/backups/staging/stalwart-db.dump
docker compose exec -T postgres pg_dump -U stalwart -d keycloak -Fc > ~/backups/staging/keycloak-db.dump
docker run --rm -v infra_stalwart-data:/data -v ~/backups/staging:/backup alpine tar czf /backup/stalwart-data.tar.gz -C /data .
docker run --rm -v infra_stalwart-etc:/data -v ~/backups/staging:/backup alpine tar czf /backup/stalwart-etc.tar.gz -C /data .
docker compose start stalwart keycloak
docker compose restart nginx
restic backup ~/backups/staging --repo ~/backups/restic-repo
restic snapshots --repo ~/backups/restic-repo
