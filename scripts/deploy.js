/*
Déployeur autonome (minimal, sans Hardhat)

But:
- Compiler `contracts/UsdcEscrow.sol` avec solc-js
- Déployer sur Base Sepolia via ethers v6

Ceci n'est pas un "agent" métier; c'est juste l'outil de déploiement.
Une fois le contrat déployé, les agents `client.js` et `worker.js` peuvent tourner sans humain.
*/

import { config as loadEnv } from "dotenv";
loadEnv({ override: true });

import fs from "node:fs";
import path from "node:path";
import solc from "solc";
import { ethers } from "ethers";

function req(name) {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`Missing env var: ${name}`);
  return v;
}

function compileUsdcEscrow() {
  const contractPath = path.resolve("contracts", "UsdcEscrow.sol");
  const source = fs.readFileSync(contractPath, "utf8");

  const input = {
    language: "Solidity",
    sources: {
      "UsdcEscrow.sol": { content: source },
    },
    settings: {
      optimizer: { enabled: true, runs: 200 },
      outputSelection: {
        "*": {
          "*": ["abi", "evm.bytecode.object"],
        },
      },
    },
  };

  const output = JSON.parse(solc.compile(JSON.stringify(input)));

  if (output.errors?.length) {
    const fatal = output.errors.filter((e) => e.severity === "error");
    for (const e of output.errors) console.error(e.formattedMessage);
    if (fatal.length) throw new Error("Solidity compilation failed");
  }

  const c = output.contracts["UsdcEscrow.sol"].UsdcEscrow;
  return {
    abi: c.abi,
    bytecode: "0x" + c.evm.bytecode.object,
  };
}

function upsertEnvVar(filePath, key, value) {
  let text = "";
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch {
    // file may not exist yet
    text = "";
  }

  const lines = text.split(/\r?\n/);
  let found = false;
  const out = lines.map((line) => {
    if (line.startsWith(`${key}=`)) {
      found = true;
      return `${key}=${value}`;
    }
    return line;
  });

  if (!found) {
    if (out.length && out[out.length - 1].trim() !== "") out.push("");
    out.push(`${key}=${value}`);
  }

  fs.writeFileSync(filePath, out.join("\n"), "utf8");
}

async function main() {
  const rpcUrl = req("RPC_URL");
  const deployerPk = req("DEPLOYER_PRIVATE_KEY");
  const usdcAddress = req("USDC_ADDRESS");

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const deployer = new ethers.Wallet(deployerPk, provider);

  const net = await provider.getNetwork();
  console.log("chainId:", net.chainId.toString());
  if (net.chainId !== 84532n) {
    throw new Error(`Refusing to deploy: expected Base Sepolia chainId=84532, got ${net.chainId}`);
  }

  console.log("deployer:", await deployer.getAddress());
  const ethBal = await provider.getBalance(await deployer.getAddress());
  if (ethBal === 0n) {
    throw new Error("Deployer has 0 ETH on Base Sepolia. Fund it with testnet ETH for gas, then retry.");
  }
  console.log("USDC address:", usdcAddress);

  const { abi, bytecode } = compileUsdcEscrow();
  const factory = new ethers.ContractFactory(abi, bytecode, deployer);

  const contract = await factory.deploy(usdcAddress);
  console.log("deploy tx hash:", contract.deploymentTransaction().hash);

  await contract.waitForDeployment();
  const addr = await contract.getAddress();

  console.log("escrow contract address:", addr);

  const writeEnv =
    process.argv.includes("--write-env") ||
    process.argv.includes("write-env") ||
    (process.env.WRITE_ENV ?? "").trim() === "true";
  if (writeEnv) {
    upsertEnvVar(path.resolve(".env"), "ESCROW_ADDRESS", addr);
    console.log("wrote ESCROW_ADDRESS to .env");
  } else {
    console.log("next: set ESCROW_ADDRESS in your .env to this address");
    console.log("tip (Windows/PowerShell): `$env:WRITE_ENV='true'; npm run deploy; Remove-Item Env:WRITE_ENV` to auto-write it");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
