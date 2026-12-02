/**
 * Deterministic Natural-Language AI Payment Composer for AevumPay.
 * Converts plain-English instructions into validated Invoice or Milestone Escrow payloads
 * with Confirmation-of-Payee handle lookup.
 */

export function parsePaymentIntent(promptText, payeeDirectory = []) {
  const text = String(promptText || "").trim();
  if (!text) {
    throw new Error("Please describe the payment or escrow you want to create.");
  }

  // 1. Extract handle (@name) or raw 0x address
  const handleMatch = text.match(/@([a-zA-Z0-9_.-]{3,32})/);
  const addrMatch = text.match(/0x[a-fA-F0-9]{40}/);

  let payeeHandle = handleMatch ? `@${handleMatch[1].toLowerCase()}` : "";
  let payeeAddress = addrMatch ? addrMatch[0] : "";
  let payeeDisplayName = "";
  let copVerified = false;

  if (payeeHandle) {
    const found = payeeDirectory.find((p) => p.handle.toLowerCase() === payeeHandle);
    if (found) {
      payeeAddress = found.wallet;
      payeeDisplayName = found.displayName;
      copVerified = true;
    }
  } else if (payeeAddress) {
    const found = payeeDirectory.find((p) => p.wallet.toLowerCase() === payeeAddress.toLowerCase());
    if (found) {
      payeeHandle = found.handle;
      payeeDisplayName = found.displayName;
      copVerified = true;
    }
  }

  // 2. Extract amount (e.g., "3.5 tUSD8", "$25", "10 tusd8")
  const amountMatch =
    text.match(/(?:\$|\b)(\d+(?:\.\d{1,6})?)\s*(?:tusd8|usd|usdc|dollars?)\b/i) ||
    text.match(/\$(\d+(?:\.\d{1,6})?)/) ||
    text.match(/\b(\d+(?:\.\d{1,6})?)\b/);
  const amount = amountMatch ? Number(amountMatch[1]) : 1.0;

  // 3. Extract deadline days (default 7 days)
  const daysMatch = text.match(/(\d+)\s*(?:days?|d)\b/i);
  const dueDays = daysMatch ? Math.min(Math.max(Number(daysMatch[1]), 1), 90) : 7;

  // 4. Determine mode: Escrow vs Direct Invoice
  const milestoneCountMatch = text.match(/(\d+)\s*milestones?/i);
  const isEscrow = Boolean(milestoneCountMatch) || /\b(escrow|milestone|deliverable|vesting|split)\b/i.test(text);
  const milestoneCount = milestoneCountMatch ? Math.min(Math.max(Number(milestoneCountMatch[1]), 2), 6) : isEscrow ? 2 : 1;

  // 5. Extract memo/title (prefer the last "for ..." clause not starting with @handle)
  const forMatches = [...text.matchAll(/\bfor\s+(?!@)([^,;\n]+?)(?=\s+(?:due\s+in|totaling|split\s+into|\d+\s*milestones?)\b|[.,;\n]|$)/gi)];
  const memo = forMatches.length
    ? forMatches[forMatches.length - 1][1].trim()
    : isEscrow
    ? "Milestone Deliverable Escrow"
    : "Gasless tUSD8 Invoice";

  // 6. Build evenly split milestones with exact 6-decimal rounding
  const milestones = [];
  if (isEscrow) {
    const totalMicros = Math.round(amount * 1_000_000);
    const base = Math.floor(totalMicros / milestoneCount);
    const remainder = totalMicros - base * milestoneCount;
    for (let i = 0; i < milestoneCount; i++) {
      const mMicros = i === milestoneCount - 1 ? base + remainder : base;
      milestones.push({
        title: `Milestone ${i + 1}: ${i === 0 ? "Initial Delivery" : i === milestoneCount - 1 ? "Final Sign-off" : "Midpoint Review"}`,
        amount: (mMicros / 1_000_000).toFixed(6).replace(/\.?0+$/, ""),
      });
    }
  }

  return {
    mode: isEscrow ? "escrow" : "invoice",
    payeeHandle,
    payeeAddress,
    payeeDisplayName,
    copVerified,
    amount: Number(amount.toFixed(6)).toString(),
    dueDays,
    memo,
    gaslessPreferred: true,
    milestones,
  };
}
