// Mock KRA eTIMS OSCU API — for local development and demos only.
// It imitates the shape of the OSCU "save sales transaction" call so the
// n8n workflows can be built and tested without a KRA sandbox account.
// It is NOT the real KRA service and does not produce valid receipts.

const http = require("http");
const crypto = require("crypto");

const PORT = Number(process.env.PORT || 8088);
const EXPECTED_CMC_KEY = process.env.MOCK_CMC_KEY || "demo-cmc-key";
// Fraction of requests that fail with HTTP 503, to show retry handling.
const CHAOS_RATE = Number(process.env.CHAOS_RATE || 0);
// Invoice numbers listed here always fail with 503, for repeatable demos.
const ALWAYS_DOWN = new Set(
  (process.env.ALWAYS_DOWN_INVOICES || "").split(",").map((s) => s.trim()).filter(Boolean)
);
// "INV-1:3,INV-2:5" -> each invoice fails its first N calls, then works.
const FLAKY = new Map(
  (process.env.FLAKY_INVOICES || "")
    .split(",")
    .map((s) => s.trim().split(":"))
    .filter(([id, n]) => id && n)
    .map(([id, n]) => [id, Number(n)])
);
const callCounts = new Map();

const seenInvoices = new Map(); // invcNo -> receipt
let receiptCounter = 0;

function nowStamp() {
  // eTIMS-style timestamp: yyyyMMddHHmmss
  return new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
}

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function reject(res, resultCd, resultMsg) {
  // Like the real API, business errors come back as HTTP 200 with a non-000 code.
  send(res, 200, { resultCd, resultMsg, resultDt: nowStamp(), data: null });
}

function validate(body) {
  const required = ["tin", "bhfId", "invcNo", "salesDt", "totItemCnt", "totAmt", "itemList"];
  for (const f of required) {
    if (body[f] === undefined || body[f] === null || body[f] === "") return `Missing field: ${f}`;
  }
  if (!Array.isArray(body.itemList) || body.itemList.length === 0) return "itemList must not be empty";
  if (body.itemList.length !== body.totItemCnt) return "totItemCnt does not match itemList length";
  const itemSum = body.itemList.reduce((s, i) => s + Number(i.totAmt || 0), 0);
  if (Math.abs(itemSum - Number(body.totAmt)) > 0.01) return "totAmt does not equal the sum of item totals";
  return null;
}

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") return send(res, 200, { ok: true });

  if (req.method === "POST" && req.url === "/etims-api/saveTrnsSalesOsdc") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let body;
      try {
        body = JSON.parse(raw || "{}");
      } catch {
        return send(res, 400, { resultCd: "999", resultMsg: "Invalid JSON" });
      }

      if (req.headers["cmckey"] !== EXPECTED_CMC_KEY) {
        return reject(res, "901", "Invalid device key (cmcKey)");
      }
      if (req.headers["tin"] !== body.tin) {
        return reject(res, "902", "Header tin does not match body tin");
      }

      const invc = String(body.invcNo || "");
      const calls = (callCounts.get(invc) || 0) + 1;
      callCounts.set(invc, calls);
      const flakyDown = FLAKY.has(invc) && calls <= FLAKY.get(invc);
      if (ALWAYS_DOWN.has(invc) || flakyDown || Math.random() < CHAOS_RATE) {
        console.log(`[mock-etims] 503 (simulated outage) for invoice ${invc}`);
        return send(res, 503, { resultCd: "896", resultMsg: "Service temporarily unavailable (simulated)" });
      }

      // Idempotency: resubmitting an accepted invoice returns the original receipt.
      if (seenInvoices.has(invc)) {
        console.log(`[mock-etims] duplicate ${invc}, returning original receipt`);
        return send(res, 200, seenInvoices.get(invc));
      }

      const problem = validate(body);
      if (problem) {
        console.log(`[mock-etims] rejected ${invc}: ${problem}`);
        return reject(res, "910", problem);
      }

      receiptCounter += 1;
      const signature = crypto
        .createHash("sha256")
        .update(`${body.tin}|${body.bhfId}|${invc}|${body.totAmt}`)
        .digest("hex")
        .slice(0, 16)
        .toUpperCase();

      const receipt = {
        resultCd: "000",
        resultMsg: "It is succeeded",
        resultDt: nowStamp(),
        data: {
          curRcptNo: receiptCounter,
          totRcptNo: receiptCounter,
          intrlData: crypto.randomBytes(13).toString("base64").replace(/[^A-Z0-9]/gi, "").slice(0, 26).toUpperCase(),
          rcptSign: signature,
          sdcDateTime: nowStamp(),
        },
      };
      seenInvoices.set(invc, receipt);
      console.log(`[mock-etims] accepted ${invc} -> receipt ${receiptCounter}`);
      send(res, 200, receipt);
    });
    return;
  }

  send(res, 404, { resultCd: "404", resultMsg: "Not found" });
});

server.listen(PORT, () => {
  console.log(`[mock-etims] listening on :${PORT} (chaos rate ${CHAOS_RATE})`);
});
