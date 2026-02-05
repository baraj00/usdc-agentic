/*
Funds the demo wallets on Base Sepolia so the agents can run end-to-end.

What it does (from DEPLOYER_PRIVATE_KEY):
- Sends small ETH amounts to CLIENT and WORKER for gas
- Sends some USDC to CLIENT so it can create a task

Safe defaults, skips transfers if balances already sufficient.
*/

import { config as loadEnv } from "dotenv";
loadEnv({ override: true });

import { ethers } from "ethers";

const ERC20_ABI = [
  "function transfer(address to, uint256 value) returns (bool)",
  "function balanceOf(address account) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
];

function req(name) {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`Missing env var: ${name}`);
  return v;
}

function numEnv(name, fallback) {
  const raw = (process.env[name] ?? "").trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid ${name}: ${raw}`);
  return n;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function sendEthIfNeeded({ provider, from, to, minEth, topUpEth }) {
  const bal = await provider.getBalance(to);
  if (bal >= ethers.parseEther(String(minEth))) {
    console.log(`skip ETH: ${to} already has >= ${minEth}`);
    return null;
  }

  const tx = await from.sendTransaction({
    to,
    value: ethers.parseEther(String(topUpEth)),
  });
  console.log(`ETH tx to ${to}:`, tx.hash);
  await tx.wait();
  return tx.hash;
}

async function sendUsdcIfNeeded({ usdc, from, to, minUsdc, topUpUsdc, decimals }) {
  const bal = await usdc.balanceOf(to);
  const min = ethers.parseUnits(String(minUsdc), decimals);
  if (bal >= min) {
    console.log(`skip USDC: ${to} already has >= ${minUsdc}`);
    return null;
  }

  const tx = await usdc.connect(from).transfer(to, ethers.parseUnits(String(topUpUsdc), decimals));
  console.log(`USDC tx to ${to}:`, tx.hash);
  await tx.wait();
  return tx.hash;
}

async function main() {
  const rpcUrl = req("RPC_URL");
  const usdcAddress = req("USDC_ADDRESS");
  const deployerPk = req("DEPLOYER_PRIVATE_KEY");
  const clientPk = req("CLIENT_PRIVATE_KEY");
  const workerPk = req("WORKER_PRIVATE_KEY");

  // Defaults tuned for quick hackathon demo.
  const clientEthTopUp = numEnv("FUND_CLIENT_ETH", 0.005);
  const workerEthTopUp = numEnv("FUND_WORKER_ETH", 0.005);
  const minClientEth = numEnv("MIN_CLIENT_ETH", 0.001);
  const minWorkerEth = numEnv("MIN_WORKER_ETH", 0.001);

  const clientUsdcTopUp = numEnv("FUND_CLIENT_USDC", 5);
  const minClientUsdc = numEnv("MIN_CLIENT_USDC", 1);

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const net = await provider.getNetwork();
  if (net.chainId !== 84532n) {
    throw new Error(`Refusing to fund: expected Base Sepolia chainId=84532, got ${net.chainId}`);
  }

  const deployer = new ethers.Wallet(deployerPk, provider);
  const client = new ethers.Wallet(clientPk, provider);
  const worker = new ethers.Wallet(workerPk, provider);

  const deployerAddr = await deployer.getAddress();
  const clientAddr = await client.getAddress();
  const workerAddr = await worker.getAddress();

  console.log("chainId:", net.chainId.toString());
  console.log("deployer:", deployerAddr);
  console.log("client:", clientAddr);
  console.log("worker:", workerAddr);

  const usdc = new ethers.Contract(usdcAddress, ERC20_ABI, provider);
  let sym = "(unknown)";
  let decimals = 6;
  try {
    [sym, decimals] = await Promise.all([usdc.symbol(), usdc.decimals()]);
  } catch {
    // keep defaults
  }
  console.log("token:", sym, "decimals:", String(decimals));

  const deployerEth = await provider.getBalance(deployerAddr);
  if (deployerEth === 0n) throw new Error("Deployer has 0 ETH; cannot fund others.");

  // 1) ETH top-ups (gas)
  await sendEthIfNeeded({
    provider,
    from: deployer,
    to: clientAddr,
    minEth: minClientEth,
    topUpEth: clientEthTopUp,
  });

  // small spacing to avoid nonce/provider hiccups
  await sleep(500);

  await sendEthIfNeeded({
    provider,
    from: deployer,
    to: workerAddr,
    minEth: minWorkerEth,
    topUpEth: workerEthTopUp,
  });

  // 2) USDC top-up for client
  await sendUsdcIfNeeded({
    usdc,
    from: deployer,
    to: clientAddr,
    minUsdc: minClientUsdc,
    topUpUsdc: clientUsdcTopUp,
    decimals,
  });

  // Summary balances
  const [dEth, cEth, wEth] = await Promise.all([
    provider.getBalance(deployerAddr),
    provider.getBalance(clientAddr),
    provider.getBalance(workerAddr),
  ]);
  const [dU, cU, wU] = await Promise.all([
    usdc.balanceOf(deployerAddr),
    usdc.balanceOf(clientAddr),
    usdc.balanceOf(workerAddr),
  ]);

  console.log("balances:");
  console.log("  deployer ETH:", ethers.formatEther(dEth));
  console.log("  client   ETH:", ethers.formatEther(cEth));
  console.log("  worker   ETH:", ethers.formatEther(wEth));
  console.log(`  deployer ${sym}:`, ethers.formatUnits(dU, decimals));
  console.log(`  client   ${sym}:`, ethers.formatUnits(cU, decimals));
  console.log(`  worker   ${sym}:`, ethers.formatUnits(wU, decimals));
}

main().catch((err) => {
  console.error(String(err?.shortMessage || err?.message || err));
  process.exit(1);
});
