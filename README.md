# Solana Token Radar MVP

A live, zero-dependency Solana Token Launch & Airdrop Radar built for the **Superteam Agentic Engineering Grants**. It pulls real Solana-ecosystem protocols from DefiLlama, calibrates a 5-fold cross-validated log-linear valuation ensemble on already-tokened Solana peers, computes 90% prediction intervals and Solana-native Net EV farming plans, and integrates read-only Solana wallet inspection (Phantom / Solflare / public key) to auto-match protocols to your available capital tier.

## Features

- **Live Solana Data Pipeline (`scripts/fetch-solana-snapshot.mjs`)**: Pulls live protocol TVL, 7-day growth, launch age, and market cap directly from `https://api.llama.fi/protocols` (no API key required) and ships with a fresh pre-built snapshot in `public/data/solana-radar.json`.
- **Out-of-Sample Valuation Engine**:
  - **Model A (Scale)**: `log10(mcap) ~ β0 + β1 * log10(tvl)`
  - **Model B (Multi-Factor + Ridge Category FE)**: `log10(mcap) ~ β0 + β1 * log10(tvl) + β2 * growth_7d + β3 * log10(age + 1) + category_FE`
  - **Ensemble & 90% Prediction Interval**: 5-fold cross-validation weights + empirical out-of-sample residual quantiles, plus top-3 nearest tokened Solana comparables per protocol.
- **Solana-Native Costed Farm Plans & Net EV**: Models realistic Solana priority-fee gas (`~$0.015/tx`), capital tiers (`$100`–`$2,500`), hold duration (`30–60d`), and `4.5% APR` opportunity cost.
- **Real Solana Wallet Integration (Read-Only)**:
  - Connects to **Phantom** or **Solflare** (`window.solana`) or accepts any base58 Solana public key (zero transaction signing).
  - Queries live SOL balance and SPL token accounts (`USDC` + active token count) via Solana Mainnet RPC (`https://api.mainnet-beta.solana.com`) with graceful fallback if rate-limited.
  - Auto-highlights protocols matching the wallet's deployable capital tier and persists a personal **Farming Watchlist** in `localStorage`.

## Quick Start

```bash
# 1. Refresh live Solana data from DefiLlama (optional; snapshot is pre-bundled)
npm run fetch

# 2. Build static bundle to dist/
npm run build

# 3. Preview locally at http://127.0.0.1:4173
npm run preview
```

## 1-Click Deployment

- **GitHub Pages**: Push to `main` and enable **Settings → Pages → Source: GitHub Actions** (workflow included in `.github/workflows/deploy.yml`).
- **Vercel**: Import `tangtao-tech/solana-token-radar-mvp` in Vercel (`vercel.json` is pre-configured with `npm run build` and `dist`).

## License

MIT
