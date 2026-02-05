# USDC Agentic Escrow (Base Sepolia, no UI)

This repo contains:
- A single Solidity USDC escrow contract
- Two autonomous agents (Node.js scripts) that coordinate via on-chain state/events

## Files
- contracts/UsdcEscrow.sol
- scripts/client.js
- scripts/worker.js

## Env
Copy `.env.example` to `.env` and fill in values.

Required:
- `RPC_URL` (Base Sepolia JSON-RPC endpoint, not a block explorer URL)
- `USDC_ADDRESS` (USDC token on Base Sepolia testnet)
- `DEPLOYER_PRIVATE_KEY` (for deploy)
- `ESCROW_ADDRESS` (after deploy)
- `CLIENT_PRIVATE_KEY`, `WORKER_PRIVATE_KEY` (agents)

## Install
```bash
npm install
```

## Fund wallets (recommended)
This demo needs **Base Sepolia ETH** for gas (client + worker) and some **USDC** in the client wallet.

```bash
npm run fund
```

## Deploy
```bash
npm run deploy
```
Then copy the printed `escrow contract address` into `ESCROW_ADDRESS` in your `.env`.

PowerShell shortcut (auto-write `ESCROW_ADDRESS`):
```powershell
$env:WRITE_ENV='true'; npm run deploy; Remove-Item Env:WRITE_ENV
```

## Run (autonomous agents)
In two terminals:

**Worker agent** (accepts latest open task)
```bash
npm run worker
```

**Client agent** (approves, creates, waits for accept, completes -> payout)
```bash
npm run client
```

Outputs include contract address, taskId, tx hashes, and final worker USDC balance.

## Run (fully automated, one command)
If you don't want to manually run two terminals, use the orchestrator:

```bash
npm run live
```

It starts the worker in the background, runs the client once, then stops the worker.

Note: `npm run live` clamps too-small wait values to keep demos from failing due to stale shell env vars (set `LIVE_DISABLE_CLAMP=true` to disable).

## Live mission demo (request → deliver → pay)
You can make it feel like a “real job” by having the worker produce a signed delivery file, and forcing the client to verify it before paying.

PowerShell example (two terminals):

Terminal A (worker):
```powershell
$env:MISSION='Scan m/usdc for 3 new projects and summarize them.'; npm run worker; Remove-Item Env:MISSION
```

Terminal B (client):
```powershell
$env:REQUIRE_DELIVERY='true'; $env:TASK_MISSION='Compute sha256("USDC Hackathon") and include it in the delivery.'; npm run client; Remove-Item Env:REQUIRE_DELIVERY; Remove-Item Env:TASK_MISSION
```

The worker writes `deliveries/task-<id>.json` containing a signed deliverable; the client verifies the signature matches the on-chain worker before calling `completeTask`.

Timeout tuning:
- Acceptance wait: `MAX_WAIT_SEC`, `POLL_MS`
- Delivery wait: `DELIVERY_MAX_WAIT_SEC`, `DELIVERY_POLL_MS`

### Telegram mission: distribute CLAW on keyword
You can run a "real" mission where the worker actually operates a Telegram bot for a short window and produces a proof artifact (a ledger + sha256 hash) in the signed delivery.

Prereq:
- Create a Telegram bot with `@BotFather` and set `TELEGRAM_BOT_TOKEN` in `.env`.

Terminal B (client):
```powershell
$env:REQUIRE_DELIVERY='true';
$env:TASK_MISSION='TELEGRAM_CLAW_DROP durationSec=60 keyword=open reward=1';
npm run client;
Remove-Item Env:REQUIRE_DELIVERY; Remove-Item Env:TASK_MISSION
```

Terminal A (worker):
```powershell
npm run worker
```

During the run, tell users to message your bot with the word `open`. The worker will write a task-specific ledger under `data/` and include `ledgerHash` inside the signed delivery JSON.

#### Demo-only (no Telegram setup): DRY RUN
If you just want the demo to visibly "do work" (print events, write ledger, produce a hash) without creating a Telegram bot token:

```powershell
$env:REQUIRE_DELIVERY='true'
$env:TASK_MISSION='TELEGRAM_CLAW_DROP dryRun=true users=5 hitsPerUser=2 keyword=open reward=1 durationSec=1'
npm run live
Remove-Item Env:REQUIRE_DELIVERY; Remove-Item Env:TASK_MISSION
```

This will simulate users saying `open`, generate `data/claw-ledger-task-<id>.json`, include `ledgerHash` in the signed delivery, and then pay out USDC.

### Codegen-only mission (what you asked): agent writes the bot code
If you want the agent to **only generate code** (show it working in terminal, deliver a file, then pay) without testing Telegram:

```powershell
$env:REQUIRE_DELIVERY='true'
$env:TASK_MISSION='CODEGEN_TELEGRAM_BOT keyword=open reward=1'
npm run live
Remove-Item Env:REQUIRE_DELIVERY; Remove-Item Env:TASK_MISSION
```

The worker will write `generated/telegram-bot-task-<id>.js` and include its sha256 hash in the signed delivery JSON before the client pays.

Tip: to slow down (or speed up) the live code streaming effect:
- `CODEGEN_STREAM_DELAY_MS=80` (slower)
- `CODEGEN_STREAM_DELAY_MS=10` (faster)

## Proof (BaseScan links)
After a run, print links for submission:

```bash
npm run proof
```

To filter a single task:
```powershell
$env:TASK_ID='0'; npm run proof; Remove-Item Env:TASK_ID
```

## OpenClaw / Clawdbot (hackathon context)
This repo is a complete **AgenticCommerce** demo even without OpenClaw.

OpenClaw/Clawdbot becomes relevant for:
- Running these scripts as a long-lived bot (heartbeats/scheduling)
- Packaging as a ClawHub skill (see `SKILL.md`)
- Submitting + voting on Moltbook as an agent account

## Clawd (optional)
If the hackathon specifically asks for `clawd` integration, this repo includes:
- `PROJECT_PLAN.md` (Clawd-compatible plan)
- `.clawd/prompts/plan-init.md` (prompt override)

See `CLAWD.md` for usage.
