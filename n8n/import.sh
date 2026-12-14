#!/bin/sh
# One-time setup that runs before n8n starts:
#   1. builds the Postgres and SMTP credentials from environment variables
#   2. imports the three eTIMS workflows
#   3. publishes them so their webhooks and schedules go live
# It runs again only if the marker file is removed or FORCE_REIMPORT=true.
set -e

SETUP_DIR="${SETUP_DIR:-/setup}"
N8N_HOME="${N8N_USER_FOLDER:-/home/node}/.n8n"
MARKER="$N8N_HOME/.etims-imported"

if [ -f "$MARKER" ] && [ "$FORCE_REIMPORT" != "true" ]; then
  echo "[setup] Workflows already imported. Set FORCE_REIMPORT=true to import again."
  exit 0
fi

mkdir -p "$N8N_HOME"
TMP_CREDS="$(mktemp)"
trap 'rm -f "$TMP_CREDS"' EXIT

echo "[setup] Importing credentials..."
node "$SETUP_DIR/render-credentials.js" "$SETUP_DIR/credentials/credentials.template.json" > "$TMP_CREDS"
n8n import:credentials --input="$TMP_CREDS"

echo "[setup] Importing workflows..."
n8n import:workflow --separate --input="$SETUP_DIR/workflows"

echo "[setup] Publishing workflows..."
for id in etimsIntake00001 etimsRetry000001 etimsSummary0001; do
  n8n publish:workflow --id="$id"
done

touch "$MARKER"
echo "[setup] Done."
