let appConfig = null;
let appState = null;
let connectedAccount = null;

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  setTimeout(() => el.classList.add("hidden"), 3200);
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

async function init() {
  appConfig = await api("/api/config");
  const status = await api("/api/rpc/status");
  $("rpcBadge").textContent = status.online
    ? `QDay Aevum · Chain ${status.chainId} · Block #${status.blockNumber}`
    : `QDay Aevum · Chain ${appConfig.chainId} (Demo Ready)`;

  await refreshState();
  bindEvents();
}

async function refreshState() {
  appState = await api("/api/state");
  renderInvoices();
  renderEscrows();
  renderPayees();
}

function renderInvoices() {
  $("invoiceList").innerHTML = appState.invoices
    .map(
      (inv) => `
      <div class="item">
        <div class="item-head">
          <strong>${inv.id} · ${inv.amount} tUSD8</strong>
          <span class="pill ${inv.status === "Paid" ? "pill-green" : "pill-amber"}">${inv.status}</span>
        </div>
        <div class="muted">${inv.memo}</div>
        <div class="mono muted">Payee: ${inv.merchantHandle || "Unverified"} (${inv.merchantAddress.slice(0, 10)}...)</div>
        ${
          inv.status === "Open"
            ? `<div class="row-actions">
                 <button class="btn btn-primary" onclick="window.payGasless('${inv.id}')">⚡ Pay Gasless (EIP-3009 · $0 tQDAY)</button>
               </div>`
            : `<div class="mono emerald">✓ Settled Gasless · Tx: ${inv.txHash ? inv.txHash.slice(0, 18) + "..." : "Confirmed"}</div>`
        }
      </div>`
    )
    .join("");
}

function renderEscrows() {
  $("escrowList").innerHTML = appState.escrows
    .map(
      (esc) => `
      <div class="item">
        <div class="item-head">
          <strong>${esc.id} · ${esc.title} (${esc.releasedAmount} / ${esc.totalAmount} tUSD8)</strong>
          <span class="pill ${esc.status === "Completed" ? "pill-green" : esc.status === "Refunded" ? "pill-amber" : "pill-cyan"}">${esc.status}</span>
        </div>
        <div class="mono muted">Payee: ${esc.payeeHandle || esc.payeeAddress} · Arbiter: ${esc.arbiterAddress.slice(0, 10)}...</div>
        ${esc.milestones
          .map(
            (m, i) => `
            <div class="item-head" style="padding:6px 10px;background:#0F172A;border-radius:8px;">
              <span>${m.title} — <strong>${m.amount} tUSD8</strong></span>
              ${
                m.released
                  ? `<span class="emerald mono">✓ Released</span>`
                  : esc.status === "Funded"
                  ? `<button class="btn btn-primary" onclick="window.releaseMilestone('${esc.id}', ${i})">Release ${m.amount} tUSD8</button>`
                  : `<span class="muted">Closed</span>`
              }
            </div>`
          )
          .join("")}
        ${
          esc.status === "Funded"
            ? `<div class="row-actions"><button class="btn btn-danger" onclick="window.refundEscrow('${esc.id}')">Trigger Deadline Expiry Refund</button></div>`
            : ""
        }
      </div>`
    )
    .join("");
}

function renderPayees() {
  $("payeeList").innerHTML = appState.payees
    .map(
      (p) => `
      <div class="item">
        <div class="item-head">
          <strong>${p.handle} — ${p.displayName}</strong>
          <span class="pill pill-green">✓ CoP Verified</span>
        </div>
        <div class="mono muted">${p.wallet} · ${p.category}</div>
      </div>`
    )
    .join("");
}

window.payGasless = async (invoiceId) => {
  try {
    const inv = appState.invoices.find((x) => x.id === invoiceId);
    const payer = connectedAccount || "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
    const typedData = await api("/api/eip3009/build", {
      method: "POST",
      body: JSON.stringify({ from: payer, to: inv.merchantAddress, amount: inv.amount }),
    });

    let signature = null;
    if (window.ethereum && connectedAccount) {
      signature = await window.ethereum.request({
        method: "eth_signTypedData_v4",
        params: [connectedAccount, JSON.stringify(typedData)],
      });
    }
    await api(`/api/invoices/${invoiceId}/pay`, {
      method: "POST",
      body: JSON.stringify({ payerAddress: payer, signature, gasless: true }),
    });
    showToast(`Gasless EIP-3009 payment settled for ${invoiceId} ($0 tQDAY gas)!`);
    await refreshState();
  } catch (err) {
    showToast(err.message);
  }
};

window.releaseMilestone = async (escrowId, milestoneIndex) => {
  await api(`/api/escrows/${escrowId}/release`, {
    method: "POST",
    body: JSON.stringify({ milestoneIndex }),
  });
  showToast(`Milestone #${milestoneIndex + 1} released!`);
  await refreshState();
};

window.refundEscrow = async (escrowId) => {
  await api(`/api/escrows/${escrowId}/refund`, { method: "POST" });
  showToast(`Escrow ${escrowId} refunded to payer!`);
  await refreshState();
};

function bindEvents() {
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $("tab-" + btn.dataset.tab).classList.add("active");
    });
  });

  $("connectBtn").addEventListener("click", async () => {
    if (!window.ethereum) {
      showToast("No Web3 wallet detected — running in interactive Judge Demo Mode.");
      return;
    }
    try {
      await window.ethereum.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: appConfig.chainIdHex,
            chainName: appConfig.chainName,
            nativeCurrency: appConfig.nativeCurrency,
            rpcUrls: [appConfig.rpcUrl],
            blockExplorerUrls: [appConfig.explorerUrl],
          },
        ],
      });
      const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
      connectedAccount = accounts[0];
      $("walletText").textContent = `${connectedAccount.slice(0, 8)}...${connectedAccount.slice(-6)}`;
      const bal = await api(`/api/rpc/balance?address=${connectedAccount}`);
      $("balanceText").textContent = `${bal.tusd8} tUSD8 · ${bal.tqday} tQDAY`;
      showToast("Connected to QDay Aevum Testnet (Chain 44005)!");
    } catch (err) {
      showToast(err.message);
    }
  });

  $("sampleInvoiceBtn").addEventListener("click", () => {
    $("aiPrompt").value = "Pay @designstudio 2.25 tUSD8 for brand identity delivery due in 5 days";
  });
  $("sampleEscrowBtn").addEventListener("click", () => {
    $("aiPrompt").value = "Create a 2 milestones escrow for @auditlabs totaling 4.5 tUSD8 for smart contract audit due in 10 days";
  });

  $("parseBtn").addEventListener("click", async () => {
    try {
      const parsed = await api("/api/ai/parse", {
        method: "POST",
        body: JSON.stringify({ prompt: $("aiPrompt").value }),
      });
      const box = $("aiResult");
      box.classList.remove("hidden");
      box.innerHTML = `
        <div class="item-head">
          <strong>Parsed ${parsed.mode.toUpperCase()} · ${parsed.amount} tUSD8</strong>
          <span class="pill ${parsed.copVerified ? "pill-green" : "pill-amber"}">${parsed.copVerified ? "✓ CoP Verified: " + parsed.payeeDisplayName : "Address Unverified"}</span>
        </div>
        <p class="muted" style="margin:8px 0;">Payee: ${parsed.payeeHandle || parsed.payeeAddress || "Not specified"} · Memo: ${parsed.memo} · Deadline: ${parsed.dueDays}d</p>
        ${parsed.milestones.length ? `<div class="mono muted">${parsed.milestones.map((m) => `${m.title} (${m.amount} tUSD8)`).join(" | ")}</div>` : ""}
        <div class="row-actions">
          <button id="commitAiBtn" class="btn btn-primary">Commit ${parsed.mode === "escrow" ? "Milestone Escrow" : "Gasless Invoice"}</button>
        </div>
      `;
      $("commitAiBtn").addEventListener("click", async () => {
        if (parsed.mode === "escrow") {
          await api("/api/escrows", {
            method: "POST",
            body: JSON.stringify({
              title: parsed.memo,
              payeeHandle: parsed.payeeHandle,
              payeeAddress: parsed.payeeAddress,
              dueDays: parsed.dueDays,
              milestones: parsed.milestones,
            }),
          });
          showToast("Milestone Escrow created from AI Composer!");
        } else {
          await api("/api/invoices", {
            method: "POST",
            body: JSON.stringify({
              merchantHandle: parsed.payeeHandle,
              merchantAddress: parsed.payeeAddress,
              amount: parsed.amount,
              memo: parsed.memo,
              dueDays: parsed.dueDays,
            }),
          });
          showToast("Gasless Invoice created from AI Composer!");
        }
        await refreshState();
      });
    } catch (err) {
      showToast(err.message);
    }
  });

  $("createInvBtn").addEventListener("click", async () => {
    try {
      const raw = $("invMerchant").value.trim();
      const body = raw.startsWith("@")
        ? { merchantHandle: raw, amount: $("invAmount").value, memo: $("invMemo").value }
        : { merchantAddress: raw, amount: $("invAmount").value, memo: $("invMemo").value };
      await api("/api/invoices", { method: "POST", body: JSON.stringify(body) });
      showToast("Invoice created!");
      await refreshState();
    } catch (err) {
      showToast(err.message);
    }
  });

  $("registerCopBtn").addEventListener("click", async () => {
    try {
      await api("/api/payees", {
        method: "POST",
        body: JSON.stringify({
          handle: $("copHandle").value,
          displayName: $("copName").value,
          wallet: $("copWallet").value,
        }),
      });
      showToast("Confirmation-of-Payee handle registered!");
      await refreshState();
    } catch (err) {
      showToast(err.message);
    }
  });
}

init();
