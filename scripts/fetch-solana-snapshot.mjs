// Live Solana Token Launch & Long-Tail Radar pipeline (Node 22, zero dependencies).
// Combines CoinGecko Public API (Solana ecosystem markets + live SOL/USDC price),
// GeckoTerminal Solana Trending Pools (operated by CoinGecko), and DefiLlama Solana TVL.
// Optional local COINGECKO_API_KEY env var is supported without ever committing secrets.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_FILE = resolve(HERE, '../public/data/solana-radar.json');

const LLAMA_URL = 'https://api.llama.fi/protocols';
const CG_MARKETS_URL =
  'https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=100&page=1&sparkline=false&price_change_percentage=7d';
const CG_PRICE_URL =
  'https://api.coingecko.com/api/v3/simple/price?ids=solana,usd-coin&vs_currencies=usd&include_24hr_change=true';
const GT_TRENDING_URL = 'https://api.geckoterminal.com/api/v2/networks/solana/trending_pools';

const MIN_TVL_USD = 250_000;
const DAY_MS = 86_400_000;

const EXCLUDED_CATEGORIES = new Set([
  'CEX',
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
]);
const DOUBLE_COUNT_CATEGORIES = new Set([
  'Risk Curators',
  'Onchain Capital Allocator',
  'Yield Aggregator',
  'Basis Trading',
]);
const VERSIONED_RE = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_RE = /\b(wrapped|staked|staking)\b/i;

const roundN = (n, d = 4) => Math.round(n * 10 ** d) / 10 ** d;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function quantile(sorted, q) {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] * (hi - pos) + sorted[hi] * (pos - lo);
}

function median(vals) {
  if (vals.length === 0) return 0;
  return quantile([...vals].sort((a, b) => a - b), 0.5);
}

async function fetchJsonWithRetry(url, headers = {}, retries = 3) {
  let lastErr = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'user-agent': 'solana-token-radar-mvp/2.0', accept: 'application/json', ...headers },
      });
      if (res.status === 429 && attempt < retries) {
        const waitMs = 1500 * attempt;
        console.warn(`Rate limited on ${url} (HTTP 429), retrying in ${waitMs}ms...`);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
  throw lastErr;
}

function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxAbs) { maxAbs = v; pivot = r; }
    }
    if (pivot !== col) [M[col], M[pivot]] = [M[pivot], M[col]];
    const diag = M[col][col];
    if (Math.abs(diag) < 1e-12) continue;
    for (let j = col; j <= n; j++) M[col][j] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (factor === 0) continue;
      for (let j = col; j <= n; j++) M[r][j] -= factor * M[col][j];
    }
  }
  return M.map((row) => row[n]);
}

function fitRidge(X, y, penalties) {
  const p = penalties.length;
  const XtX = Array.from({ length: p }, () => new Array(p).fill(0));
  const Xty = new Array(p).fill(0);
  for (let i = 0; i < X.length; i++) {
    const xi = X[i];
    const yi = y[i];
    for (let j = 0; j < p; j++) {
      const xij = xi[j];
      if (xij === 0) continue;
      Xty[j] += xij * yi;
      for (let k = j; k < p; k++) XtX[j][k] += xij * xi[k];
    }
  }
  for (let j = 0; j < p; j++) {
    for (let k = 0; k < j; k++) XtX[j][k] = XtX[k][j];
    XtX[j][j] += penalties[j];
  }
  return solveLinearSystem(XtX, Xty);
}

const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);

function evalMetrics(yTrue, yPred) {
  const n = yTrue.length;
  const meanY = yTrue.reduce((a, b) => a + b, 0) / n;
  let ssRes = 0;
  let ssTot = 0;
  const apes = [];
  for (let i = 0; i < n; i++) {
    const err = yTrue[i] - yPred[i];
    ssRes += err * err;
    const dy = yTrue[i] - meanY;
    ssTot += dy * dy;
    const actualUsd = 10 ** yTrue[i];
    const predUsd = 10 ** yPred[i];
    apes.push((Math.abs(predUsd - actualUsd) / actualUsd) * 100);
  }
  return {
    r2: roundN(1 - ssRes / Math.max(ssTot, 1e-12), 4),
    rmse: roundN(Math.sqrt(ssRes / n), 4),
    medape_pct: roundN(median(apes), 2),
  };
}

function buildSolanaFarmPlan(p, ageDays, impliedUsd, odds1y, solPriceUsd) {
  const gasTx = roundN(0.0001 * solPriceUsd, 4); // ~0.0001 SOL priority + base fee
  const solTvl = p.solana_tvl_usd > 0 ? p.solana_tvl_usd : p.tvl_usd;
  const capital = solTvl >= 500_000_000 ? 2500 : solTvl >= 100_000_000 ? 1000 : solTvl >= 15_000_000 ? 300 : 100;
  const holdDays = ageDays === null ? 45 : ageDays < 180 ? 60 : ageDays < 365 ? 45 : 30;
  const weeks = Math.max(4, Math.round(holdDays / 7));
  const totalTx = 4 + weeks;
  const gasTotal = roundN(gasTx * totalTx, 3);
  const activeMins = 20 + weeks * 2;
  const oppCost = roundN(capital * 0.045 * (holdDays / 365), 2);
  const totalCost = roundN(gasTotal + oppCost, 2);

  const poolAllocPct = 8.0;
  const effectiveTvl = Math.max(solTvl, 5_000_000);
  const userShare = clamp((capital * 1.5) / effectiveTvl, 3e-7, 0.0012);
  const grossEv = roundN(impliedUsd * (poolAllocPct / 100) * userShare * odds1y, 2);
  const netEv = roundN(grossEv - totalCost, 2);

  const cat = (p.category ?? '').toLowerCase();
  let coreAction = `Deposit $${capital} USDC or SOL into ${p.name}'s core Solana vault using Phantom or Solflare.`;
  let weeklyAction = `Execute one weekly rebalance, swap, or claim transaction on ${p.name} to maintain epoch streaks.`;
  if (cat.includes('dex')) {
    coreAction = `Provide $${capital} concentrated liquidity in ${p.name}'s top SOL/USDC or stable pool on Solana.`;
    weeklyAction = `Adjust LP range or harvest fees once weekly on ${p.name} (~$${gasTx.toFixed(3)} Solana gas) to qualify for volume points.`;
  } else if (cat.includes('lend') || cat.includes('cdp')) {
    coreAction = `Supply $${capital} USDC or JitoSOL to ${p.name} on Solana and borrow 20-25% conservatively for dual-sided points.`;
    weeklyAction = `Review LTV health factor weekly and compound borrow/supply rewards on ${p.name} (~$${gasTx.toFixed(3)} gas).`;
  } else if (cat.includes('derivative') || cat.includes('perp') || cat.includes('basis')) {
    coreAction = `Deposit $${capital} USDC margin into ${p.name} on Solana and run a delta-neutral hedged perp position.`;
    weeklyAction = `Roll or rebalance your hedged margin position weekly on ${p.name} to accumulate consistent taker/maker volume.`;
  } else if (cat.includes('yield') || cat.includes('curator') || cat.includes('allocator')) {
    coreAction = `Allocate $${capital} USDC into ${p.name}'s highest-liquidity Solana strategy vault.`;
    weeklyAction = `Verify underlying vault APY and rotate across top ${p.name} Solana vaults bi-weekly (~$${gasTx.toFixed(3)} gas).`;
  }

  const steps = [
    `Fund a dedicated Solana wallet (Phantom/Solflare) with $${capital} USDC + 0.05 SOL (~$${roundN(0.05 * solPriceUsd, 2)} at live CoinGecko SOL price). Gas: ~$${roundN(gasTx * 2, 3)}, Time: 5 min.`,
    `${coreAction} Gas: ~$${gasTx.toFixed(3)}, Capital: $${capital}, Time: 8 min.`,
    `${weeklyAction} Total weekly gas (${weeks} tx): ~$${roundN(gasTx * weeks, 3)}, Time: ${weeks * 2} min.`,
    `Hold active Solana position for ${holdDays} days across multiple snapshots. Opp. cost (4.5% APR): $${oppCost.toFixed(2)}.`,
    `Track official ${p.name} points/eligibility dashboard before unwinding to SPL USDC. Exit gas: ~$${gasTx.toFixed(3)}, Total gas: $${gasTotal.toFixed(3)}.`,
  ];

  return {
    ev: {
      capital_usd: capital,
      hold_days: holdDays,
      active_mins: activeMins,
      gas_tx_usd: gasTx,
      gas_total_usd: gasTotal,
      opp_cost_usd: oppCost,
      total_cost_usd: totalCost,
      gross_ev_usd: grossEv,
      net_ev_usd: netEv,
      pool_alloc_pct: poolAllocPct,
      user_tvl_share_pct: roundN(userShare * 100, 5),
    },
    steps,
  };
}

async function main() {
  const cgHeaders = process.env.COINGECKO_API_KEY
    ? { 'x-cg-demo-api-key': process.env.COINGECKO_API_KEY }
    : {};

  console.log('1/4 Fetching CoinGecko live SOL & USDC prices...');
  let solPriceUsd = 180;
  let solChange24h = 0;
  let usdcPriceUsd = 1.0;
  try {
    const prices = await fetchJsonWithRetry(CG_PRICE_URL, cgHeaders);
    if (typeof prices?.solana?.usd === 'number') solPriceUsd = roundN(prices.solana.usd, 2);
    if (typeof prices?.solana?.usd_24h_change === 'number') solChange24h = roundN(prices.solana.usd_24h_change, 2);
    if (typeof prices?.['usd-coin']?.usd === 'number') usdcPriceUsd = roundN(prices['usd-coin'].usd, 4);
  } catch (err) {
    console.warn(`CoinGecko simple/price fallback used: ${err.message}`);
  }

  console.log('2/4 Fetching CoinGecko Solana-ecosystem markets (FDV, Mcap, Volume, 7d Δ)...');
  let cgMarkets = [];
  try {
    const rawCg = await fetchJsonWithRetry(CG_MARKETS_URL, cgHeaders);
    if (Array.isArray(rawCg)) cgMarkets = rawCg;
  } catch (err) {
    console.warn(`CoinGecko coins/markets fallback: ${err.message}`);
  }

  const cgById = new Map();
  const cgBySymbol = new Map();
  for (const c of cgMarkets) {
    if (c?.id) cgById.set(String(c.id).toLowerCase(), c);
    if (c?.symbol) {
      const sym = String(c.symbol).toLowerCase();
      if (!cgBySymbol.has(sym)) cgBySymbol.set(sym, c);
    }
  }

  console.log('3/4 Fetching GeckoTerminal Solana Long-Tail Trending Pools (CoinGecko Onchain API)...');
  let trendingPools = [];
  try {
    const gt = await fetchJsonWithRetry(GT_TRENDING_URL);
    const items = Array.isArray(gt?.data) ? gt.data : [];
    trendingPools = items.slice(0, 20).map((item, idx) => {
      const a = item.attributes || {};
      const dexId = item.relationships?.dex?.data?.id || 'solana-dex';
      return {
        rank: idx + 1,
        id: item.id || `pool-${idx}`,
        name: a.name || 'Solana Pool',
        address: a.address || '',
        dex: dexId,
        base_price_usd: a.base_token_price_usd ? Number(a.base_token_price_usd) : null,
        reserve_usd: a.reserve_in_usd ? Math.round(Number(a.reserve_in_usd)) : 0,
        volume_24h_usd: a.volume_usd?.h24 ? Math.round(Number(a.volume_usd.h24)) : 0,
        price_change_24h_pct: a.price_change_percentage?.h24 != null ? roundN(Number(a.price_change_percentage.h24), 2) : null,
        tx_24h: (a.transactions?.h24?.buys ?? 0) + (a.transactions?.h24?.sells ?? 0),
        pool_created_at: a.pool_created_at ? String(a.pool_created_at).slice(0, 10) : null,
      };
    });
  } catch (err) {
    console.warn(`GeckoTerminal trending_pools fallback: ${err.message}`);
  }

  console.log('4/4 Fetching DefiLlama Solana protocols & merging with CoinGecko FDV/Mcap...');
  const rawLlama = await fetchJsonWithRetry(LLAMA_URL);
  const nowMs = Date.now();
  const asOf = new Date(nowMs).toISOString().slice(0, 10);

  const solanaAll = [];
  let cgMatchedCount = 0;

  for (const item of rawLlama) {
    const chains = Array.isArray(item.chains) ? item.chains : [];
    const chainTvls = item.chainTvls && typeof item.chainTvls === 'object' ? item.chainTvls : {};
    const hasSolana = chains.includes('Solana') || typeof chainTvls.Solana === 'number';
    if (!hasSolana) continue;
    const tvl = typeof item.tvl === 'number' && Number.isFinite(item.tvl) ? Math.floor(item.tvl) : 0;
    const solTvl = typeof chainTvls.Solana === 'number' && Number.isFinite(chainTvls.Solana) ? Math.floor(chainTvls.Solana) : 0;
    if (Math.max(tvl, solTvl) < MIN_TVL_USD) continue;

    const sym = typeof item.symbol === 'string' && item.symbol.trim() !== '' && item.symbol.trim() !== '-' ? item.symbol.trim() : null;
    const gecko = typeof item.gecko_id === 'string' && item.gecko_id.trim() !== '' ? item.gecko_id.trim() : null;
    const cg = (gecko && cgById.get(gecko.toLowerCase())) || (sym && cgBySymbol.get(sym.toLowerCase())) || null;
    if (cg) cgMatchedCount += 1;

    const llamaMcap = typeof item.mcap === 'number' && Number.isFinite(item.mcap) && item.mcap > 0 ? Math.floor(item.mcap) : null;
    const cgMcap = typeof cg?.market_cap === 'number' && cg.market_cap > 0 ? Math.floor(cg.market_cap) : null;
    const cgFdv = typeof cg?.fully_diluted_valuation === 'number' && cg.fully_diluted_valuation > 0 ? Math.floor(cg.fully_diluted_valuation) : null;
    const mcap = cgMcap ?? llamaMcap;
    const fdv = cgFdv ?? mcap;
    const vol24h = typeof cg?.total_volume === 'number' && cg.total_volume > 0 ? Math.floor(cg.total_volume) : null;
    const cgPrice7d = typeof cg?.price_change_percentage_7d_in_currency === 'number' ? roundN(cg.price_change_percentage_7d_in_currency, 2) : null;
    const athChangePct = typeof cg?.ath_change_percentage === 'number' ? roundN(cg.ath_change_percentage, 1) : null;
    const floatRatio = mcap && fdv && fdv > 0 ? roundN(clamp(mcap / fdv, 0, 1), 3) : null;

    const listedAtSec = typeof item.listedAt === 'number' && Number.isFinite(item.listedAt) ? item.listedAt : null;
    const listedAt = listedAtSec ? new Date(listedAtSec * 1000).toISOString().slice(0, 10) : null;
    const ageDays = listedAtSec ? Math.max(0, Math.floor((nowMs - listedAtSec * 1000) / DAY_MS)) : null;
    const change7d = typeof item.change_7d === 'number' && Number.isFinite(item.change_7d) ? roundN(item.change_7d, 2) : null;
    const url = typeof item.url === 'string' && item.url.startsWith('http') ? item.url : null;

    solanaAll.push({
      slug: String(item.slug),
      name: String(item.name),
      category: typeof item.category === 'string' ? item.category : null,
      chains,
      solana_native: chains.length === 1 && chains[0] === 'Solana',
      tvl_usd: tvl,
      solana_tvl_usd: solTvl > 0 ? solTvl : tvl,
      change_7d: change7d,
      mcap_usd: mcap,
      fdv_usd: fdv,
      volume_24h_usd: vol24h,
      cg_price_7d_pct: cgPrice7d,
      ath_change_pct: athChangePct,
      float_ratio: floatRatio,
      cg_enriched: Boolean(cg),
      listed_at: listedAt,
      age_days: ageDays,
      gecko_id: gecko,
      symbol: sym,
      url,
      parent_protocol: typeof item.parentProtocol === 'string' ? item.parentProtocol : null,
    });
  }

  const isPreToken = (p) => p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
  const tokenedPeers = solanaAll
    .filter((p) => !isPreToken(p) && p.fdv_usd !== null && p.fdv_usd > 0 && p.tvl_usd > 0 && p.category !== 'CEX')
    .sort((a, b) => a.slug.localeCompare(b.slug));

  const preEligible = solanaAll.filter((p) => {
    if (!isPreToken(p)) return false;
    if (p.parent_protocol !== null) return false;
    if (p.category && EXCLUDED_CATEGORIES.has(p.category)) return false;
    if (VERSIONED_RE.test(p.name) || WRAPPED_RE.test(p.name)) return false;
    return true;
  });

  // Fit Model A & Model B against CoinGecko-calibrated FDV via 5-fold out-of-sample CV
  const knownAges = tokenedPeers.map((p) => p.age_days).filter((a) => a !== null);
  const medAge = Math.max(1, Math.round(median(knownAges)));
  const knownGrowth = tokenedPeers.map((p) => p.change_7d).filter((g) => g !== null);
  const medGrowth = roundN(median(knownGrowth), 2);

  const fdvTvlRatios = tokenedPeers.map((p) => p.fdv_usd / Math.max(p.tvl_usd, 1));
  const mcapTvlRatios = tokenedPeers.filter((p) => p.mcap_usd > 0).map((p) => p.mcap_usd / Math.max(p.tvl_usd, 1));
  const floatRatios = tokenedPeers.map((p) => p.float_ratio).filter((r) => r !== null);
  const medianFdvTvl = roundN(median(fdvTvlRatios), 2);
  const medianMcapTvl = roundN(median(mcapTvlRatios), 2);
  const medianFloatRatio = roundN(median(floatRatios), 2);

  const catCounts = new Map();
  for (const p of tokenedPeers) {
    if (p.category) catCounts.set(p.category, (catCounts.get(p.category) ?? 0) + 1);
  }
  const activeCats = [...catCounts.entries()].filter(([, c]) => c >= 3).map(([k]) => k).sort();
  const catIdx = new Map(activeCats.map((c, i) => [c, i]));

  const y = tokenedPeers.map((p) => Math.log10(p.fdv_usd));
  const Xa = tokenedPeers.map((p) => [1, Math.log10(Math.max(p.tvl_usd, 1))]);
  const ridgeLambda = 12.0;
  const buildXb = (p) => {
    const logTvl = Math.log10(Math.max(p.tvl_usd, 1));
    const g = clamp(p.change_7d ?? medGrowth, -35, 65) / 100;
    const logAge = Math.log10((p.age_days ?? medAge) + 1);
    const row = [1, logTvl, g, logAge, ...new Array(activeCats.length).fill(0)];
    if (p.category && catIdx.has(p.category)) row[4 + catIdx.get(p.category)] = 1;
    return row;
  };
  const Xb = tokenedPeers.map(buildXb);
  const penA = [0, 1e-6];
  const penB = [0, 1e-4, 3.0, 1.5, ...new Array(activeCats.length).fill(ridgeLambda)];

  const K = 5;
  const oofA = new Array(tokenedPeers.length).fill(0);
  const oofB = new Array(tokenedPeers.length).fill(0);
  for (let fold = 0; fold < K; fold++) {
    const trXa = []; const trXb = []; const trY = []; const valIdx = [];
    for (let i = 0; i < tokenedPeers.length; i++) {
      if (i % K === fold) valIdx.push(i);
      else { trXa.push(Xa[i]); trXb.push(Xb[i]); trY.push(y[i]); }
    }
    const bA = fitRidge(trXa, trY, penA);
    const bB = fitRidge(trXb, trY, penB);
    for (const i of valIdx) {
      oofA[i] = dot(Xa[i], bA);
      oofB[i] = dot(Xb[i], bB);
    }
  }

  let bestWa = 0.5;
  let bestMse = Infinity;
  for (let wa = 0.15; wa <= 0.8501; wa += 0.05) {
    const wb = 1 - wa;
    let mse = 0;
    for (let i = 0; i < y.length; i++) {
      const err = y[i] - (wa * oofA[i] + wb * oofB[i]);
      mse += err * err;
    }
    if (mse < bestMse) { bestMse = mse; bestWa = roundN(wa, 2); }
  }
  const bestWb = roundN(1 - bestWa, 2);
  const oofEns = oofA.map((a, i) => bestWa * a + bestWb * oofB[i]);
  const residuals = y.map((yi, i) => yi - oofEns[i]).sort((a, b) => a - b);
  const residQ05 = roundN(quantile(residuals, 0.05), 4);
  const residQ95 = roundN(quantile(residuals, 0.95), 4);

  const fullBetaA = fitRidge(Xa, y, penA);
  const fullBetaB = fitRidge(Xb, y, penB);
  const catEffects = {};
  activeCats.forEach((c, i) => { catEffects[c] = roundN(fullBetaB[4 + i], 4); });

  const bucketDefs = [
    { label: '0-90d (Early)', min_days: 0, max_days: 89 },
    { label: '90-180d (Growth)', min_days: 90, max_days: 179 },
    { label: '180-365d (Prime)', min_days: 180, max_days: 364 },
    { label: '365-730d (Mature)', min_days: 365, max_days: 729 },
    { label: '730d+ (Veteran)', min_days: 730, max_days: 100_000 },
  ];
  const survivalBuckets = bucketDefs.map((b) => {
    const peersIn = knownAges.filter((a) => a >= b.min_days && a <= b.max_days).length;
    const rem = knownAges.filter((a) => a >= b.min_days).length;
    const within1y = knownAges.filter((a) => a >= b.min_days && a <= b.min_days + 365).length;
    const rawH = rem > 0 ? within1y / rem : 0.25;
    return { ...b, n_peers: peersIn, odds_1y: roundN(clamp(0.18 + 0.62 * rawH, 0.14, 0.82), 3) };
  });

  const rows = preEligible.map((p) => {
    const logA = dot([1, Math.log10(Math.max(p.tvl_usd, 1))], fullBetaA);
    const logB = dot(buildXb(p), fullBetaB);
    const logEns = bestWa * logA + bestWb * logB;
    const pointUsd = Math.max(1, Math.round(10 ** logEns));
    const lowUsd = Math.max(1, Math.min(pointUsd, Math.round(10 ** (logEns + residQ05))));
    const highUsd = Math.max(pointUsd, Math.round(10 ** (logEns + residQ95)));
    const effAge = p.age_days ?? medAge;
    const bucket = survivalBuckets.find((b) => effAge >= b.min_days && effAge <= b.max_days) ?? survivalBuckets[2];
    const odds1y = roundN(clamp(bucket.odds_1y + clamp((p.change_7d ?? 0) / 400, -0.08, 0.12), 0.10, 0.88), 3);

    const flags = [];
    if (p.category && DOUBLE_COUNT_CATEGORIES.has(p.category)) flags.push('TVL_DOUBLE_COUNT');
    if (p.age_days === null) flags.push('AGE_UNKNOWN');
    if (p.change_7d !== null && p.change_7d <= -15) flags.push('TVL_OUTFLOW');
    if (p.solana_tvl_usd < 5_000_000) flags.push('SMALL_CAP');

    const logTvl = Math.log10(Math.max(p.tvl_usd, 1));
    const sameCat = p.category ? tokenedPeers.filter((q) => q.category === p.category) : [];
    const compPool = sameCat.length >= 3 ? sameCat : tokenedPeers;
    const comparables = [...compPool]
      .sort((a, b) => Math.abs(Math.log10(a.tvl_usd) - logTvl) - Math.abs(Math.log10(b.tvl_usd) - logTvl))
      .slice(0, 3)
      .map((q) => ({
        slug: q.slug,
        name: q.name,
        symbol: q.symbol,
        tvl_usd: q.tvl_usd,
        mcap_usd: q.mcap_usd,
        fdv_usd: q.fdv_usd,
        volume_24h_usd: q.volume_24h_usd,
        cg_price_7d_pct: q.cg_price_7d_pct,
        fdv_tvl_ratio: roundN(q.fdv_usd / Math.max(q.tvl_usd, 1), 3),
        mcap_tvl_ratio: roundN((q.mcap_usd ?? q.fdv_usd) / Math.max(q.tvl_usd, 1), 3),
      }));

    const { ev, steps } = buildSolanaFarmPlan(p, p.age_days, pointUsd, odds1y, solPriceUsd);
    return {
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      solana_native: p.solana_native,
      tvl_usd: p.tvl_usd,
      solana_tvl_usd: p.solana_tvl_usd,
      change_7d: p.change_7d,
      listed_at: p.listed_at,
      age_days: p.age_days,
      url: p.url,
      implied_value_usd: pointUsd,
      implied_low_usd: lowUsd,
      implied_high_usd: highUsd,
      model_a_usd: Math.max(1, Math.round(10 ** logA)),
      model_b_usd: Math.max(1, Math.round(10 ** logB)),
      launch_odds_1y: odds1y,
      risk_flags: flags,
      comparables,
      ev,
      farm_steps: steps,
    };
  });

  rows.sort((a, b) => b.implied_value_usd - a.implied_value_usd || a.slug.localeCompare(b.slug));
  rows.forEach((r, i) => { r.rank = i + 1; });

  const live = [...tokenedPeers]
    .sort((a, b) => (b.fdv_usd ?? 0) - (a.fdv_usd ?? 0))
    .slice(0, 25)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      symbol: p.symbol,
      category: p.category,
      solana_native: p.solana_native,
      tvl_usd: p.tvl_usd,
      solana_tvl_usd: p.solana_tvl_usd,
      mcap_usd: p.mcap_usd,
      fdv_usd: p.fdv_usd,
      volume_24h_usd: p.volume_24h_usd,
      cg_price_7d_pct: p.cg_price_7d_pct,
      float_ratio: p.float_ratio,
      age_days: p.age_days,
    }));

  const payload = {
    as_of: asOf,
    fetched_at: new Date(nowMs).toISOString(),
    attribution: 'Data by Coingecko API',
    sources: {
      coingecko_markets: CG_MARKETS_URL,
      coingecko_price: CG_PRICE_URL,
      geckoterminal_trending: GT_TRENDING_URL,
      defillama_protocols: LLAMA_URL,
    },
    market: {
      sol_price_usd: solPriceUsd,
      sol_change_24h_pct: solChange24h,
      usdc_price_usd: usdcPriceUsd,
      cg_solana_coins_fetched: cgMarkets.length,
      cg_peers_matched: cgMatchedCount,
      median_fdv_tvl: medianFdvTvl,
      median_mcap_tvl: medianMcapTvl,
      median_float_ratio: medianFloatRatio,
    },
    meta: {
      model_version: 'sol-cg-cv2',
      target_metric: 'CoinGecko FDV (USD)',
      n_solana_total: solanaAll.length,
      n_tokened_fit: tokenedPeers.length,
      n_pre_token_ranked: rows.length,
      n_solana_native: rows.filter((r) => r.solana_native).length,
      n_positive_ev: rows.filter((r) => r.ev.net_ev_usd > 0).length,
      model_a: {
        beta0: roundN(fullBetaA[0], 4),
        beta1_log_tvl: roundN(fullBetaA[1], 4),
        ...evalMetrics(y, oofA),
      },
      model_b: {
        beta0: roundN(fullBetaB[0], 4),
        beta1_log_tvl: roundN(fullBetaB[1], 4),
        beta2_growth_7d: roundN(fullBetaB[2], 4),
        beta3_log_age: roundN(fullBetaB[3], 4),
        ridge_lambda: ridgeLambda,
        category_effects: catEffects,
        ...evalMetrics(y, oofB),
      },
      ensemble: {
        weight_a: bestWa,
        weight_b: bestWb,
        resid_q05_log10: residQ05,
        resid_q95_log10: residQ95,
        ...evalMetrics(y, oofEns),
      },
      survival_buckets: survivalBuckets,
    },
    rows,
    live,
    trending_pools: trendingPools,
  };

  mkdirSync(dirname(OUT_FILE), { recursive: true });
  writeFileSync(OUT_FILE, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(
    `Wrote ${OUT_FILE}: SOL=$${solPriceUsd} (${solChange24h >= 0 ? '+' : ''}${solChange24h}%), ` +
      `${rows.length} pre-token Solana protocols, ${tokenedPeers.length} fitted peers (${cgMatchedCount} CoinGecko-matched), ` +
      `median FDV/TVL=${medianFdvTvl}x, CV R2=${payload.meta.ensemble.r2}, MedAPE=${payload.meta.ensemble.medape_pct}%, ` +
      `${trendingPools.length} GeckoTerminal trending pools.`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
