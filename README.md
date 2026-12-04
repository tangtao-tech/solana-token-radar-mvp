# Solana Token Radar — CoinGecko FDV & Long-Tail Pool Pulse

> **Data by Coingecko API**

An open-source, zero-dependency Solana Token Launch Valuation & Long-Tail Pool Analytics terminal built for the **CoinGecko × Superteam "Long Tail: Analytics, Data & Media with Coingecko Data"** track.

- **Live Demo (GitHub Pages):** https://tangtao-tech.github.io/solana-token-radar-mvp/
- **Repository (MIT):** https://github.com/tangtao-tech/solana-token-radar-mvp

## Screenshots

**1. Pre-Token Launch Radar** — live CoinGecko market bar (SOL price, median FDV/TVL, Mcap/FDV float), `Data by Coingecko API` attribution, 5-fold CV FDV model fit, and 44 ranked pre-token Solana protocols with 90% CI and Net EV.

![Pre-Token Launch Radar](docs/screenshots/1-radar-board.png)

**2. Protocol Detail Drawer** — FDV valuation breakdown (Model A vs B, 90% prediction interval), Solana-native Net EV economics, the 5-step farm plan, and Top-3 nearest Solana comparables enriched with CoinGecko FDV, 24h volume, FDV/TVL and 7d price change.

![Protocol Detail Drawer](docs/screenshots/2-protocol-detail.png)

**3. Solana Long-Tail Pool Pulse** — 20 live trending Solana pools from GeckoTerminal (CoinGecko onchain API): DEX, 24h volume, liquidity, 24h price change, 24h transactions, with CSV/JSON export.

![Solana Long-Tail Pool Pulse](docs/screenshots/3-longtail-pool-pulse.png)

## How Coingecko API is used

All market pricing, FDV calibration and long-tail pool analytics come from CoinGecko. Every view that shows this data carries the visible **Data by Coingecko API** attribution (header, market bar, detail drawer, calibration drawer, Pool Pulse tab, footer).

| Endpoint | What we use it for |
| :--- | :--- |
| `GET https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=100&price_change_percentage=7d` | Market cap, FDV, 24h volume, 7d price change, ATH drawdown and Mcap/FDV float ratio for Solana-ecosystem tokens. These are the **targets** the 5-fold cross-validated `log10(FDV)` models are fitted on, and they enrich each protocol's Top-3 comparables. |
| `GET https://api.coingecko.com/api/v3/simple/price?ids=solana,usd-coin&vs_currencies=usd&include_24hr_change=true` | Live SOL and USDC prices: converts connected-wallet SOL balances to USD, prices Solana gas (~0.0001 SOL/tx) in every farm plan, and powers the market bar. |
| `GET https://api.geckoterminal.com/api/v2/networks/solana/trending_pools` | GeckoTerminal (CoinGecko's onchain DEX API): live trending long-tail Solana pools for the **Solana Long-Tail Pool Pulse** tab. |

Pipeline: `scripts/fetch-solana-snapshot.mjs` calls the endpoints above (with retry/backoff on HTTP 429), joins CoinGecko tokens to DefiLlama Solana protocols by `gecko_id` / symbol, fits the valuation ensemble, and writes a timestamped snapshot to `public/data/solana-radar.json`, so the page renders instantly and still works under rate limits.

**API keys:** none are required or committed. Optionally copy `.env.example` to `.env` (gitignored) and set `COINGECKO_API_KEY`; the script then sends it as the `x-cg-demo-api-key` header.

## How Solana is used

- **Solana ecosystem scope:** only protocols deployed on Solana are ranked (Solana TVL from DefiLlama `chainTvls.Solana`), with Solana-native protocols tagged and filterable; comparables are tokened Solana peers.
- **Read-only wallet connection:** `public/solana-wallet.js` connects Phantom / Solflare through the injected `window.solana` provider, or accepts any base58 Solana public key. It never requests a signature or transaction.
- **Solana Mainnet RPC:** JSON-RPC `getBalance` (SOL) and `getTokenAccountsByOwner` with the SPL Token program (`TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`) to read the USDC balance (mint `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`) and count active SPL token accounts. It uses PublicNode first and falls back to `api.mainnet-beta.solana.com`.
- **Capital-tier matching:** deployable USD = USDC + (SOL − 0.05 reserve) × live CoinGecko SOL price × 0.8. Protocols whose plan fits that amount are tagged `FITS WALLET` and can be filtered with **Fits My Wallet**; a personal watchlist is saved in `localStorage`.
- **Solana-native economics:** every farm plan prices Solana priority-fee gas and uses Solana wallets (Phantom/Solflare), SPL USDC and SOL rent reserves.

## Architecture

```text
CoinGecko /coins/markets ─┐
CoinGecko /simple/price  ─┼─► scripts/fetch-solana-snapshot.mjs ─► public/data/solana-radar.json ─► static UI (public/ → dist/ + docs/)
GeckoTerminal trending   ─┤        (5-fold CV log-linear FDV ensemble, 90% CI, Net EV)                    │
DefiLlama /protocols     ─┘                                                                              └─► Solana Mainnet RPC (read-only wallet)
```

- **Valuation:** Model A `log10(FDV) ~ log10(TVL)`; Model B adds 7d TVL growth, `log10(age + 1)` and ridge-regularized category effects. The two are blended with out-of-sample weights, and 90% intervals come from out-of-sample residual quantiles.
- **Frontend:** plain ES modules, no framework and no build-time dependencies.

## Run locally

```bash
cp .env.example .env    # optional: add COINGECKO_API_KEY (works without it)
npm run fetch           # refresh CoinGecko + GeckoTerminal + DefiLlama snapshot
npm run build           # build static bundle to dist/ and docs/
npm run preview         # http://127.0.0.1:4173
```

Requires Node.js 22+. There is nothing to install.

## License

MIT
