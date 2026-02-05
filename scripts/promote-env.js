/*
Promote commented example env values into real env values in `.env`.

Why:
Some editors/users keep the real value on a commented "example" line like:
  # RPC_URL=https://...
  RPC_URL=
Dotenv will parse RPC_URL as empty.

This script:
- Reads `.env`
- For each known key, if KEY is empty and a commented example `# KEY=VALUE` exists,
  it copies VALUE into the real KEY line.
- Does NOT print any secrets.
*/

import fs from "node:fs";

const ENV_PATH = ".env";
const KEYS = ["RPC_URL", "DEPLOYER_PRIVATE_KEY", "CLIENT_PRIVATE_KEY", "WORKER_PRIVATE_KEY", "USDC_ADDRESS", "ESCROW_ADDRESS"]; 

const raw = fs.readFileSync(ENV_PATH, "utf8");
const lines = raw.split("\n");

function parseLine(line) {
  const cleaned = line.replace(/\r/g, "");
  const m = cleaned.match(/^([A-Z0-9_]+)=(.*)$/);
  if (!m) return null;
  return { key: m[1], value: m[2] };
}

function findCommentExampleValue(key) {
  // Match lines like: # KEY=VALUE  OR  #KEY=VALUE  OR  #  KEY=VALUE
  const re = new RegExp(`^\\s*#\\s*${key}=(.*)$`);
  for (const line of lines) {
    const cleaned = line.replace(/\r/g, "");
    const m = cleaned.match(re);
    if (m) {
      const v = (m[1] ?? "").trim();
      if (!v) continue;
      // Don't promote obvious placeholders.
      if (v.includes("YOUR_KEY") || v.includes("<YOUR") || v.includes("YOUR_")) continue;
      return v;
    }
  }
  return null;
}

let changed = false;
const out = lines.map((line) => {
  const parsed = parseLine(line);
  if (!parsed) return line;

  if (!KEYS.includes(parsed.key)) return line;

  const current = (parsed.value ?? "").trim();
  if (current) return line; // already set

  const fromComment = findCommentExampleValue(parsed.key);
  if (!fromComment) return line;

  changed = true;
  return `${parsed.key}=${fromComment}`;
});

if (changed) {
  fs.writeFileSync(ENV_PATH, out.join("\n"), "utf8");
}

console.log(changed ? "fixed: promoted commented env values" : "ok: nothing to promote");
