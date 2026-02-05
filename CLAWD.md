# Clawd integration (optional)

If the hackathon expects a `clawd`-compatible repo, this project includes a ready plan file:
- `PROJECT_PLAN.md` (Clawd plan format)
- `.clawd/prompts/plan-init.md` (prompt template override)

## Use
1) Install clawd globally (optional)

```bash
npm install -g clawd
```

2) From the repo root, run:

```bash
clawd --non-interactive "Run the PROJECT_PLAN.md steps to produce an end-to-end Base Sepolia proof run."
```

Notes:
- This is a runner/orchestrator and is NOT required for the on-chain demo itself.
- The actual proof is produced by the repo scripts: `npm run deploy`, `npm run worker`, `npm run client`, `npm run proof`.
