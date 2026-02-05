/*
Read-only status helper.

Prints:
- chainId (expects Base Sepolia 84532)
- derived addresses for deployer/client/worker (no keys printed)
- ETH balances and USDC balances
- optional: escrow contract info if ESCROW_ADDRESS is set

No transactions are sent.
*/

import { config as loadEnv } from "dotenv";
loadEnv({ override: true });

import { ethers } from "ethers";

const ERC20_ABI = [
  "function balanceOf(address account) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
];

const ESCROW_ABI = [
  "function usdc() view returns (address)",
  "function taskCount() view returns (uint256)",
  "function tasks(uint256) view returns (address client, address worker, uint256 amount, uint8 status)",
];

function opt(name) {
  const v = (process.env[name] ?? "").trim();
  return v || null;
}

function req(name) {
  const v = opt(name);
  if (!v) throw new Error(`Missing env var: ${name}`);
  return v;
}

async function printWallet(provider, usdc, label, pk) {
  if (!pk) return;
  const w = new ethers.Wallet(pk, provider);
  const addr = await w.getAddress();
  const [ethBal, tokenBal] = await Promise.all([
    provider.getBalance(addr),
    usdc.balanceOf(addr),
  ]);

  console.log(`${label} address:`, addr);
  console.log(`${label} ETH:`, ethers.formatEther(ethBal));
  console.log(`${label} USDC:`, ethers.formatUnits(tokenBal, 6));
}

async function main() {
  const rpcUrl = req("RPC_URL");
  const usdcAddress = req("USDC_ADDRESS");

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const net = await provider.getNetwork();
  console.log("chainId:", net.chainId.toString());
  if (net.chainId !== 84532n) {
    throw new Error(`Expected Base Sepolia chainId=84532, got ${net.chainId}`);
  }

  const usdc = new ethers.Contract(usdcAddress, ERC20_ABI, provider);
  try {
    const [sym, dec] = await Promise.all([usdc.symbol(), usdc.decimals()]);
    console.log("token:", sym, "decimals:", dec.toString());
  } catch {
    console.log("token: (metadata not readable)");
  }

  await printWallet(provider, usdc, "deployer", opt("DEPLOYER_PRIVATE_KEY"));
  await printWallet(provider, usdc, "client", opt("CLIENT_PRIVATE_KEY"));
  await printWallet(provider, usdc, "worker", opt("WORKER_PRIVATE_KEY"));

  const escrowAddr = opt("ESCROW_ADDRESS");
  if (escrowAddr) {
    const escrow = new ethers.Contract(escrowAddr, ESCROW_ABI, provider);
    console.log("escrow address:", escrowAddr);
    const [escrowUsdc, count] = await Promise.all([escrow.usdc(), escrow.taskCount()]);
    console.log("escrow.usdc:", escrowUsdc);
    console.log("taskCount:", count.toString());
  } else {
    console.log("escrow address: (not set yet)");
  }
}

main().catch((err) => {
  console.error(String(err?.shortMessage || err?.message || err));
  process.exit(1);
});
