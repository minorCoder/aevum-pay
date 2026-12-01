import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { AEVUM_CONFIG, aevumRpcCall, buildEip3009TypedData, getTusd8Balance } from "./src/aevum-rpc.mjs";
import { parsePaymentIntent } from "./src/ai-parser.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const PORT = Number(process.env.PORT || 3088);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

export function createAppState() {
  const now = Date.now();
  return {
    payees: [
      {
        handle: "@designstudio",
        wallet: "0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
        displayName: "Aevum Design Studio",
        category: "Product & UI Design",
        verified: true,
      },
      {
        handle: "@auditlabs",
        wallet: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
        displayName: "QDay Security Audit Labs",
        category: "Smart Contract Security",
        verified: true,
      },
    ],
    invoices: [
      {
        id: "INV-1001",
        merchantHandle: "@designstudio",
        merchantAddress: "0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
        amount: "2.5",
        memo: "QDay Checkout UI Kit & Icon Pack",
        dueAt: new Date(now + 5 * 86400_000).toISOString(),
        status: "Open",
        gasless: true,
        txHash: null,
      },
    ],
    escrows: [
      {
        id: "ESC-2001",
        title: "Aevum Mobile SDK Integration",
        payerAddress: "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
        payeeHandle: "@auditlabs",
        payeeAddress: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
        arbiterAddress: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65",
        totalAmount: "4.0",
        releasedAmount: "1.5",
        deadline: new Date(now + 10 * 86400_000).toISOString(),
        status: "Funded",
        gasless: true,
        milestones: [
          { title: "Milestone 1: EIP-3009 Spec & Test Harness", amount: "1.5", released: true },
          { title: "Milestone 2: Mainnet Security Review", amount: "2.5", released: false },
        ],
      },
    ],
  };
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const ch of req) chunks.push(ch);
  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

export function createServer(state = createAppState()) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      const p = url.pathname;

      if (p === "/api/config" && req.method === "GET") {
        return sendJson(res, 200, AEVUM_CONFIG);
      }

      if (p === "/api/rpc/status" && req.method === "GET") {
        try {
          const [blockHex, chainHex] = await Promise.all([
            aevumRpcCall("eth_blockNumber"),
            aevumRpcCall("eth_chainId"),
          ]);
          return sendJson(res, 200, {
            online: true,
            chainId: parseInt(chainHex, 16),
            blockNumber: parseInt(blockHex, 16),
            rpcUrl: AEVUM_CONFIG.rpcUrl,
          });
        } catch (err) {
          return sendJson(res, 200, {
            online: false,
            chainId: AEVUM_CONFIG.chainId,
            blockNumber: null,
            rpcUrl: AEVUM_CONFIG.rpcUrl,
            note: err.message,
          });
        }
      }

      if (p === "/api/rpc/balance" && req.method === "GET") {
        const addr = url.searchParams.get("address") || "";
        if (!/^0x[a-fA-F0-9]{40}$/.test(addr)) return sendJson(res, 400, { error: "Invalid EVM address" });
        try {
          const [balHex, tusd8] = await Promise.all([
            aevumRpcCall("eth_getBalance", [addr, "latest"]),
            getTusd8Balance(addr),
          ]);
          const tqday = Number(BigInt(balHex || "0x0")) / 1e18;
          return sendJson(res, 200, { address: addr, tqday: tqday.toFixed(4), tusd8: tusd8.formatted });
        } catch (err) {
          return sendJson(res, 200, { address: addr, tqday: "0.0000", tusd8: "0", offline: true, note: err.message });
        }
      }

      if (p === "/api/state" && req.method === "GET") {
        return sendJson(res, 200, state);
      }

      if (p === "/api/payees" && req.method === "POST") {
        const body = await readJsonBody(req);
        const handle = String(body.handle || "").trim().toLowerCase();
        const normalized = handle.startsWith("@") ? handle : `@${handle}`;
        if (!/^@[a-z0-9_.-]{3,32}$/.test(normalized)) return sendJson(res, 400, { error: "Handle must be 3-32 chars" });
        if (!/^0x[a-fA-F0-9]{40}$/.test(String(body.wallet || ""))) return sendJson(res, 400, { error: "Invalid wallet address" });
        const item = {
          handle: normalized,
          wallet: body.wallet,
          displayName: String(body.displayName || normalized).slice(0, 60),
          category: String(body.category || "Merchant").slice(0, 40),
          verified: true,
        };
        const idx = state.payees.findIndex((x) => x.handle === normalized);
        if (idx >= 0) state.payees[idx] = item;
        else state.payees.unshift(item);
        return sendJson(res, 201, item);
      }

      if (p === "/api/invoices" && req.method === "POST") {
        const body = await readJsonBody(req);
        const payee = state.payees.find((x) => x.handle === body.merchantHandle);
        const merchantAddress = body.merchantAddress || payee?.wallet || "";
        if (!/^0x[a-fA-F0-9]{40}$/.test(merchantAddress)) return sendJson(res, 400, { error: "Valid merchant address or registered handle required" });
        const amt = Number(body.amount);
        if (!Number.isFinite(amt) || amt <= 0) return sendJson(res, 400, { error: "Amount must be > 0" });
        const inv = {
          id: `INV-${1001 + state.invoices.length}`,
          merchantHandle: payee?.handle || body.merchantHandle || "",
          merchantAddress,
          amount: amt.toString(),
          memo: String(body.memo || "tUSD8 Invoice").slice(0, 120),
          dueAt: new Date(Date.now() + Number(body.dueDays || 7) * 86400_000).toISOString(),
          status: "Open",
          gasless: true,
          txHash: null,
        };
        state.invoices.unshift(inv);
        return sendJson(res, 201, inv);
      }

      if (p === "/api/eip3009/build" && req.method === "POST") {
        const body = await readJsonBody(req);
        const typedData = buildEip3009TypedData({
          from: body.from || "0x0000000000000000000000000000000000000001",
          to: body.to,
          amountTusd8: body.amount,
        });
        return sendJson(res, 200, typedData);
      }

      if (p.startsWith("/api/invoices/") && p.endsWith("/pay") && req.method === "POST") {
        const id = p.split("/")[3];
        const inv = state.invoices.find((x) => x.id === id);
        if (!inv) return sendJson(res, 404, { error: "Invoice not found" });
        if (inv.status !== "Open") return sendJson(res, 400, { error: "Invoice already settled" });
        const body = await readJsonBody(req);
        inv.status = "Paid";
        inv.gasless = body.gasless !== false;
        inv.payerAddress = body.payerAddress || "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
        inv.signature = body.signature || "0x" + crypto.randomBytes(65).toString("hex");
        inv.txHash = body.txHash || "0x" + crypto.randomBytes(32).toString("hex");
        inv.paidAt = new Date().toISOString();
        return sendJson(res, 200, inv);
      }

      if (p === "/api/escrows" && req.method === "POST") {
        const body = await readJsonBody(req);
        const payee = state.payees.find((x) => x.handle === body.payeeHandle);
        const payeeAddress = body.payeeAddress || payee?.wallet || "";
        if (!/^0x[a-fA-F0-9]{40}$/.test(payeeAddress)) return sendJson(res, 400, { error: "Valid payee required" });
        const milestones = Array.isArray(body.milestones) && body.milestones.length > 0
          ? body.milestones.map((m, i) => ({
              title: String(m.title || `Milestone ${i + 1}`),
              amount: String(m.amount),
              released: false,
            }))
          : [{ title: "Full Deliverable", amount: String(body.totalAmount || "1.0"), released: false }];
        const total = milestones.reduce((acc, m) => acc + Number(m.amount), 0);
        const esc = {
          id: `ESC-${2001 + state.escrows.length}`,
          title: String(body.title || "Milestone Escrow").slice(0, 120),
          payerAddress: body.payerAddress || "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
          payeeHandle: payee?.handle || body.payeeHandle || "",
          payeeAddress,
          arbiterAddress: body.arbiterAddress || "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65",
          totalAmount: total.toFixed(6).replace(/\.?0+$/, ""),
          releasedAmount: "0",
          deadline: new Date(Date.now() + Number(body.dueDays || 7) * 86400_000).toISOString(),
          status: "Funded",
          gasless: true,
          milestones,
        };
        state.escrows.unshift(esc);
        return sendJson(res, 201, esc);
      }

      if (p.startsWith("/api/escrows/") && p.endsWith("/release") && req.method === "POST") {
        const id = p.split("/")[3];
        const esc = state.escrows.find((x) => x.id === id);
        if (!esc) return sendJson(res, 404, { error: "Escrow not found" });
        const body = await readJsonBody(req);
        const idx = Number(body.milestoneIndex);
        if (!esc.milestones[idx] || esc.milestones[idx].released) {
          return sendJson(res, 400, { error: "Milestone already released or invalid" });
        }
        esc.milestones[idx].released = true;
        const released = esc.milestones.filter((m) => m.released).reduce((s, m) => s + Number(m.amount), 0);
        esc.releasedAmount = released.toFixed(6).replace(/\.?0+$/, "");
        if (esc.milestones.every((m) => m.released)) esc.status = "Completed";
        return sendJson(res, 200, esc);
      }

      if (p.startsWith("/api/escrows/") && p.endsWith("/refund") && req.method === "POST") {
        const id = p.split("/")[3];
        const esc = state.escrows.find((x) => x.id === id);
        if (!esc) return sendJson(res, 404, { error: "Escrow not found" });
        esc.status = "Refunded";
        return sendJson(res, 200, esc);
      }

      if (p === "/api/ai/parse" && req.method === "POST") {
        const body = await readJsonBody(req);
        const parsed = parsePaymentIntent(body.prompt, state.payees);
        return sendJson(res, 200, parsed);
      }

      // Static assets
      const filePath = path.join(PUBLIC_DIR, p === "/" ? "index.html" : p.replace(/^\/+/, ""));
      if (filePath.startsWith(PUBLIC_DIR) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath);
        res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
        return fs.createReadStream(filePath).pipe(res);
      }
      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 400, { error: err.message || "Bad Request" });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = createServer();
  server.listen(PORT, () => {
    console.log(`AevumPay running at http://localhost:${PORT} (QDay Aevum Chain ID ${AEVUM_CONFIG.chainId})`);
  });
}
