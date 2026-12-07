#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.docker/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"

finish() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "Streaming settings could not be applied. Open Docker Desktop and try again."
    echo "If the app has not been installed yet, use start-mac.command first."
  fi
  if [ -t 0 ]; then read -r -p "Press Return to close..." || true; fi
}
trap finish EXIT

echo "Applying saved streaming settings. Current playback may briefly pause."
docker info >/dev/null
# Recreate rather than restart: Docker restart does not reload .env settings.
# Require existing images; first-time installation belongs to start-mac.command.
docker compose -p marquee-max up -d --no-build --pull never --force-recreate --wait --wait-timeout 120 api worker
echo "Streaming settings applied. Reopen the title and try playing again."
