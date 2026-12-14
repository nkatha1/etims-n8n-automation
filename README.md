# eTIMS Invoice Automation with n8n

Automatically submit sales invoices to **KRA eTIMS** (Kenya's Electronic Tax Invoice Management System). Bad invoices are caught before they reach KRA, outages are survived, nothing is sent twice, and finance gets an email at the end of each day.

Built with **n8n**, **PostgreSQL** and **Docker**. Runs fully offline against a mock eTIMS API, so anyone can try it in two minutes without a KRA sandbox account.

![Invoice intake workflow](docs/workflow-intake.png)

---

## The problem

Every VAT-registered business in Kenya has to send each sales invoice to KRA through eTIMS. Most small businesses do this by hand or with brittle scripts. Three things go wrong in practice:

1. **Bad data reaches KRA.** A mistyped PIN or a wrong tax code gets the invoice rejected, and nobody notices until the end of the month.
2. **eTIMS goes down.** Invoices sent during an outage are silently lost.
3. **Invoices get sent twice.** Someone retries by hand and the sale is recorded twice.

## What this project does

| Situation | What happens | HTTP response |
|---|---|---|
| Valid invoice | Sent to eTIMS, and the receipt number and signature are saved | `200` with the receipt |
| Invalid invoice | Rejected before calling KRA, with **every** problem listed at once | `422` with the errors |
| Same invoice sent again | Blocked, and the current status is returned | `409` |
| eTIMS is down | Retried 3 times, then saved to a retry queue | `202` queued |
| Still failing later | Retried every 15 minutes, then moved to a **dead-letter** queue for a person | — |
| End of the day | Summary email with totals, VAT and every invoice that needs attention | — |

Every invoice and every call to eTIMS is written to Postgres, so there's a full audit trail.

## Architecture

```mermaid
flowchart LR
    POS[POS / ERP / script] -->|POST invoice JSON| W1

    subgraph n8n
      W1[1 · Invoice intake<br/>validate → dedupe → submit]
      W2[2 · Retry queue<br/>every 15 min]
      W3[3 · Daily summary<br/>6 PM Nairobi]
    end

    W1 -->|OSCU saveTrnsSalesOsdc| E[(eTIMS API<br/>mock or KRA sandbox)]
    W2 --> E
    W1 --> DB[(PostgreSQL<br/>invoices + submission_log)]
    W2 --> DB
    W3 --> DB
    W3 -->|SMTP| M[Finance inbox<br/>Mailpit locally]
```

| Workflow | Trigger | Job |
|---|---|---|
| **eTIMS 1 – Invoice intake** | `POST /webhook/etims/invoice` | Validate, save once, submit, record the outcome |
| **eTIMS 2 – Retry failed submissions** | Every 15 min, or `POST /webhook/etims/retry-now` | Resend queued invoices, dead-letter after `ETIMS_MAX_ATTEMPTS` |
| **eTIMS 3 – Daily summary email** | 6 PM daily, or `POST /webhook/etims/summary-now` | Email today's totals and problems |

<table><tr>
<td><img src="docs/workflow-retry.png" alt="Retry workflow"></td>
<td><img src="docs/workflow-summary.png" alt="Summary workflow"></td>
</tr></table>

## Quick start

You need **Docker Desktop** (or Docker with Compose v2) and **Git**.

1. Clone the repo:
   ```bash
   git clone https://github.com/<your-username>/etims-n8n-automation.git
   cd etims-n8n-automation
   ```
2. Create your settings file:
   ```bash
   cp .env.example .env
   ```
3. Put a random key in `.env` as `N8N_ENCRYPTION_KEY`. You can make one with:
   ```bash
   openssl rand -hex 24
   ```
4. Start everything:
   ```bash
   docker compose up -d --build
   ```
5. Wait about 30 seconds, then check that n8n is up:
   ```bash
   curl http://localhost:5678/healthz
   ```
6. Run the demo:
   ```bash
   ./scripts/run-demo.sh
   ```
7. Open **http://localhost:8025** to read the summary email.
8. Open **http://localhost:5678**, create your local n8n account, and look at **Executions** to see every run step by step.

The workflows and credentials are imported and published automatically on first start. You don't click anything to set them up.

## What the demo shows

`run-demo.sh` sends five sample invoices from [`samples/`](samples), then a duplicate, then runs the retry queue twice and sends the summary:

| Invoice | Scenario | Final status |
|---|---|---|
| INV-1001 | Cash sale with 16%, 8% and exempt items | `submitted` |
| INV-1002 | M-Pesa sale to a business customer with a PIN | `submitted` |
| INV-1003 | Bad PIN, zero quantity, unknown tax type, unknown payment type | `rejected` (4 reasons given) |
| INV-1004 | eTIMS fails 3 times, then recovers | `submitted` on the first retry |
| INV-1005 | eTIMS never answers | `dead_letter` after 3 rounds |
| INV-1001 again | Duplicate | `409`, not sent to KRA |

![Daily summary email](docs/daily-summary-email.png)

To see the audit trail in the database:

```bash
docker compose exec postgres psql -U etims -d etims \
  -c "select invoice_no, status, attempts, etims_receipt_no, last_error from invoices order by id;"
```

## Sending your own invoice

```bash
curl -X POST http://localhost:5678/webhook/etims/invoice \
  -H 'Content-Type: application/json' \
  -d '{
    "invoiceNo": "INV-2001",
    "date": "2026-12-14",
    "paymentType": "mpesa",
    "customer": { "name": "Jane Wanjiru", "pin": "A123456789B" },
    "items": [
      { "code": "BREAD", "name": "White bread 400g", "qty": 2, "unitPrice": 65, "taxType": "B" }
    ]
  }'
```

| Field | Rules |
|---|---|
| `invoiceNo` | 3–30 letters, digits or dashes. Must be unique. |
| `date` | `YYYY-MM-DD` |
| `paymentType` | `cash`, `credit`, `card`, `mpesa`, `mobile_money`, `other` |
| `customer.pin` | Optional. If present, a valid KRA PIN like `A123456789B` |
| `items[].taxType` | `A` exempt, `B` 16%, `C` zero-rated, `D` non-VAT, `E` 8% |
| `items[].unitPrice` | VAT-inclusive, as printed on a till receipt |

The intake workflow turns this into the OSCU sales payload (`taxblAmtA…E`, `taxAmtA…E`, `itemList`, and so on) and works out the VAT per tax band.

## Design decisions

- **Validate everything, report everything.** A cashier fixing an invoice should see all four problems at once, not one per attempt.
- **Dedupe in the database, not in memory.** `invoice_no` is `UNIQUE` and inserted with `ON CONFLICT DO NOTHING`. Two requests at the same moment still can't both be sent to KRA.
- **Save before submitting.** The invoice is in Postgres before eTIMS is called, so an outage or crash never loses it.
- **Separate "KRA said no" from "KRA didn't answer".** A business rejection (`resultCd` other than `000`) is final and needs a person. A network error or 5xx is temporary and goes to the retry queue.
- **Dead-letter instead of retrying forever.** After `ETIMS_MAX_ATTEMPTS` rounds, a person is told through the daily email.
- **No secrets in the repo.** Credentials are built from `.env` at first start by [`n8n/import.sh`](n8n/import.sh).

## Connecting to the real KRA sandbox

The mock imitates the shape of the OSCU `saveTrnsSalesOsdc` call. It is **not** KRA and its receipts are not valid. To use the real sandbox:

1. Register on the eTIMS taxpayer sandbox portal and apply for OSCU. Approval comes from KRA.
2. Initialise your device to get the `cmcKey` for your PIN and branch.
3. Change these in `.env`:
   ```
   ETIMS_BASE_URL=https://etims-api-sbx.kra.go.ke/etims-api
   ETIMS_TIN=<your PIN>
   ETIMS_BRANCH_ID=<your branch, usually 00>
   ETIMS_CMC_KEY=<the key from device initialisation>
   ```
4. Check the field codes (item classification, packaging and quantity units, payment types) against the current KRA OSCU specification, because KRA updates them.
5. Run `docker compose up -d` again.

## Project structure

```
.
├── docker-compose.yml        # n8n, Postgres, mock eTIMS, Mailpit, one-time setup
├── .env.example              # every setting, with demo values
├── db/init.sql               # invoices + submission_log tables
├── mock-etims/               # mock OSCU API (Node, no dependencies)
├── n8n/
│   ├── workflows/            # the three workflows (import into any n8n)
│   ├── credentials/          # credential template, no secrets
│   ├── render-credentials.js # fills the template from env
│   └── import.sh             # imports and publishes on first start
├── samples/                  # five demo invoices
├── scripts/run-demo.sh       # plays the full story
└── docs/                     # screenshots
```

## Useful commands

```bash
docker compose logs -f n8n mock-etims    # watch what's happening
docker compose down                      # stop (data is kept)
docker compose down -v                   # stop and wipe all data
FORCE_REIMPORT=true docker compose run --rm n8n-setup   # reimport workflows after editing them
```

## Tested with

- n8n **2.49.9**, PostgreSQL 16, Node 20 (mock).
- The full demo above was run end to end against a real n8n instance.
- n8n 3.x is now the default Docker image. None of the 3.0 breaking changes touch the nodes used here, but this project hasn't been tested on 3.x yet. To try it, set `N8N_VERSION` in `.env`.

## Author

**Kelvin Githu Maina** · Nairobi, Kenya

## License

MIT. See [LICENSE](LICENSE).
