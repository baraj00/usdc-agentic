/*
Client-side completion helper.

Use when a task is already Accepted and you want to trigger the payout (completeTask)
without creating a new task.

Requires:
- RPC_URL
- CLIENT_PRIVATE_KEY
- ESCROW_ADDRESS
- TASK_ID
*/

import { config as loadEnv } from "dotenv";
loadEnv({ override: true });

import { ethers } from "ethers";

const ESCROW_ABI = [
  "function usdc() view returns (address)",
  "function completeTask(uint256 taskId)",
  "function tasks(uint256) view returns (address client, address worker, uint256 amount, uint8 status, string mission)",
  "event TaskCompleted(uint256 indexed taskId, address indexed worker, uint256 amount)",
];

const ERC20_ABI = ["function balanceOf(address account) view returns (uint256)"];

function req(name) {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`Missing env var: ${name}`);
  return v;
}

async function main() {
  const rpcUrl = req("RPC_URL");
  const clientPk = req("CLIENT_PRIVATE_KEY");
  const escrowAddress = req("ESCROW_ADDRESS");
  const taskId = BigInt(req("TASK_ID"));

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const client = new ethers.Wallet(clientPk, provider);

  const net = await provider.getNetwork();
  if (net.chainId !== 84532n) {
    throw new Error(`Refusing to run: expected Base Sepolia chainId=84532, got ${net.chainId}`);
  }

  const escrow = new ethers.Contract(escrowAddress, ESCROW_ABI, client);
  const usdcAddress = await escrow.usdc();
  const usdc = new ethers.Contract(usdcAddress, ERC20_ABI, provider);

  const t = await escrow.tasks(taskId);
  const status = Number(t.status); // 0 Open, 1 Accepted, 2 Completed
  const clientAddr = await client.getAddress();

  console.log("contract address:", escrowAddress);
  console.log("taskId:", taskId.toString());
  console.log("task status:", status);
  console.log("task client:", t.client);
  console.log("task worker:", t.worker);
  console.log("task amount (USDC):", ethers.formatUnits(t.amount, 6));

  if (t.client.toLowerCase() !== clientAddr.toLowerCase()) {
    throw new Error(`This wallet is not the client for task ${taskId}. Expected ${t.client}, got ${clientAddr}`);
  }
  if (status !== 1) {
    throw new Error("Task is not Accepted; nothing to complete.");
  }

  const completeTx = await escrow.completeTask(taskId);
  console.log("completeTask tx hash:", completeTx.hash);
  const rcpt = await completeTx.wait();

  // Proof: final worker USDC balance
  const workerBal = await usdc.balanceOf(t.worker);
  console.log("final worker usdc balance:", ethers.formatUnits(workerBal, 6));

  // Optional: show that TaskCompleted event exists
  const iface = new ethers.Interface(ESCROW_ABI);
  const found = rcpt.logs.some((log) => {
    try {
      const parsed = iface.parseLog(log);
      return parsed?.name === "TaskCompleted";
    } catch {
      return false;
    }
  });
  console.log("TaskCompleted event in receipt:", found ? "yes" : "no");
}

main().catch((err) => {
  console.error(String(err?.shortMessage || err?.message || err));
  process.exit(1);
});
