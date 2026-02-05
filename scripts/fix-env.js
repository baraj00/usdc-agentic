/*
Fix `.env` formatting issues that break dotenv parsing.

Problem observed on Windows editors:
- Lines like `RPC_URL=` end with a carriage return and the actual value is on the next line.
  Example (conceptually):
    RPC_URL=\r\n https://...
  dotenv reads this as an empty value.

This script merges the next line back onto the key for specific keys we care about.
It does NOT print any secrets.
*/

import fs from "node:fs";

const ENV_PATH = ".env";
const KEYS_TO_FIX = new Set(["RPC_URL", "DEPLOYER_PRIVATE_KEY"]);

function isBareKeyLine(line, key) {
  // Matches: KEY=, KEY=\r, KEY=   , KEY=\r   etc.
  if (!line.startsWith(key + "=")) return false;
  const after = line.slice((key + "=").length);
  return after.replace(/\r/g, "").trim() === "";
}

function looksLikeContinuation(line) {
  const trimmed = line.replace(/\r/g, "").trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("#")) return false;
  // If it contains '=' it's probably a normal KEY=VALUE line.
  if (trimmed.includes("=")) return false;
  return true;
}

const raw = fs.readFileSync(ENV_PATH, "utf8");
const lines = raw.split("\n");

let changed = false;
const out = [];

for (let i = 0; i < lines.length; i++) {
  const line = lines[i];
  const key = [...KEYS_TO_FIX].find((k) => line.startsWith(k + "="));

  if (key && isBareKeyLine(line, key)) {
    const next = lines[i + 1] ?? "";
    if (looksLikeContinuation(next)) {
      const mergedValue = next.replace(/\r/g, "").trim();
      out.push(`${key}=${mergedValue}`);
      i++; // skip next
      changed = true;
      continue;
    }
  }

  out.push(line);
}

if (changed) {
  fs.writeFileSync(ENV_PATH, out.join("\n"), "utf8");
}

console.log(changed ? "fixed: .env normalized" : "ok: no .env formatting issues detected");
