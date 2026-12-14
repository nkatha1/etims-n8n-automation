#!/usr/bin/env bash
# Plays the whole story: five invoices, a duplicate, two retry rounds,
# then the daily summary email. Run it after `docker compose up -d`.
set -euo pipefail

N8N_URL="${N8N_URL:-http://localhost:5678}"
SAMPLES="$(cd "$(dirname "$0")/../samples" && pwd)"
RETRY_WAIT="${RETRY_WAIT:-10}"

post() {
  curl -s -w '\n   -> HTTP %{http_code}\n' -X POST -H 'Content-Type: application/json' "$@"
}

echo "== Sending sample invoices to $N8N_URL/webhook/etims/invoice"
for file in "$SAMPLES"/*.json; do
  echo
  echo "-- $(basename "$file")"
  post --data @"$file" "$N8N_URL/webhook/etims/invoice"
done

echo
echo "-- Sending INV-1001 again (should be refused as a duplicate)"
post --data @"$SAMPLES/01-valid-cash-sale.json" "$N8N_URL/webhook/etims/invoice"

for round in 1 2; do
  echo
  echo "== Retry round $round"
  post "$N8N_URL/webhook/etims/retry-now"
  sleep "$RETRY_WAIT"
done

echo
echo "== Sending the daily summary email now"
post "$N8N_URL/webhook/etims/summary-now"

echo
echo "Done. Open http://localhost:8025 to read the summary email,"
echo "and http://localhost:5678 to see each run under Executions."
