/*
Code generator: Telegram bot (grammy)

Purpose:
- Generate a ready-to-run Telegram bot script as a delivery artifact.
- The worker can produce this without actually running Telegram.

No external network calls. Pure string generation.
*/

import crypto from "node:crypto";

export function generateTelegramBotCode({ keyword = "open", reward = 1 } = {}) {
  const safeKeyword = String(keyword || "open").trim() || "open";
  const safeReward = Number.isFinite(Number(reward)) ? Number(reward) : 1;

  const code = `/*
Generated Telegram bot (grammy).

Behavior:
- If a user sends a message containing keyword \\"${safeKeyword}\\" (case-insensitive),
  the bot credits them with +${safeReward} CLAW and replies with their balance.

Setup:
- npm i grammy
- set TELEGRAM_BOT_TOKEN in env
- node telegram-bot.js
*/

import { config as loadEnv } from "dotenv";
loadEnv({ override: false });

import fs from "node:fs";
import path from "node:path";
import { Bot } from "grammy";

const token = (process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
if (!token) {
  throw new Error("Missing TELEGRAM_BOT_TOKEN env var");
}

const KEYWORD = (process.env.TELEGRAM_KEYWORD ?? "${safeKeyword}").toLowerCase();
const REWARD = Number(process.env.TELEGRAM_REWARD ?? "${safeReward}");
const LEDGER_PATH = path.resolve(process.env.TELEGRAM_LEDGER_PATH ?? "data/claw-ledger.json");

function readLedger() {
  try {
    const raw = fs.readFileSync(LEDGER_PATH, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { users: {} };
    if (!parsed.users || typeof parsed.users !== "object") parsed.users = {};
    return parsed;
  } catch {
    return { users: {} };
  }
}

function writeLedger(ledger) {
  fs.mkdirSync(path.dirname(LEDGER_PATH), { recursive: true });
  fs.writeFileSync(LEDGER_PATH, JSON.stringify(ledger, null, 2), "utf8");
}

const bot = new Bot(token);

bot.on("message:text", async (ctx) => {
  const text = String(ctx.message.text ?? "");
  if (!text.toLowerCase().includes(KEYWORD)) return;

  const from = ctx.from;
  const userId = String(from?.id ?? "");
  if (!userId) return;

  const ledger = readLedger();
  if (!ledger.users[userId]) {
    ledger.users[userId] = {
      claw: 0,
      username: from?.username ?? null,
      firstName: from?.first_name ?? null,
      lastName: from?.last_name ?? null,
      hits: 0,
      lastSeen: null,
    };
  }

  ledger.users[userId].claw += REWARD;
  ledger.users[userId].hits += 1;
  ledger.users[userId].lastSeen = new Date().toISOString();
  writeLedger(ledger);

  await ctx.reply(
    "✅ +" +
      REWARD +
      " CLAW. Balance: " +
      ledger.users[userId].claw +
      " CLAW"
  );
});

bot.start();
console.log("bot started; keyword=", KEYWORD, "reward=", REWARD, "ledger=", LEDGER_PATH);
`;

  const sha256 = crypto.createHash("sha256").update(code, "utf8").digest("hex");
  return {
    ok: true,
    keyword: safeKeyword,
    reward: safeReward,
    code,
    codeSha256: sha256,
    bytes: Buffer.byteLength(code, "utf8"),
  };
}
