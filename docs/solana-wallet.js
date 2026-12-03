// Lightweight, zero-dependency Solana wallet connector + read-only RPC inspector.
// Supports Phantom, Solflare, and any window.solana provider, plus read-only pubkey inspection.

export const SOLANA_RPC_URL = 'https://solana-rpc.publicnode.com';
const RPC_ENDPOINTS = [
  'https://solana-rpc.publicnode.com',
  'https://api.mainnet-beta.solana.com',
];
const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SOL_REF_USD = 180; // Conservative reference for capital-tier estimation when offline/rate-limited

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidSolanaAddress(addr) {
  return typeof addr === 'string' && BASE58_RE.test(addr.trim());
}

export function shortAddr(addr) {
  if (!addr || addr.length < 10) return addr || '';
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

export function detectProvider() {
  if (typeof window === 'undefined') return null;
  if (window.phantom?.solana?.isPhantom) return { name: 'Phantom', provider: window.phantom.solana };
  if (window.solflare?.isSolflare) return { name: 'Solflare', provider: window.solflare };
  if (window.solana) return { name: window.solana.isPhantom ? 'Phantom' : 'Solana Wallet', provider: window.solana };
  return null;
}

export async function connectBrowserWallet() {
  const detected = detectProvider();
  if (!detected) {
    throw new Error('No Phantom or Solflare extension detected. Paste any Solana public key to inspect read-only.');
  }
  const resp = await detected.provider.connect();
  const pubkey = resp?.publicKey?.toString?.() || detected.provider.publicKey?.toString?.();
  if (!pubkey) throw new Error('Wallet did not return a public key.');
  return { walletName: detected.name, pubkey };
}

async function rpcCall(method, params) {
  let lastErr = null;
  for (const endpoint of RPC_ENDPOINTS) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      if (!res.ok) {
        lastErr = new Error(`RPC HTTP ${res.status}`);
        continue;
      }
      const json = await res.json();
      if (json.error) {
        lastErr = new Error(json.error.message || 'Solana RPC error');
        continue;
      }
      return json.result;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Solana RPC unavailable');
}

export async function fetchWalletSnapshot(pubkey, solPriceUsd = SOL_REF_USD) {
  if (!isValidSolanaAddress(pubkey)) {
    throw new Error('Invalid base58 Solana address.');
  }
  const effectiveSolPrice = typeof solPriceUsd === 'number' && solPriceUsd > 0 ? solPriceUsd : SOL_REF_USD;
  try {
    const [balRes, tokRes] = await Promise.all([
      rpcCall('getBalance', [pubkey, { commitment: 'confirmed' }]),
      rpcCall('getTokenAccountsByOwner', [
        pubkey,
        { programId: TOKEN_PROGRAM_ID },
        { encoding: 'jsonParsed' },
      ]),
    ]);
    const lamports = balRes?.value ?? 0;
    const solBalance = lamports / 1e9;
    const accounts = Array.isArray(tokRes?.value) ? tokRes.value : [];
    let usdcBalance = 0;
    let nonZeroSplCount = 0;
    for (const acc of accounts) {
      const info = acc?.account?.data?.parsed?.info;
      const uiAmt = Number(info?.tokenAmount?.uiAmount ?? 0);
      if (uiAmt > 0) nonZeroSplCount += 1;
      if (info?.mint === USDC_MINT) usdcBalance += uiAmt;
    }
    const deployableUsd = Math.round(usdcBalance + Math.max(0, solBalance - 0.05) * effectiveSolPrice * 0.8);
    return {
      ok: true,
      pubkey,
      solBalance,
      usdcBalance,
      solPriceUsd: effectiveSolPrice,
      splAccountCount: accounts.length,
      nonZeroSplCount,
      deployableUsd,
      rpcFallback: false,
    };
  } catch (err) {
    // Graceful fallback if public mainnet RPC rate-limits (429 / CORS)
    return {
      ok: true,
      pubkey,
      solBalance: null,
      usdcBalance: null,
      splAccountCount: null,
      nonZeroSplCount: null,
      deployableUsd: 300, // Default $300 tier when RPC is rate-limited
      rpcFallback: true,
      rpcNote: err?.message || 'Public RPC rate-limited',
    };
  }
}
