/*
Autonomous Client Agent (no UI, no human-in-loop once running)

Flow:
1) Approves USDC for the escrow contract
2) Creates a task by depositing USDC into escrow
3) Waits for an on-chain acceptance by any worker agent
4) Completes the task, triggering an on-chain USDC payout to the worker

This script coordinates purely via contract state/events, so it can run unattended.
*/

import { config as loadEnv } from "dotenv";
// Let process-level env vars override .env (PowerShell-friendly)
loadEnv({ override: false });

import fs from "node:fs";
import path from "node:path";
import { ethers } from "ethers";

const ESCROW_ABI = [
  "function usdc() view returns (address)",
  "function createTask(uint256 amount, string mission) returns (uint256 taskId)",
  "function completeTask(uint256 taskId)",
  "function tasks(uint256) view returns (address client, address worker, uint256 amount, uint8 status, string mission)",
  "event TaskCreated(uint256 indexed taskId, address indexed client, uint256 amount, string mission)",
  "event TaskAccepted(uint256 indexed taskId, address indexed worker)",
  "event TaskCompleted(uint256 indexed taskId, address indexed worker, uint256 amount)",
];

const ERC20_ABI = [
  "function approve(address spender, uint256 value) returns (bool)",
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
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

async function waitForDelivery({ taskId, escrowAddress, expectedWorker, deliveryMaxWaitSec, deliveryPollMs }) {
  const requireDelivery = (process.env.REQUIRE_DELIVERY ?? "").trim().toLowerCase() === "true";
  if (!requireDelivery) return null;

  const deliveryDir = (process.env.DELIVERY_DIR ?? "deliveries").trim() || "deliveries";
  const filePath = path.resolve(deliveryDir, `task-${taskId.toString()}.json`);

  console.log("require delivery: true");
  console.log("waiting delivery file:", toRel(filePath));

  const start = Date.now();
  while (true) {
    if (fs.existsSync(filePath)) break;
    const elapsedSec = (Date.now() - start) / 1000;
    if (elapsedSec > deliveryMaxWaitSec) {
      throw new Error(`Timed out waiting for delivery file (>${deliveryMaxWaitSec}s): ${toRel(filePath)}`);
    }
    await sleep(deliveryPollMs);
  }

  const raw = fs.readFileSync(filePath, "utf8");
  const delivery = JSON.parse(raw);

  // Verify signature binds deliverable to this escrow + task + worker.
  const message = JSON.stringify({
    escrow: escrowAddress,
    taskId: taskId.toString(),
    worker: delivery.worker,
    mission: delivery.mission,
    outputHash: delivery.outputHash,
    timestamp: delivery.timestamp,
  });

  const recovered = ethers.verifyMessage(message, delivery.signature);
  if (recovered.toLowerCase() !== expectedWorker.toLowerCase()) {
    throw new Error(`Bad delivery signature. Expected ${expectedWorker}, got ${recovered}`);
  }
  if ((delivery.worker ?? "").toLowerCase() !== expectedWorker.toLowerCase()) {
    throw new Error(`Delivery worker mismatch. Expected ${expectedWorker}, got ${delivery.worker}`);
  }

  console.log("delivery verified (signature ok)");
  console.log("delivery mission:", delivery.mission);
  console.log("delivery outputHash:", delivery.outputHash);

  return delivery;
}

async function main() {
  const rpcUrl = req("RPC_URL");
  const clientPk = req("CLIENT_PRIVATE_KEY");
  const escrowAddress = req("ESCROW_ADDRESS");

  // Fixed USDC amount in *micro* units (6 decimals). Default: 1 USDC.
  const amountUsdc = process.env.USDC_AMOUNT || "1";
  const amount = ethers.parseUnits(amountUsdc, 6);
  const mission = (process.env.TASK_MISSION ?? "").trim() || "Demo mission: accept this task and provide a signed delivery.";

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const client = new ethers.Wallet(clientPk, provider);

  const net = await provider.getNetwork();
  if (net.chainId !== 84532n) {
    throw new Error(`Refusing to run: expected Base Sepolia chainId=84532, got ${net.chainId}`);
  }

  const escrow = new ethers.Contract(escrowAddress, ESCROW_ABI, client);
  const usdcAddress = await escrow.usdc();
  const usdc = new ethers.Contract(usdcAddress, ERC20_ABI, client);

  console.log("contract address:", escrowAddress);
  console.log("usdc address:", usdcAddress);
  console.log("client:", await client.getAddress());
  console.log("amount (USDC):", amountUsdc);
  console.log("mission:", mission);

  const clientAddr = await client.getAddress();
  const [ethBal, usdcBal] = await Promise.all([
    provider.getBalance(clientAddr),
    usdc.balanceOf(clientAddr),
  ]);
  if (ethBal === 0n) {
    throw new Error("Client has 0 ETH on Base Sepolia. Fund it with testnet ETH for gas, then retry.");
  }
  if (usdcBal < amount) {
    throw new Error(
      `Client USDC balance too low. Have ${ethers.formatUnits(usdcBal, 6)} USDC, need ${amountUsdc} USDC.`
    );
  }

  // 1) Approve
  const allowance = await usdc.allowance(clientAddr, escrowAddress);
  if (allowance < amount) {
    const approveTx = await usdc.approve(escrowAddress, amount);
    console.log("approve tx hash:", approveTx.hash);
    await approveTx.wait();

    // Some RPC providers are eventually-consistent; poll allowance until it reflects on-chain.
    const approveStart = Date.now();
    while (true) {
      const a = await usdc.allowance(clientAddr, escrowAddress);
      if (a >= amount) break;
      const elapsed = (Date.now() - approveStart) / 1000;
      if (elapsed > 30) {
        throw new Error("Allowance not updated after approve; try again or change RPC provider.");
      }
      await sleep(1000);
    }
  } else {
    console.log("approve: already sufficient allowance");
  }

  // 2) Create task
  const createTx = await escrow.createTask(amount, mission);
  console.log("createTask tx hash:", createTx.hash);
  const createRcpt = await createTx.wait();

  // Parse TaskCreated(taskId, client, amount)
  const iface = new ethers.Interface(ESCROW_ABI);
  let taskId = null;
  for (const log of createRcpt.logs) {
    try {
      const parsed = iface.parseLog(log);
      if (parsed?.name === "TaskCreated") {
        taskId = parsed.args.taskId;
        break;
      }
    } catch {
      // ignore non-matching logs
    }
  }
  if (taskId === null) throw new Error("TaskCreated event not found in receipt");

  console.log("taskId:", taskId.toString());

  // 3) Wait until worker accepts (autonomous coordination via chain state)
  const maxWaitSec = Number(process.env.MAX_WAIT_SEC || "300");
  const pollMs = Number(process.env.POLL_MS || "3000");
  const deliveryMaxWaitSec = Number(
    process.env.DELIVERY_MAX_WAIT_SEC || String(Math.max(120, maxWaitSec))
  );
  const deliveryPollMs = Number(process.env.DELIVERY_POLL_MS || "500");
  const start = Date.now();

  console.log("waiting for worker acceptance...");

  let worker = null;
  let loops = 0;
  while (true) {
    let t;
    try {
      t = await escrow.tasks(taskId);
    } catch (e) {
      // Some providers briefly fail eth_call right after a tx; retry.
      await sleep(pollMs);
      continue;
    }

    const status = Number(t.status);
    worker = t.worker;

    // Status enum: 0 Open, 1 Accepted, 2 Completed
    if (status === 1 && worker !== ethers.ZeroAddress) {
      console.log("accepted by worker:", worker);
      break;
    }

    const elapsedSec = (Date.now() - start) / 1000;
    if (elapsedSec > maxWaitSec) {
      throw new Error(`Timed out waiting for acceptance (>${maxWaitSec}s). Run worker agent.`);
    }

    loops++;
    if (loops % Math.max(1, Math.floor(10000 / pollMs)) === 0) {
      console.log(`still waiting... elapsed ${Math.floor(elapsedSec)}s (status=${status})`);
    }

    await sleep(pollMs);
  }

  // 4) Complete task -> payout
  await waitForDelivery({
    taskId,
    escrowAddress,
    expectedWorker: worker,
    deliveryMaxWaitSec,
    deliveryPollMs,
  });

  const completeTx = await escrow.completeTask(taskId);
  console.log("completeTask tx hash:", completeTx.hash);
  await completeTx.wait();

  // Proof: final worker USDC balance
  const workerBal = await usdc.balanceOf(worker);
  console.log("final worker usdc balance:", ethers.formatUnits(workerBal, 6));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
