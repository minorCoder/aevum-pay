# AevumPay — Gasless tUSD8 Invoice, Confirmation-of-Payee & Milestone Escrow

Built for **Aevum Builder Challenge #1 (QDay)** on **QDay Aevum Testnet (Chain ID `44005`)**.

## Live QDay Aevum Testnet (`44005`) Deployment & On-Chain Proof

`contracts/AevumPayEscrow.sol` is **live on QDay Aevum Testnet** (compiled with Solidity `0.8.24`, `evmVersion: "shanghai"`, optimizer `200` runs, 0 errors / 0 warnings, deployed via Legacy Type-0 transactions):

| Artifact / On-Chain Action | Address / Transaction Hash | Block | Explorer Link |
| :--- | :--- | :---: | :--- |
| **`AevumPayEscrow` Contract** | `0x81Dff1486572D465BAFA3989Ca69DCEDc5124C24` | `#4650222` | [View Contract](https://explorer-test.qday.info/address/0x81Dff1486572D465BAFA3989Ca69DCEDc5124C24) |
| **Contract Deployment Tx** | `0x820913b91ad7ec18711bfcc47b9e2356e753a3f0e490712d0ba43020de60fd8b` | `#4650222` | [View Tx](https://explorer-test.qday.info/tx/0x820913b91ad7ec18711bfcc47b9e2356e753a3f0e490712d0ba43020de60fd8b) |
| **CoP `registerPayee("@aevumpay")`** | `0xb13822cc9b13ff82a8e1e2b932bc67f2380b937bf4cce191ceb826568ac1fac7` | `#4650229` | [View Tx](https://explorer-test.qday.info/tx/0xb13822cc9b13ff82a8e1e2b932bc67f2380b937bf4cce191ceb826568ac1fac7) |
| **Invoice `createInvoice` (`1.00 tUSD8`)** | `0xf628228668c6f02e7e5f8e31efb968d9be935b13a6375329baab90849a97b291` | `#4650236` | [View Tx](https://explorer-test.qday.info/tx/0xf628228668c6f02e7e5f8e31efb968d9be935b13a6375329baab90849a97b291) |
| **Constructor Arg (`tUSD8`)** | `0x456569838f1d43009A91ebA4263147Afd7233483` | — | [View tUSD8](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483) |

- **Narrated 720p Demo Video**: https://cdn.jsdelivr.net/gh/minorCoder/aevum-pay@main/aevum-pay-demo.mp4
- **Verified On-Chain Reads** (reproducible against `https://rpc-test.qday.info`):
  - `tusd8()` → `0x456569838f1d43009A91ebA4263147Afd7233483` (`DOMAIN_SEPARATOR` verified against EIP-712 domain `"tUSD8"` v`"2"`, Chain `44005`)
  - `resolvePayee("@aevumpay")` → `active: true`, `wallet: 0x1725d117ED9B0CDb192B130838C1C0fEdce3B65A`
  - `invoices(1)` → `amount: 1000000` (`1.00 tUSD8`), `status: Open`
  - `eth_getLogs` (`#4650222..#4650272`) → emits verified `PayeeRegistered` and `InvoiceCreated` events.

## Problem Solved
Stablecoin B2B and freelance payments break down on three real-world friction points:
1. **Gas onboarding friction**: Payers hold stablecoins (`tUSD8`) but lack native gas (`tQDAY`).
2. **Irreversible address mistakes**: Sending stablecoins to raw `0x...` addresses leads to costly human error.
3. **Trust gap on deliverables**: Paying 100% upfront exposes payers; delivering before payment exposes contractors.

**AevumPay** solves all three in a single end-to-end payment flow engineered specifically for **QDay Aevum (`44005`)**:
- **Gasless EIP-3009 (`receiveWithAuthorization`) Payments**: Payers sign a single offline EIP-712 typed-data message for `tUSD8` (`name: "tUSD8"`, `version: "2"`, `chainId: 44005`). A relayer submits the legacy Type-0 transaction on Aevum — **$0 `tQDAY` required by the payer**.
- **On-Chain Confirmation of Payee (CoP)**: Merchants register human-readable handles (e.g., `@designstudio`) mapped to verified Aevum addresses so payers see a verified payee badge before signing.
- **Milestone Escrow + Safety Controls**: Multi-milestone `tUSD8` escrow with partial release, automatic deadline expiry refunds (`refundExpired`), reentrancy guards, and neutral arbiter dispute resolution (`raiseDispute` / `resolveDispute`).
- **AI Payment Composer**: Converts plain-English instructions (e.g. *"Bill @designstudio 3.5 tUSD8 split into 2 milestones due in 7 days"*) directly into validated invoice or escrow payloads.

## Architecture

```mermaid
flowchart LR
    A["Payer Wallet (MetaMask / Rabby)"] -- "1. Offline EIP-712 Signature (EIP-3009, $0 tQDAY)" --> B["AevumPay Web App & Relayer API"]
    B -- "2. Legacy Type-0 Tx (HTTPS RPC)" --> C["AevumPayEscrow.sol (QDay Aevum 44005)"]
    C -- "3. receiveWithAuthorization()" --> D["tUSD8 Contract (0x4565...3483)"]
    C -- "4. CoP Lookup / Milestone Release / Expiry Refund" --> E["Verified Payee Wallet"]
```

## QDay Aevum Testnet (`44005`) Engineering Compliance
| Requirement | Implementation in AevumPay |
| :--- | :--- |
| **Chain ID & RPC** | `44005` (`0xABE5`) via HTTPS `https://rpc-test.qday.info` (strictly HTTPS polling — no WebSocket) |
| **tUSD8 Contract** | `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals, EIP-3009 domain `"tUSD8"`, version `"2"`) |
| **EVM Target** | `evm_version = "shanghai"` in `foundry.toml` (avoids Cancun `MCOPY`/`TSTORE` opcodes) |
| **Transaction Format** | Legacy Type-0 transactions (`--legacy` / `gasPrice: 1 gwei`) |
| **Log Queries** | Chunked `eth_getLogs` helper strictly capped at `<= 1,000` blocks per request (`src/aevum-rpc.mjs`) |
| **Block Explorer** | `https://explorer-test.qday.info` |

## Quickstart (Zero External Dependencies — Runs in 3 Seconds)

```bash
# Run automated unit & API tests
npm test

# Launch local prototype server (http://localhost:3088)
npm start

# Or launch via Docker
docker compose up --build
```

## Deploying `AevumPayEscrow.sol` to QDay Aevum Testnet
1. Claim free `tQDAY` + `tUSD8` from QDay Discord (`https://discord.gg/bYPhjmrSfK`, run `/faucet <your-address>`).
2. Deploy with Foundry using `--legacy` and `shanghai`:
```bash
export DEPLOYER_PRIVATE_KEY=0x...
forge create contracts/AevumPayEscrow.sol:AevumPayEscrow \
  --rpc-url https://rpc-test.qday.info \
  --legacy \
  --private-key $DEPLOYER_PRIVATE_KEY \
  --constructor-args 0x456569838f1d43009A91ebA4263147Afd7233483
```
3. Paste the deployed contract address into `.env` (`ESCROW_CONTRACT_ADDRESS=0x...`) and restart `npm start`.

## 3-Minute Demo Video Script
1. **0:00–0:40** — Connect wallet / switch to **QDay Aevum Testnet (`44005`)** with one click, show live `tQDAY` & `tUSD8` balances and RPC block height.
2. **0:40–1:30** — Register a verified **Confirmation of Payee** handle (`@designstudio`), use the **AI Payment Composer** to draft a 2-milestone `tUSD8` escrow, and inspect the generated **EIP-3009** typed-data payload (`tUSD8`, v2, chain `44005`).
3. **1:30–2:30** — Execute a **Gasless EIP-3009 Invoice Payment** ($0 `tQDAY` spent by payer), release Milestone 1 to the payee, and demonstrate deadline refund & dispute safety controls.
4. **2:30–3:00** — Show live transaction hash on `explorer-test.qday.info` and review `AevumPayEscrow.sol` safety checks.

## License
MIT
