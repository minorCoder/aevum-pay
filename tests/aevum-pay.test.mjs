import test from "node:test";
import assert from "node:assert/strict";
import {
  AEVUM_CONFIG,
  buildEip3009TypedData,
  buildLogChunks,
  formatTUSD8,
  getLogsChunked,
  parseTUSD8,
} from "../src/aevum-rpc.mjs";
import { parsePaymentIntent } from "../src/ai-parser.mjs";
import { createAppState, createServer } from "../server.mjs";

test("parseTUSD8 and formatTUSD8 enforce exact 6-decimal precision", () => {
  assert.equal(parseTUSD8("2.5"), 2_500_000n);
  assert.equal(parseTUSD8("0.000001"), 1n);
  assert.equal(formatTUSD8(2_500_000n), "2.5");
  assert.equal(formatTUSD8(5_000_000n), "5");
  assert.throws(() => parseTUSD8("1.1234567"));
});

test("buildEip3009TypedData matches QDay Aevum 44005 tUSD8 EIP-712 domain", () => {
  const td = buildEip3009TypedData({
    from: "0x1111111111111111111111111111111111111111",
    to: "0x2222222222222222222222222222222222222222",
    amountTusd8: "3.25",
  });
  assert.equal(td.domain.name, "tUSD8");
  assert.equal(td.domain.version, "2");
  assert.equal(td.domain.chainId, 44005);
  assert.equal(td.domain.verifyingContract, AEVUM_CONFIG.tusd8Address);
  assert.equal(td.message.value, "3250000");
  assert.match(td.message.nonce, /^0x[a-f0-9]{64}$/);
});

test("buildLogChunks strictly enforces Aevum <= 1000 block eth_getLogs limit", async () => {
  const chunks = buildLogChunks(100, 2650);
  assert.equal(chunks.length, 3);
  assert.deepEqual(chunks[0], { fromBlock: 100, toBlock: 1099 });
  assert.deepEqual(chunks[1], { fromBlock: 1100, toBlock: 2099 });
  assert.deepEqual(chunks[2], { fromBlock: 2100, toBlock: 2650 });

  let calls = 0;
  const logs = await getLogsChunked(
    { address: AEVUM_CONFIG.tusd8Address, topics: [], fromBlock: 0, toBlock: 2500 },
    async () => {
      calls++;
      return [{ id: calls }];
    }
  );
  assert.equal(calls, 3);
  assert.equal(logs.length, 3);
});

test("AI Payment Composer resolves CoP handles and splits milestones accurately", () => {
  const state = createAppState();
  const parsed = parsePaymentIntent(
    "Create a 3 milestones escrow for @auditlabs totaling 5 tUSD8 for security audit due in 14 days",
    state.payees
  );
  assert.equal(parsed.mode, "escrow");
  assert.equal(parsed.copVerified, true);
  assert.equal(parsed.payeeHandle, "@auditlabs");
  assert.equal(parsed.dueDays, 14);
  assert.equal(parsed.memo, "security audit");
  assert.equal(parsed.milestones.length, 3);
  const sum = parsed.milestones.reduce((acc, m) => acc + parseTUSD8(m.amount), 0n);
  assert.equal(sum, 5_000_000n);
});

test("Full HTTP API lifecycle: create invoice -> gasless pay -> create & release milestone escrow", async () => {
  const server = createServer(createAppState());
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const inv = await fetch(`${base}/api/invoices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ merchantHandle: "@designstudio", amount: "1.75", memo: "Icon sprint" }),
    }).then((r) => r.json());
    assert.equal(inv.status, "Open");

    const paid = await fetch(`${base}/api/invoices/${inv.id}/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gasless: true }),
    }).then((r) => r.json());
    assert.equal(paid.status, "Paid");
    assert.equal(paid.gasless, true);

    const esc = await fetch(`${base}/api/escrows`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "SDK Audit",
        payeeHandle: "@auditlabs",
        milestones: [
          { title: "M1", amount: "1.0" },
          { title: "M2", amount: "2.0" },
        ],
      }),
    }).then((r) => r.json());
    assert.equal(esc.totalAmount, "3");

    const r1 = await fetch(`${base}/api/escrows/${esc.id}/release`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ milestoneIndex: 0 }),
    }).then((r) => r.json());
    assert.equal(r1.releasedAmount, "1");
    assert.equal(r1.status, "Funded");

    const r2 = await fetch(`${base}/api/escrows/${esc.id}/release`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ milestoneIndex: 1 }),
    }).then((r) => r.json());
    assert.equal(r2.releasedAmount, "3");
    assert.equal(r2.status, "Completed");
  } finally {
    server.close();
  }
});
