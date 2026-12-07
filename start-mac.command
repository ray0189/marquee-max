#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.docker/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"

# Keep Finder's Terminal window readable when startup fails.
finish() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo ""
    echo "Startup did not finish. Read the message above, fix it, then double-click this file again."
    if [ -t 0 ]; then read -r -p "Press Return to close..." || true; fi
  fi
}
trap finish EXIT

echo "Starting Marquee Max. The first build can take several minutes."

if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  echo "Install Docker Desktop for Mac, open it, then run this launcher again."
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  open -a Docker
  echo "Waiting for Docker Desktop..."
  ready=false
  for ((i=0; i<120; i++)); do
    if docker info >/dev/null 2>&1; then ready=true; break; fi
    sleep 2
  done
  if [ "$ready" != true ]; then
    echo "Docker is not ready. Finish its setup, then run this launcher again."
    exit 1
  fi
fi

# Preserve existing settings and generate private service credentials only once.
umask 077
touch .env
for key in POSTGRES_PASSWORD MEILI_MASTER_KEY; do
  if ! grep -q "^${key}=" .env; then
    printf '\n%s=%s\n' "$key" "$(openssl rand -hex 32)" >> .env
  fi
done
docker compose -p marquee-max up -d --build --wait --wait-timeout 240
echo "Marquee Max is running. Admin: http://localhost:8081/admin"
echo "Viewer: http://localhost:8080"
echo "In admin: choose a password, add your TMDB and TorBox keys, then create your own viewer invite."
echo "For help testing, share the viewer invite and any error message; keep passwords and API keys private."
open "http://localhost:8081/admin"
