import crypto from "node:crypto";

export const AEVUM_CONFIG = {
  chainId: Number(process.env.AEVUM_CHAIN_ID || 44005),
  chainIdHex: "0xabe5",
  chainName: "QDay Aevum Testnet",
  rpcUrl: process.env.AEVUM_RPC_URL || "https://rpc-test.qday.info",
  explorerUrl: process.env.AEVUM_EXPLORER_URL || "https://explorer-test.qday.info",
  nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
  tusd8Address: process.env.TUSD8_ADDRESS || "0x456569838f1d43009A91ebA4263147Afd7233483",
  escrowAddress: process.env.ESCROW_CONTRACT_ADDRESS || "0x81Dff1486572D465BAFA3989Ca69DCEDc5124C24",
  deployBlock: Number(process.env.ESCROW_DEPLOY_BLOCK || 4650222),
  tusd8Decimals: 6,
  maxLogBlockRange: 1000,
  legacyGasPriceHex: "0x3b9aca00", // 1 gwei
};

export function parseTUSD8(amountStr) {
  const clean = String(amountStr).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(clean)) {
    throw new Error(`Invalid tUSD8 amount: ${amountStr}`);
  }
  const [whole, frac = ""] = clean.split(".");
  const padded = frac.padEnd(6, "0");
  return BigInt(whole) * 1_000_000n + BigInt(padded);
}

export function formatTUSD8(rawUnits) {
  const n = BigInt(rawUnits);
  const whole = n / 1_000_000n;
  const frac = (n % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

export function randomBytes32Hex() {
  return "0x" + crypto.randomBytes(32).toString("hex");
}

/**
 * Build EIP-712 typed-data payload for tUSD8 EIP-3009 receiveWithAuthorization
 * on QDay Aevum Testnet (Chain ID 44005, domain name "tUSD8", version "2").
 */
export function buildEip3009TypedData({
  from,
  to,
  amountTusd8,
  validAfter = 0,
  validBefore,
  nonce,
}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const value = parseTUSD8(amountTusd8).toString();
  const resolvedBefore = validBefore ?? nowSec + 3600;
  const resolvedNonce = nonce || randomBytes32Hex();

  return {
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
      ReceiveWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "ReceiveWithAuthorization",
    domain: {
      name: "tUSD8",
      version: "2",
      chainId: AEVUM_CONFIG.chainId,
      verifyingContract: AEVUM_CONFIG.tusd8Address,
    },
    message: {
      from,
      to,
      value,
      validAfter: String(validAfter),
      validBefore: String(resolvedBefore),
      nonce: resolvedNonce,
    },
  };
}

/**
 * Split a block range into chunks of <= 1,000 blocks (Aevum RPC eth_getLogs constraint).
 */
export function buildLogChunks(fromBlock, toBlock, maxRange = AEVUM_CONFIG.maxLogBlockRange) {
  if (toBlock < fromBlock) return [];
  const chunks = [];
  let cursor = fromBlock;
  while (cursor <= toBlock) {
    const end = Math.min(cursor + maxRange - 1, toBlock);
    chunks.push({ fromBlock: cursor, toBlock: end });
    cursor = end + 1;
  }
  return chunks;
}

/**
 * HTTPS-only JSON-RPC call to QDay Aevum (no WebSocket).
 */
export async function aevumRpcCall(method, params = [], rpcUrl = AEVUM_CONFIG.rpcUrl) {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error(data.error.message || "RPC error");
  return data.result;
}

export async function getLogsChunked({ address, topics, fromBlock, toBlock }, rpcFn = aevumRpcCall) {
  const chunks = buildLogChunks(fromBlock, toBlock);
  const all = [];
  for (const c of chunks) {
    const logs = await rpcFn("eth_getLogs", [
      {
        address,
        topics,
        fromBlock: "0x" + c.fromBlock.toString(16),
        toBlock: "0x" + c.toBlock.toString(16),
      },
    ]);
    if (Array.isArray(logs)) all.push(...logs);
  }
  return all;
}

export async function getTusd8Balance(walletAddress, rpcFn = aevumRpcCall) {
  const clean = walletAddress.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  // balanceOf(address) selector = 0x70a08231
  const hex = await rpcFn("eth_call", [
    { to: AEVUM_CONFIG.tusd8Address, data: "0x70a08231" + clean },
    "latest",
  ]);
  const raw = BigInt(hex || "0x0");
  return { raw: raw.toString(), formatted: formatTUSD8(raw) };
}
