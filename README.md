# Solana Token Radar — CoinGecko FDV & Long-Tail Pool Pulse

> **Data by Coingecko API**

An open-source, zero-dependency Solana Token Launch Valuation & Long-Tail Pool Analytics terminal built for the **CoinGecko × Superteam "Long Tail: Analytics, Data & Media with Coingecko Data"** track and **Superteam Agentic Engineering Grants**.

- **Live Demo (GitHub Pages):** https://tangtao-tech.github.io/solana-token-radar-mvp/
- **Repository (MIT):** https://github.com/tangtao-tech/solana-token-radar-mvp

## CoinGecko API Integration

All market pricing, FDV calibration, and long-tail Solana pool analytics are powered by CoinGecko's public APIs (with optional local `COINGECKO_API_KEY` support via `.env`, strictly gitignored — zero hardcoded keys):

1. **Solana Ecosystem Markets (`GET /api/v3/coins/markets?vs_currency=usd&category=solana-ecosystem`)**: Pulls live CoinGecko Market Cap, FDV, 24h Volume, 7d Price Change, and Circulating/FDV Float Ratio to calibrate our 5-fold cross-validated log-linear FDV valuation models and enrich every protocol's Top-3 nearest Solana comparables.
2. **Live SOL & USDC Spot Prices (`GET /api/v3/simple/price?ids=solana,usd-coin`)**: Powers real-time USD conversion of connected Phantom/Solflare SOL balances and Solana priority-fee gas estimates (`~0.0001 SOL/tx`).
3. **GeckoTerminal Onchain Solana Trending Pools (`GET https://api.geckoterminal.com/api/v2/networks/solana/trending_pools`)**: Powers the dedicated **Solana Long-Tail Pool Pulse** tab with 24h volume, liquidity reserves, 24h price change, transaction counts, and 1-click CSV/JSON export.

## Core Capabilities

- **5-Fold Cross-Validated FDV Ensemble**: Fits Model A (`log10(FDV) ~ log10(TVL)`) and Model B (TVL + 7d growth + protocol age + Ridge category fixed effects) on live CoinGecko-matched Solana peers, producing 90% prediction intervals and empirical 1-year launch odds.
- **Solana-Native Net EV Farming Plans**: Generates 5 concrete steps per pre-token Solana protocol with live SOL gas fees, capital tiers (`$100`–`$2,500`), hold duration, and `4.5% APR` opportunity cost.
- **Read-Only Solana Wallet Matcher**: Connects Phantom/Solflare (`window.solana`) or inspects any base58 Solana public key via Mainnet RPC (`getBalance` + `getTokenAccountsByOwner` for SPL USDC & active tokens) to auto-match protocols to deployable capital and save a local Farming Watchlist.

## Quick Start

```bash
# 1. Refresh live CoinGecko + GeckoTerminal + DefiLlama snapshot (optional COINGECKO_API_KEY env var)
npm run fetch

# 2. Build static bundle to dist/ and docs/
npm run build

# 3. Preview locally at http://127.0.0.1:4173
npm run preview
```

## License

MIT
