/*
Outil de vérification (sans envoyer de transactions)

- Liste les variables manquantes
- Vérifie que RPC_URL répond en JSON-RPC
- Vérifie que tu es sur Base Sepolia (chainId 84532)
- Optionnel: vérifie que le token USDC a bien 6 décimales
*/

import { config as loadEnv } from "dotenv";
loadEnv({ override: true });

import { ethers } from "ethers";

const ERC20_META_ABI = [
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
];

function missingVars(names) {
  return names.filter((n) => !process.env[n] || String(process.env[n]).trim() === "");
}

async function main() {
  const required = ["RPC_URL", "USDC_ADDRESS", "DEPLOYER_PRIVATE_KEY", "CLIENT_PRIVATE_KEY", "WORKER_PRIVATE_KEY"]; // ESCROW_ADDRESS comes after deploy
  const missing = missingVars(required);

  if (missing.length) {
    console.log("missing env vars:", missing.join(", "));
    console.log("tip: create .env from .env.example and fill values");
  } else {
    console.log("env vars: OK (required present)");
  }

  if (!process.env.RPC_URL) return;

  const provider = new ethers.JsonRpcProvider(process.env.RPC_URL.trim());
  let net;
  try {
    net = await provider.getNetwork();
  } catch (e) {
    console.log("rpc error: RPC_URL is not usable (check API key / network / URL)");
    console.log(String(e?.shortMessage || e?.message || e).slice(0, 200));
    process.exitCode = 1;
    return;
  }

  console.log("chainId:", net.chainId.toString());
  if (net.chainId !== 84532n) {
    console.log("warning: expected Base Sepolia chainId=84532");
  }

  if (process.env.USDC_ADDRESS) {
    const usdc = new ethers.Contract(process.env.USDC_ADDRESS, ERC20_META_ABI, provider);
    try {
      const [decimals, symbol] = await Promise.all([usdc.decimals(), usdc.symbol()]);
      console.log("token:", symbol, "decimals:", decimals.toString());
      if (Number(decimals) !== 6) {
        console.log("warning: expected USDC decimals=6");
      }
    } catch (e) {
      console.log("note: cannot read token metadata (decimals/symbol) from USDC_ADDRESS");
      console.log(String(e).slice(0, 200));
    }
  }

  console.log("If deploy not done yet: run `npm run deploy` next.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
