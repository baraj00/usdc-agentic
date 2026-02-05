/*
Proof helper for hackathon submissions.

Reads on-chain events and prints BaseScan links:
- TaskCreated
- TaskAccepted
- TaskCompleted

Env:
- RPC_URL
- ESCROW_ADDRESS
Optional:
- TASK_ID (to filter a single task)
- START_BLOCK (default: latest-50000)
*/

import { config as loadEnv } from "dotenv";
loadEnv({ override: true });

import { ethers } from "ethers";

const ESCROW_ABI = [
  "function usdc() view returns (address)",
  "event TaskCreated(uint256 indexed taskId, address indexed client, uint256 amount, string mission)",
  "event TaskAccepted(uint256 indexed taskId, address indexed worker)",
  "event TaskCompleted(uint256 indexed taskId, address indexed worker, uint256 amount)",
];

function req(name) {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`Missing env var: ${name}`);
  return v;
}

function opt(name) {
  const v = (process.env[name] ?? "").trim();
  return v || null;
}

function basescanTxUrl(hash) {
  return `https://sepolia.basescan.org/tx/${hash}`;
}

function basescanAddressUrl(addr) {
  return `https://sepolia.basescan.org/address/${addr}`;
}

async function queryFilterChunked(contract, filter, fromBlock, toBlock, chunkSize, delayMs) {
  const out = [];
  for (let start = fromBlock; start <= toBlock; start += chunkSize) {
    const end = Math.min(toBlock, start + chunkSize - 1);
    const events = await contract.queryFilter(filter, start, end);
    out.push(...events);
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
  }
  return out;
}

async function getLogsChunked({ provider, address, topics, fromBlock, toBlock, chunkSize, delayMs }) {
  const logs = [];
  for (let start = fromBlock; start <= toBlock; start += chunkSize) {
    const end = Math.min(toBlock, start + chunkSize - 1);
    const filter = { address, fromBlock: start, toBlock: end, topics };

    // Retry a couple times on flaky RPC/provider throttling.
    let attempt = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      try {
        const chunk = await provider.getLogs(filter);
        logs.push(...chunk);
        break;
      } catch (e) {
        attempt++;
        if (attempt >= 4) {
          const msg = String(e?.shortMessage || e?.message || e);
          throw new Error(`getLogs failed for block range ${start}-${end}: ${msg}`);
        }
        // Backoff
        const wait = delayMs * attempt * 2;
        await new Promise((r) => setTimeout(r, wait));
      }
    }

    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
  }
  return logs;
}

async function main() {
  const rpcUrl = req("RPC_URL");
  const escrowAddress = req("ESCROW_ADDRESS");

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const net = await provider.getNetwork();
  if (net.chainId !== 84532n) {
    throw new Error(`Refusing to run: expected Base Sepolia chainId=84532, got ${net.chainId}`);
  }

  const escrow = new ethers.Contract(escrowAddress, ESCROW_ABI, provider);
  const escrowUsdc = await escrow.usdc();

  console.log("chainId:", net.chainId.toString());
  console.log("escrow:", escrowAddress);
  console.log("escrow link:", basescanAddressUrl(escrowAddress));
  console.log("escrow.usdc:", escrowUsdc);

  const latest = await provider.getBlockNumber();
  const toBlockEnv = opt("TO_BLOCK");
  const toBlock = toBlockEnv ? Math.min(latest, Number(toBlockEnv)) : latest;
  const startBlockEnv = opt("START_BLOCK");
  // Smaller default window to avoid RPC provider limits. You can set START_BLOCK to go earlier.
  const startBlock = startBlockEnv ? Math.max(0, Number(startBlockEnv)) : Math.max(0, toBlock - 200);

  // NOTE: Some Alchemy free-tier endpoints limit eth_getLogs to a 10-block range.
  // Defaults are set to be compatible; override via env if your provider allows bigger ranges.
  const chunkSize = Number(opt("CHUNK_SIZE") || "10");
  const delayMs = Number(opt("CHUNK_DELAY_MS") || "350");

  const taskIdEnv = opt("TASK_ID");
  const taskId = taskIdEnv ? BigInt(taskIdEnv) : null;

  if (chunkSize <= 10 && toBlock - startBlock > 5000) {
    throw new Error(
      `Refusing to scan ${toBlock - startBlock} blocks with CHUNK_SIZE=${chunkSize}. ` +
        `Set START_BLOCK close to your tx (example: START_BLOCK=${toBlock - 500}).`
    );
  }

  console.log("fromBlock:", startBlock, "toBlock:", toBlock);
  if (taskId !== null) console.log("filter TASK_ID:", taskId.toString());
  console.log("chunkSize:", chunkSize, "delayMs:", delayMs);

  // Use raw getLogs with OR-topics; more robust across providers.
  const iface = new ethers.Interface(ESCROW_ABI);
  const tCreated = iface.getEvent("TaskCreated").topicHash;
  const tAccepted = iface.getEvent("TaskAccepted").topicHash;
  const tCompleted = iface.getEvent("TaskCompleted").topicHash;
  const taskTopic = taskId !== null ? ethers.zeroPadValue(ethers.toBeHex(taskId), 32) : null;

  // topics[0] OR across our event signatures; topics[1] optionally pins taskId.
  const topics = [[tCreated, tAccepted, tCompleted], taskTopic].filter((x) => x !== null);

  let rawLogs;
  try {
    rawLogs = await getLogsChunked({
      provider,
      address: escrowAddress,
      topics,
      fromBlock: startBlock,
      toBlock,
      chunkSize,
      delayMs,
    });
  } catch (e) {
    const msg = String(e?.shortMessage || e?.message || e);
    throw new Error(
      `Failed to fetch logs. Try smaller CHUNK_SIZE (e.g. 200) or larger CHUNK_DELAY_MS. Last error: ${msg}`
    );
  }

  const created = [];
  const accepted = [];
  const completed = [];
  for (const log of rawLogs) {
    let parsed;
    try {
      parsed = iface.parseLog(log);
    } catch {
      continue;
    }
    if (parsed.name === "TaskCreated") created.push({ args: parsed.args, transactionHash: log.transactionHash });
    if (parsed.name === "TaskAccepted") accepted.push({ args: parsed.args, transactionHash: log.transactionHash });
    if (parsed.name === "TaskCompleted") completed.push({ args: parsed.args, transactionHash: log.transactionHash });
  }

  const byTask = new Map();
  function ensure(id) {
    const key = id.toString();
    if (!byTask.has(key)) byTask.set(key, { taskId: key });
    return byTask.get(key);
  }

  for (const e of created) {
    const rec = ensure(e.args.taskId);
    rec.client = e.args.client;
    rec.amount = e.args.amount;
    if (e.args.mission) rec.mission = e.args.mission;
    rec.createdTx = e.transactionHash;
  }

  for (const e of accepted) {
    const rec = ensure(e.args.taskId);
    rec.worker = e.args.worker;
    rec.acceptedTx = e.transactionHash;
  }

  for (const e of completed) {
    const rec = ensure(e.args.taskId);
    rec.worker = e.args.worker;
    rec.amount = e.args.amount;
    rec.completedTx = e.transactionHash;
  }

  const rows = [...byTask.values()].sort((a, b) => Number(a.taskId) - Number(b.taskId));

  if (rows.length === 0) {
    console.log("no events found in range");
    console.log("tip: set START_BLOCK to an earlier block if needed");
    return;
  }

  console.log("\nTasks:");
  for (const r of rows) {
    const amount = r.amount ? ethers.formatUnits(r.amount, 6) : "?";
    console.log(`- taskId ${r.taskId} amount ${amount} USDC`);
    if (r.mission) console.log(`  mission: ${r.mission}`);
    if (r.client) console.log(`  client: ${r.client}`);
    if (r.worker) console.log(`  worker: ${r.worker}`);
    if (r.createdTx) console.log(`  TaskCreated:   ${r.createdTx}  ${basescanTxUrl(r.createdTx)}`);
    if (r.acceptedTx) console.log(`  TaskAccepted:  ${r.acceptedTx}  ${basescanTxUrl(r.acceptedTx)}`);
    if (r.completedTx) console.log(`  TaskCompleted: ${r.completedTx}  ${basescanTxUrl(r.completedTx)}`);
  }
}

main().catch((err) => {
  console.error(String(err?.shortMessage || err?.message || err));
  process.exit(1);
});
