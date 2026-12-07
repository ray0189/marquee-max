#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.docker/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"

finish() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "Check failed. Make sure Docker Desktop and Marquee Max are running."
  fi
  if [ -t 0 ]; then read -r -p "Press Return to close..." || true; fi
}
trap finish EXIT

echo "Checking Marquee Max (no settings will be changed)..."
docker info >/dev/null
docker compose -p marquee-max ps
docker compose -p marquee-max exec -T api python -c '
import os, urllib.request
with urllib.request.urlopen("http://localhost:8000/api/health", timeout=10) as response:
    if response.status != 200:
        raise SystemExit("API health check failed")
print("API is responding.")
relay = os.environ.get("TORBOX_RELAY_FALLBACK", "false").lower() in ("true", "1", "yes", "on")
print("Active TorBox relay fallback: " + ("enabled" if relay else "disabled"))
'
echo "Status check finished. Play a title in your browser to confirm video playback."
echo "Viewer URL: http://localhost:8080"
echo "Admin URL: http://localhost:8081/admin"
echo "These URLs work on this Mac. For another device, use a viewer invite with your configured public address."
