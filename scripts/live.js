/*
One-command live demo runner (Windows-friendly).

Runs the two-agent flow without requiring two manual terminals:
- starts worker in background
- runs client once
- stops worker when client finishes

Env:
- uses the same env vars as worker/client
Optional:
- WORKER_ONCE=true|false (default true)
- WORKER_MAX_WAIT_SEC (default 3600)
- WORKER_POLL_MS (default 1500)
- WORKER_SCAN_LIMIT (default 50)
*/

import { config as loadEnv } from "dotenv";
// Let shell env override .env
loadEnv({ override: false });

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function withPrefix(stream, prefix) {
  let buf = "";
  stream.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    const parts = buf.split(/\r?\n/);
    buf = parts.pop() ?? "";
    for (const line of parts) {
      if (line.length) process.stdout.write(`${prefix} ${line}\n`);
      else process.stdout.write("\n");
    }
  });
  stream.on("end", () => {
    if (buf.length) process.stdout.write(`${prefix} ${buf}\n`);
    buf = "";
  });
}

function spawnNode(scriptRelPath, { name, env } = {}) {
  const scriptPath = path.resolve(process.cwd(), scriptRelPath);
  const child = spawn(process.execPath, [scriptPath], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: false,
  });

  withPrefix(child.stdout, `[${name}]`);
  withPrefix(child.stderr, `[${name} ERROR]`);

  return child;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function clampInt(value, fallback, min) {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(fallback);
  return String(Math.max(min, Math.floor(n)));
}

function makeRunId() {
  // Windows-friendly: no ':' in folder names.
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const rand = Math.random().toString(16).slice(2, 8);
  return `${ts}-${rand}`;
}

async function main() {
  const runId = (process.env.LIVE_RUN_ID ?? "").trim() || makeRunId();
  const runsRoot = (process.env.LIVE_RUNS_DIR ?? "runs").trim() || "runs";
  const runDir = path.resolve(runsRoot, runId);
  const deliveryDir = path.join(runDir, "deliveries");
  const codegenDir = path.join(runDir, "generated");

  fs.mkdirSync(deliveryDir, { recursive: true });
  fs.mkdirSync(codegenDir, { recursive: true });

  process.stdout.write(`live: runId=${runId}\n`);
  process.stdout.write(`live: runDir=${path.relative(process.cwd(), runDir)}\n`);

  const workerOnce = (process.env.WORKER_ONCE ?? "true").trim().toLowerCase() === "true";
  const workerMaxWaitSec = (process.env.WORKER_MAX_WAIT_SEC ?? "3600").trim();
  const workerPollMs = (process.env.WORKER_POLL_MS ?? "1500").trim();
  const workerScanLimit = (process.env.WORKER_SCAN_LIMIT ?? "50").trim();

  const disableClamp = (process.env.LIVE_DISABLE_CLAMP ?? "").trim().toLowerCase() === "true";
  const clientMaxWaitSec = disableClamp
    ? String(process.env.MAX_WAIT_SEC || "300")
    : clampInt(process.env.MAX_WAIT_SEC || "300", 300, 60);
  const clientPollMs = disableClamp
    ? String(process.env.POLL_MS || "1000")
    : clampInt(process.env.POLL_MS || "1000", 1000, 250);
  const clientDeliveryMaxWaitSec = disableClamp
    ? String(process.env.DELIVERY_MAX_WAIT_SEC || "180")
    : clampInt(process.env.DELIVERY_MAX_WAIT_SEC || "180", 180, 60);
  const clientDeliveryPollMs = disableClamp
    ? String(process.env.DELIVERY_POLL_MS || "500")
    : clampInt(process.env.DELIVERY_POLL_MS || "500", 500, 100);

  process.stdout.write(
    `live: starting worker (once=${workerOnce}, maxWaitSec=${workerMaxWaitSec}, pollMs=${workerPollMs})...\n`
  );

  const worker = spawnNode("scripts/worker.js", {
    name: "worker",
    env: {
      RUN_ID: runId,
      RUN_DIR: runDir,
      ONCE: workerOnce ? "true" : "false",
      MAX_WAIT_SEC: workerMaxWaitSec,
      POLL_MS: workerPollMs,
      SCAN_LIMIT: workerScanLimit,
      DELIVERY_DIR: deliveryDir,
      CODEGEN_DIR: codegenDir,
    },
  });

  // Give the worker a moment to boot and start polling.
  await sleep(800);

  process.stdout.write("live: running client...\n");
  const client = spawnNode("scripts/client.js", {
    name: "client",
    env: {
      RUN_ID: runId,
      RUN_DIR: runDir,
      MAX_WAIT_SEC: clientMaxWaitSec,
      POLL_MS: clientPollMs,
      DELIVERY_MAX_WAIT_SEC: clientDeliveryMaxWaitSec,
      DELIVERY_POLL_MS: clientDeliveryPollMs,
      DELIVERY_DIR: deliveryDir,
    },
  });

  const clientExitCode = await new Promise((resolve) => {
    client.on("exit", (code) => resolve(code ?? 1));
  });

  process.stdout.write(`live: client exited with code ${clientExitCode}\n`);

  // If worker is still running, stop it.
  if (!worker.killed) {
    process.stdout.write("live: stopping worker...\n");
    try {
      worker.kill();
    } catch {
      // ignore
    }
  }

  const workerExitCode = await Promise.race([
    new Promise((resolve) => worker.on("exit", (code) => resolve(code ?? 0))),
    sleep(2500).then(() => "timeout"),
  ]);

  if (workerExitCode === "timeout") {
    try {
      worker.kill("SIGKILL");
    } catch {
      // ignore
    }
  }

  process.exit(clientExitCode);
}

main().catch((err) => {
  process.stderr.write(String(err?.shortMessage || err?.message || err) + "\n");
  process.exit(1);
});
