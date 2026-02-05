/*
Send USDC between demo wallets (Base Sepolia).

Defaults:
- from: WORKER_PRIVATE_KEY
- to: derived from DEPLOYER_PRIVATE_KEY
- amount: all available USDC

You can override with:
- --amount <number>   (human USDC units, e.g. 1.5)
- --all               (send full balance; default)
- --to <address>      (explicit destination address)

Env required:
- RPC_URL
- USDC_ADDRESS
- WORKER_PRIVATE_KEY (or FROM_PRIVATE_KEY)
- DEPLOYER_PRIVATE_KEY (unless --to provided)

Optional env:
- FROM_PRIVATE_KEY (if you want to send from a different wallet)
*/

import { config as loadEnv } from "dotenv";
// Let shell env override .env (PowerShell-friendly)
loadEnv({ override: false });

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

function opt(name) {
  const v = (process.env[name] ?? "").trim();
  return v || null;
}

function parseArgs(argv) {
  const args = { amount: null, all: true, to: null, from: null };
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("-")) {
      positionals.push(a);
      continue;
    }
    if (a === "--from" || a === "--src" || a === "--sender") {
      const v = argv[i + 1];
      if (!v) throw new Error("--from/--src requires a value (deployer|worker|client)");
      args.from = v;
      i++;
      continue;
    }
    if (a === "--amount") {
      const v = argv[i + 1];
      if (!v) throw new Error("--amount requires a value");
      args.amount = v;
      args.all = false;
      i++;
      continue;
    }
    if (a === "--all") {
      args.all = true;
      args.amount = null;
      continue;
    }
    if (a === "--to" || a === "--dst" || a === "--recipient") {
      const v = argv[i + 1];
      if (!v) throw new Error("--to/--dst requires a destination");
      args.to = v;
      i++;
      continue;
    }
    if (a === "-h" || a === "--help") {
      args.help = true;
      continue;
    }
    throw new Error(`Unknown arg: ${a}`);
  }

  // Positional fallback: <from> <to> <amount>
  // Useful when running through `npm run`, which may strip unknown flags.
  if (!args.from && positionals[0]) args.from = positionals[0];
  if (!args.to && positionals[1]) args.to = positionals[1];
  if (args.amount === null && positionals[2]) {
    args.amount = positionals[2];
    args.all = false;
  }

  return args;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "Usage: npm run send:usdc -- [--src deployer|worker|client] [--amount 1.0 | --all] [--dst deployer|worker|client|0x...]"
    );
    console.log("Notes:");
    console.log("- Use --src/--dst (recommended) to avoid npm flag collisions on Windows.");
    process.exit(0);
  }

  const rpcUrl = req("RPC_URL");
  const usdcAddress = req("USDC_ADDRESS");

  const deployerPk = opt("DEPLOYER_PRIVATE_KEY");
  const clientPk = opt("CLIENT_PRIVATE_KEY");
  const workerPk = opt("WORKER_PRIVATE_KEY");

  let fromPk = opt("FROM_PRIVATE_KEY") || workerPk;
  if (args.from) {
    const choice = String(args.from).trim().toLowerCase();
    if (choice === "deployer") fromPk = deployerPk;
    else if (choice === "client") fromPk = clientPk;
    else if (choice === "worker") fromPk = workerPk;
    else throw new Error(`Unknown --from value: ${args.from}`);
  }
  if (!fromPk) {
    throw new Error(
      "Missing sender key: set FROM_PRIVATE_KEY or provide WORKER_PRIVATE_KEY/DEPLOYER_PRIVATE_KEY/CLIENT_PRIVATE_KEY with --from"
    );
  }

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const net = await provider.getNetwork();
  if (net.chainId !== 84532n) {
    throw new Error(`Refusing to send: expected Base Sepolia chainId=84532, got ${net.chainId}`);
  }

  const from = new ethers.Wallet(fromPk, provider);
  const fromAddr = await from.getAddress();

  async function resolveNamedAddress(name) {
    const choice = String(name).trim().toLowerCase();
    if (choice === "deployer") {
      if (!deployerPk) throw new Error("DEPLOYER_PRIVATE_KEY missing (needed for --to deployer)");
      return await new ethers.Wallet(deployerPk, provider).getAddress();
    }
    if (choice === "client") {
      if (!clientPk) throw new Error("CLIENT_PRIVATE_KEY missing (needed for --to client)");
      return await new ethers.Wallet(clientPk, provider).getAddress();
    }
    if (choice === "worker") {
      if (!workerPk) throw new Error("WORKER_PRIVATE_KEY missing (needed for --to worker)");
      return await new ethers.Wallet(workerPk, provider).getAddress();
    }
    if (ethers.isAddress(name)) return name;
    throw new Error(`Invalid destination (use deployer|client|worker|0x...): ${name}`);
  }

  const toAddress = await resolveNamedAddress(args.to || "deployer");

  const usdc = new ethers.Contract(usdcAddress, ERC20_ABI, provider);
  let symbol = "USDC";
  let decimals = 6;
  try {
    [symbol, decimals] = await Promise.all([usdc.symbol(), usdc.decimals()]);
  } catch {
    // keep defaults
  }

  const [fromBalRaw, ethBal] = await Promise.all([
    usdc.balanceOf(fromAddr),
    provider.getBalance(fromAddr),
  ]);

  console.log("chainId:", net.chainId.toString());
  console.log("token:", symbol, "decimals:", String(decimals));
  console.log("from:", fromAddr);
  console.log("to:", toAddress);
  console.log("from ETH:", ethers.formatEther(ethBal));
  console.log(`from ${symbol}:`, ethers.formatUnits(fromBalRaw, decimals));

  if (ethBal === 0n) {
    throw new Error("Sender has 0 ETH for gas; cannot send ERC20.");
  }
  if (fromBalRaw === 0n) {
    console.log("Nothing to send (0 token balance).");
    return;
  }

  const amountRaw = args.all
    ? fromBalRaw
    : ethers.parseUnits(String(args.amount), decimals);

  if (amountRaw <= 0n) throw new Error("Amount must be > 0");
  if (amountRaw > fromBalRaw) {
    throw new Error(
      `Insufficient ${symbol}. Have ${ethers.formatUnits(fromBalRaw, decimals)}, need ${ethers.formatUnits(
        amountRaw,
        decimals
      )}.`
    );
  }

  console.log(`sending ${ethers.formatUnits(amountRaw, decimals)} ${symbol}...`);
  const tx = await usdc.connect(from).transfer(toAddress, amountRaw);
  console.log("tx hash:", tx.hash);
  await tx.wait();

  // Some RPC providers can be slightly behind even after a tx is mined.
  let fromAfter = null;
  let toAfter = null;
  for (let i = 0; i < 8; i++) {
    [fromAfter, toAfter] = await Promise.all([
      usdc.balanceOf(fromAddr),
      usdc.balanceOf(toAddress),
    ]);
    if (fromAfter === fromBalRaw - amountRaw) break;
    await sleep(750);
  }
  console.log("done.");
  console.log(`from ${symbol} after:`, ethers.formatUnits(fromAfter, decimals));
  console.log(`to   ${symbol} after:`, ethers.formatUnits(toAfter, decimals));
}

main().catch((err) => {
  console.error(String(err?.shortMessage || err?.message || err));
  process.exit(1);
});
