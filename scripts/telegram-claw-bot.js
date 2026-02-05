/*
Telegram CLAW airdrop bot (minimal).

Behavior:
- When a user sends a message containing the keyword (default: "open"),
  the bot credits them with N "CLAW" points in a local JSON ledger and replies.

This is intentionally off-chain: it's a demo "mission" that the worker can execute
to produce a verifiable delivery artifact (ledger + sha256 hash) before payout.

Env:
- TELEGRAM_BOT_TOKEN (required unless TELEGRAM_DRY_RUN=true)
Optional:
- TELEGRAM_KEYWORD (default: open)
- TELEGRAM_REWARD (default: 1)
- TELEGRAM_LEDGER_PATH (default: data/claw-ledger.json)
- TELEGRAM_DURATION_SEC (default: 60)
 - TELEGRAM_DRY_RUN (default: false)
 - TELEGRAM_DRY_RUN_USERS (default: 5)
 - TELEGRAM_DRY_RUN_HITS_PER_USER (default: 2)
*/

import { config as loadEnv } from "dotenv";
// Let shell env override .env
loadEnv({ override: false });

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Bot } from "grammy";

function req(name) {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`Missing env var: ${name}`);
  return v;
}

function opt(name, fallback) {
  const v = (process.env[name] ?? "").trim();
  return v ? v : fallback;
}

function readLedger(ledgerPath) {
  try {
    const raw = fs.readFileSync(ledgerPath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { users: {} };
    if (!parsed.users || typeof parsed.users !== "object") parsed.users = {};
    return parsed;
  } catch {
    return { users: {} };
  }
}

function writeLedger(ledgerPath, ledger) {
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2), "utf8");
}

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export async function runTelegramClawDrop({
  token,
  keyword = "open",
  reward = 1,
  durationSec = 60,
  ledgerPath = path.resolve("data", "claw-ledger.json"),
  dryRun = false,
  dryRunUsers = 5,
  dryRunHitsPerUser = 2,
  onEvent,
}) {
  const keywordLower = String(keyword).toLowerCase();
  const safeReward = Number.isFinite(Number(reward)) ? Number(reward) : 1;
  if (safeReward <= 0) throw new Error("TELEGRAM_REWARD must be > 0");

  const absLedgerPath = path.resolve(ledgerPath);
  const startedAt = new Date().toISOString();

  if (dryRun) {
    if (typeof onEvent === "function") onEvent({ type: "started", dryRun: true });

    const ledger = readLedger(absLedgerPath);
    const users = Math.max(1, Number(dryRunUsers) || 5);
    const hits = Math.max(1, Number(dryRunHitsPerUser) || 2);

    for (let i = 0; i < users; i++) {
      const userId = String(100000 + i);
      if (!ledger.users[userId]) {
        ledger.users[userId] = {
          claw: 0,
          username: `dry_user_${i}`,
          firstName: "Dry",
          lastName: "Run",
          lastSeen: null,
          hits: 0,
        };
      }

      for (let j = 0; j < hits; j++) {
        ledger.users[userId].claw += safeReward;
        ledger.users[userId].hits += 1;
        ledger.users[userId].lastSeen = new Date().toISOString();
        if (typeof onEvent === "function") {
          onEvent({
            type: "reward",
            userId,
            reward: safeReward,
            balance: ledger.users[userId].claw,
            keyword: keywordLower,
            dryRun: true,
          });
        }
      }
    }

    writeLedger(absLedgerPath, ledger);
    const endedAt = new Date().toISOString();
    const ledgerHash = sha256File(absLedgerPath);
    const uniqueUsers = Object.keys(ledger.users ?? {}).length;
    const totalClaw = Object.values(ledger.users ?? {}).reduce((sum, u) => sum + (u?.claw ?? 0), 0);

    return {
      ok: true,
      dryRun: true,
      startedAt,
      endedAt,
      keyword,
      reward: safeReward,
      durationSec: Number(durationSec),
      ledgerPath: absLedgerPath,
      ledgerHash,
      uniqueUsers,
      totalClaw,
    };
  }

  if (!token) throw new Error("Missing token (set TELEGRAM_BOT_TOKEN or enable TELEGRAM_DRY_RUN=true)");
  const bot = new Bot(token);

  bot.on("message:text", async (ctx) => {
    const text = (ctx.message.text ?? "").toString();
    if (!text.toLowerCase().includes(keywordLower)) return;

    const from = ctx.from;
    const userId = from?.id;
    if (!userId) return;

    const ledger = readLedger(absLedgerPath);
    const key = String(userId);
    if (!ledger.users[key]) {
      ledger.users[key] = {
        claw: 0,
        username: from?.username ?? null,
        firstName: from?.first_name ?? null,
        lastName: from?.last_name ?? null,
        lastSeen: null,
        hits: 0,
      };
    }

    ledger.users[key].claw += safeReward;
    ledger.users[key].hits += 1;
    ledger.users[key].lastSeen = new Date().toISOString();
    writeLedger(absLedgerPath, ledger);

    const balance = ledger.users[key].claw;
    await ctx.reply(`✅ +${safeReward} CLAW. Balance: ${balance} CLAW`);

    if (typeof onEvent === "function") {
      onEvent({ type: "reward", userId: key, reward: safeReward, balance });
    }
  });

  await bot.start();
  if (typeof onEvent === "function") onEvent({ type: "started" });

  // Run for a fixed duration, then stop.
  await new Promise((r) => setTimeout(r, Number(durationSec) * 1000));

  await bot.stop();
  const endedAt = new Date().toISOString();

  // Ensure ledger exists for hashing.
  const ledger = readLedger(absLedgerPath);
  writeLedger(absLedgerPath, ledger);

  const ledgerHash = sha256File(absLedgerPath);
  const uniqueUsers = Object.keys(ledger.users ?? {}).length;
  const totalClaw = Object.values(ledger.users ?? {}).reduce((sum, u) => sum + (u?.claw ?? 0), 0);

  return {
    ok: true,
    startedAt,
    endedAt,
    keyword,
    reward: safeReward,
    durationSec: Number(durationSec),
    ledgerPath: absLedgerPath,
    ledgerHash,
    uniqueUsers,
    totalClaw,
  };
}

async function main() {
  const dryRun = (process.env.TELEGRAM_DRY_RUN ?? "").trim().toLowerCase() === "true";
  const token = dryRun ? (process.env.TELEGRAM_BOT_TOKEN ?? "").trim() : req("TELEGRAM_BOT_TOKEN");
  const keyword = opt("TELEGRAM_KEYWORD", "open");
  const reward = Number(opt("TELEGRAM_REWARD", "1"));
  const durationSec = Number(opt("TELEGRAM_DURATION_SEC", "60"));
  const ledgerPath = opt("TELEGRAM_LEDGER_PATH", path.resolve("data", "claw-ledger.json"));

  const dryRunUsers = Number(opt("TELEGRAM_DRY_RUN_USERS", "5"));
  const dryRunHitsPerUser = Number(opt("TELEGRAM_DRY_RUN_HITS_PER_USER", "2"));

  const result = await runTelegramClawDrop({
    token,
    keyword,
    reward,
    durationSec,
    ledgerPath,
    dryRun,
    dryRunUsers,
    dryRunHitsPerUser,
  });
  // Print a compact proof block for copy/paste
  console.log(JSON.stringify(result, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(String(err?.shortMessage || err?.message || err));
    process.exit(1);
  });
}
