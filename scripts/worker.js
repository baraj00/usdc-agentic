/*
Autonomous Worker Agent (no UI, no human-in-loop once running)

Flow:
- Scans for an open task (or uses TASK_ID if provided)
- Accepts the task on-chain

This is intentionally simple: it makes a single on-chain decision (accept) and records proof via tx hash.
*/

import { config as loadEnv } from "dotenv";
// Let process-level env vars override .env, so you can do:
// $env:ONCE="true"; npm run worker
loadEnv({ override: false });

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ethers } from "ethers";

import { runTelegramClawDrop } from "./telegram-claw-bot.js";
import { generateTelegramBotCode } from "./codegen-telegram-bot.js";

const ESCROW_ABI = [
  "function taskCount() view returns (uint256)",
  "function tasks(uint256) view returns (address client, address worker, uint256 amount, uint8 status, string mission)",
  "function acceptTask(uint256 taskId)",
  "event TaskAccepted(uint256 indexed taskId, address indexed worker)",
];

function req(name) {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`Missing env var: ${name}`);
  return v;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function toRel(p) {
  try {
    const rel = path.relative(process.cwd(), p);
    return rel && !rel.startsWith("..") ? rel : p;
  } catch {
    return p;
  }
}

async function findLatestOpenTaskId(escrow, scanLimit) {
  const count = await escrow.taskCount();
  if (count === 0n) throw new Error("No tasks exist");

  const start = count - 1n;
  const limit = BigInt(scanLimit);

  let scanned = 0n;
  for (let i = start; i >= 0n; i--) {
    const t = await escrow.tasks(i);
    const status = Number(t.status); // 0 Open, 1 Accepted, 2 Completed
    if (status === 0 && t.worker === ethers.ZeroAddress) {
      return i;
    }

    scanned++;
    if (scanned >= limit) break;
    if (i === 0n) break;
  }

  throw new Error(`No open task found in last ${scanLimit} tasks`);
}

async function main() {
  const rpcUrl = req("RPC_URL");
  const workerPk = req("WORKER_PRIVATE_KEY");
  const escrowAddress = req("ESCROW_ADDRESS");

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const worker = new ethers.Wallet(workerPk, provider);
  const escrow = new ethers.Contract(escrowAddress, ESCROW_ABI, worker);

  const net = await provider.getNetwork();
  if (net.chainId !== 84532n) {
    throw new Error(`Refusing to run: expected Base Sepolia chainId=84532, got ${net.chainId}`);
  }

  const workerAddr = await worker.getAddress();
  const ethBal = await provider.getBalance(workerAddr);
  if (ethBal === 0n) {
    throw new Error("Worker has 0 ETH on Base Sepolia. Fund it with testnet ETH for gas, then retry.");
  }

  console.log("contract address:", escrowAddress);
  console.log("worker:", workerAddr);

  // Polling mode is always-on by default: accept, write delivery, then keep waiting.
  // Set ONCE=true to exit after the first accepted task.
  const once = (process.env.ONCE ?? "").trim().toLowerCase() === "true";

  const overrideMission = (process.env.MISSION ?? "").trim();
  const deliveryDir = (process.env.DELIVERY_DIR ?? "deliveries").trim() || "deliveries";

  async function streamTextLines(label, text, delayMs) {
    const ms = Number(delayMs);
    const wait = Number.isFinite(ms) ? Math.max(0, ms) : 0;
    const lines = String(text || "").split(/\r?\n/);

    console.log(`--- BEGIN ${label} (${lines.length} lines) ---`);
    for (const line of lines) {
      process.stdout.write(line + "\n");
      if (wait > 0) await sleep(wait);
    }
    console.log(`--- END ${label} ---`);
  }

  function parseKvArgs(str) {
    // Parses: key=value key2=value2
    const out = {};
    for (const part of String(str || "").split(/\s+/).filter(Boolean)) {
      const idx = part.indexOf("=");
      if (idx === -1) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (!k) continue;
      out[k] = v;
    }
    return out;
  }

  async function maybeRunMission(mission, taskId) {
    // Mission types:
    // - TELEGRAM_CLAW_DROP durationSec=60 keyword=open reward=1 [dryRun=true users=5 hitsPerUser=2]
    // - CODEGEN_TELEGRAM_BOT keyword=open reward=1
    const m = String(mission || "").trim();
    const head = m.split(/\s+/)[0] || "";
    if (head !== "TELEGRAM_CLAW_DROP" && head !== "CODEGEN_TELEGRAM_BOT") return null;

    const args = parseKvArgs(m.slice(head.length).trim());
    const keyword = String(args.keyword ?? process.env.TELEGRAM_KEYWORD ?? "open");
    const reward = Number(args.reward ?? process.env.TELEGRAM_REWARD ?? "1");

    if (head === "CODEGEN_TELEGRAM_BOT") {
      console.log(`mission: CODEGEN_TELEGRAM_BOT (keyword=${keyword}, reward=${reward})`);
      const generated = generateTelegramBotCode({ keyword, reward });

      const stream = String(process.env.CODEGEN_STREAM ?? "true").trim().toLowerCase() !== "false";
      // Default a bit slower so it looks like "live coding" in the terminal.
      const streamDelayMs = Number(process.env.CODEGEN_STREAM_DELAY_MS ?? "35");
      if (stream) {
        await streamTextLines("GENERATED TELEGRAM BOT CODE", generated.code, streamDelayMs);
      } else {
        console.log("(code streaming disabled via CODEGEN_STREAM=false)");
      }

      const outDir = path.resolve((process.env.CODEGEN_DIR ?? "generated").trim() || "generated");
      fs.mkdirSync(outDir, { recursive: true });
      const filePath = path.join(outDir, `telegram-bot-task-${taskId.toString()}.js`);
      fs.writeFileSync(filePath, generated.code, "utf8");

      const fileHash = crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
      console.log("code generated:", toRel(filePath));
      console.log("code sha256:", fileHash);

      return {
        type: "CODEGEN_TELEGRAM_BOT",
        keyword: generated.keyword,
        reward: generated.reward,
        filePath,
        bytes: generated.bytes,
        codeSha256: generated.codeSha256,
        fileSha256: fileHash,
      };
    }

    const durationSec = Number(args.durationSec ?? process.env.TELEGRAM_DURATION_SEC ?? "60");

    const dryRun = String(args.dryRun ?? process.env.TELEGRAM_DRY_RUN ?? "false").toLowerCase() === "true";
    const dryRunUsers = Number(args.users ?? process.env.TELEGRAM_DRY_RUN_USERS ?? "5");
    const dryRunHitsPerUser = Number(args.hitsPerUser ?? process.env.TELEGRAM_DRY_RUN_HITS_PER_USER ?? "2");

    const token = (process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
    if (!token && !dryRun) {
      throw new Error(
        "Mission TELEGRAM_CLAW_DROP requires TELEGRAM_BOT_TOKEN in env (Telegram bot token)."
      );
    }

    const ledgerPath = path.resolve(
      (process.env.TELEGRAM_LEDGER_PATH ?? path.join("data", `claw-ledger-task-${taskId.toString()}.json`)).trim()
    );

    console.log(
      `mission: TELEGRAM_CLAW_DROP (durationSec=${durationSec}, keyword=${keyword}, reward=${reward}, dryRun=${dryRun})`
    );

    const result = await runTelegramClawDrop({
      token,
      keyword,
      reward,
      durationSec,
      ledgerPath,
      dryRun,
      dryRunUsers,
      dryRunHitsPerUser,
      onEvent: (ev) => {
        if (ev?.type === "started") console.log("telegram bot started");
        if (ev?.type === "reward") console.log(`telegram reward user=${ev.userId} +${ev.reward} claw`);
      },
    });

    return {
      type: "TELEGRAM_CLAW_DROP",
      ...result,
    };
  }

  async function writeDelivery(taskId) {
    let chainMission = "";
    try {
      const t = await escrow.tasks(taskId);
      chainMission = (t.mission ?? "").toString();
    } catch {
      // ignore
    }

    const mission = overrideMission || chainMission || "Summarize the mission and produce a signed delivery.";

    const missionResult = await maybeRunMission(mission, taskId);

    const output = {
      ok: true,
      mission,
      missionResult,
      worker: workerAddr,
      taskId: taskId.toString(),
      escrow: escrowAddress,
      wordCount: mission.split(/\s+/).filter(Boolean).length,
      reversedMission: mission.split("").reverse().join(""),
    };
    const outputJson = JSON.stringify(output);
    const outputHash = crypto.createHash("sha256").update(outputJson).digest("hex");
    const timestamp = new Date().toISOString();

    const message = JSON.stringify({
      escrow: escrowAddress,
      taskId: taskId.toString(),
      worker: workerAddr,
      mission,
      outputHash,
      timestamp,
    });
    const signature = await worker.signMessage(message);

    const delivery = {
      escrow: escrowAddress,
      taskId: taskId.toString(),
      worker: workerAddr,
      mission,
      output,
      outputHash,
      timestamp,
      signature,
    };

    fs.mkdirSync(path.resolve(deliveryDir), { recursive: true });
    const filePath = path.resolve(deliveryDir, `task-${taskId.toString()}.json`);
    fs.writeFileSync(filePath, JSON.stringify(delivery, null, 2), "utf8");
    console.log("delivery written:", toRel(filePath));
  }

  // If TASK_ID is given, accept exactly that task and exit.
  if (process.env.TASK_ID) {
    const taskId = BigInt(process.env.TASK_ID);
    console.log("taskId:", taskId.toString());
    const acceptTx = await escrow.acceptTask(taskId);
    console.log("acceptTask tx hash:", acceptTx.hash);
    await acceptTx.wait();
    await writeDelivery(taskId);
    return;
  }

  // Otherwise: poll for an open task so the worker can be started BEFORE the client.
  const scanLimit = Number(process.env.SCAN_LIMIT || "20");
  const pollMs = Number(process.env.POLL_MS || "3000");
  const maxWaitSec = Number(process.env.MAX_WAIT_SEC || "300");
  const start = Date.now();

  console.log(
    `mode: polling (scanLimit=${scanLimit}, pollMs=${pollMs}, maxWaitSec=${maxWaitSec}, once=${once})`
  );
  console.log("waiting for an OPEN task...");

  let loops = 0;

  while (true) {
    try {
      const taskId = await findLatestOpenTaskId(escrow, scanLimit);
      console.log("taskId:", taskId.toString());

      const acceptTx = await escrow.acceptTask(taskId);
      console.log("acceptTask tx hash:", acceptTx.hash);
      await acceptTx.wait();
      await writeDelivery(taskId);
      if (once) return;

      console.log("accepted + delivered; continuing to watch for the next OPEN task...");
      loops = 0;
      continue;
    } catch (err) {
      const msg = String(err?.shortMessage || err?.message || err);
      const elapsedSec = (Date.now() - start) / 1000;
      if (elapsedSec > maxWaitSec) {
        throw new Error(`Timed out waiting for an open task (>${maxWaitSec}s). Last error: ${msg}`);
      }

      // Common expected states: no tasks yet, or no open task yet.
      if (
        msg.includes("No tasks exist") ||
        msg.includes("No open task found") ||
        msg.includes("bad taskId")
      ) {
        loops++;
        if (loops % Math.max(1, Math.floor(10000 / pollMs)) === 0) {
          console.log(`still waiting... elapsed ${Math.floor(elapsedSec)}s`);
        }
        await sleep(pollMs);
        continue;
      }

      // Unexpected error: surface it.
      throw err;
    }
  }
}

main().catch((err) => {
  console.error(String(err?.shortMessage || err?.message || err));
  process.exit(1);
});
