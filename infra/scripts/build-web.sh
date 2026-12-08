#!/usr/bin/env bash
# Office mail – build the web app on the server without installing Node (uses a temporary Node 22 container).
# Run from infra/:   ./scripts/build-web.sh      (then nothing else: nginx serves frontend/dist directly)
set -euo pipefail
cd "$(dirname "$0")/../../frontend"
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD":/app -w /app node:22-alpine \
  sh -c "npm ci --no-audit --no-fund && npm run build"
echo "Built: $(ls dist | wc -l) files in frontend/dist"
