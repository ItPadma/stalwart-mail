#!/bin/bash
# Runs ONCE, on the very first start of an empty database folder.
# Makes the Keycloak and archive databases (the "stalwart" one is made by the image itself).
set -euo pipefail
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres \
  -v kcpw="$KEYCLOAK_DB_PASSWORD" -v arpw="$ARCHIVE_DB_PASSWORD" <<'SQL'
CREATE USER keycloak WITH PASSWORD :'kcpw';
CREATE DATABASE keycloak OWNER keycloak;
CREATE USER mail_archive WITH PASSWORD :'arpw';
CREATE DATABASE mail_archive OWNER mail_archive;
SQL
echo "office mail: keycloak and mail_archive databases created"
