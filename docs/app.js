import {
  SOLANA_RPC_URL,
  connectBrowserWallet,
  fetchWalletSnapshot,
  isValidSolanaAddress,
  shortAddr,
} from './solana-wallet.js';

const WATCHLIST_KEY = 'sol_radar_watchlist_v1';

let DATA = null;
const state = {
  search: '',
  category: '',
  capital: '',
  risk: '',
  nativeOnly: false,
  posEvOnly: false,
  fitWalletOnly: false,
  savedOnly: false,
  sortKey: 'rank',
  sortAsc: true,
  wallet: null,
  saved: new Set(loadSaved()),
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtUsd = (n) => {
  if (n == null || !Number.isFinite(n)) return '--';
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(abs < 100 ? 2 : 0)}`;
};
const fmtPct = (n) => (n == null || !Number.isFinite(n) ? '--' : `${n > 0 ? '+' : ''}${n.toFixed(1)}%`);

function loadSaved() {
  try {
    const raw = JSON.parse(localStorage.getItem(WATCHLIST_KEY) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function persistSaved() {
  try {
    localStorage.setItem(WATCHLIST_KEY, JSON.stringify([...state.saved]));
  } catch {}
  $('savedCount').textContent = String(state.saved.size);
}

function showToast(msg) {
  $('toastMsg').textContent = msg;
  setTimeout(() => {
    if ($('toastMsg').textContent === msg) $('toastMsg').textContent = '';
  }, 3000);
}

async function copyText(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`Copied ${label}`);
  } catch {
    showToast(`${label}: ${text}`);
  }
}

function fitsWallet(row) {
  if (!state.wallet) return false;
  return row.ev.capital_usd <= Math.max(state.wallet.deployableUsd, 100);
}

function renderHeaderAndKpis() {
  const m = DATA.meta;
  $('asOfBadge').textContent = `Snapshot: ${DATA.as_of}`;
  const top = DATA.rows[0];
  const matchedCount = state.wallet ? DATA.rows.filter(fitsWallet).length : null;

  $('kpiGrid').innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">Pre-Token Solana Radar</div>
      <div class="kpi-val">${m.n_pre_token_ranked} <span style="font-size:13px;color:var(--text-dim)">(${m.n_solana_native} native)</span></div>
      <div class="kpi-sub">Fitted on ${m.n_tokened_fit} tokened Solana peers</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Positive Net EV Farms</div>
      <div class="kpi-val pos">${m.n_positive_ev} <span style="font-size:13px;color:var(--text-dim)">/ ${m.n_pre_token_ranked}</span></div>
      <div class="kpi-sub">Solana gas ~$0.015/tx + 4.5% APR opp. cost</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Rank #1 Implied FDV</div>
      <div class="kpi-val">${top ? fmtUsd(top.implied_value_usd) : '--'}</div>
      <div class="kpi-sub">${top ? esc(top.name) : '--'}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Wallet Capital Match</div>
      <div class="kpi-val">${matchedCount == null ? 'Connect' : `${matchedCount} / ${m.n_pre_token_ranked}`}</div>
      <div class="kpi-sub">${state.wallet ? `Est. deployable: ${fmtUsd(state.wallet.deployableUsd)}` : 'Connect or inspect pubkey above'}</div>
    </div>
  `;

  const ma = m.model_a;
  const mb = m.model_b;
  const ens = m.ensemble;
  $('fitBar').innerHTML = `
    <div class="fit-eq">
      <b>Solana Ensemble (${m.model_version}):</b>
      ${ens.weight_a.toFixed(2)}·(${ma.beta0}+${ma.beta1_log_tvl}·logTVL) +
      ${ens.weight_b.toFixed(2)}·(${mb.beta0}+${mb.beta1_log_tvl}·logTVL${mb.beta2_growth_7d >= 0 ? '+' : ''}${mb.beta2_growth_7d}·g7d${mb.beta3_log_age >= 0 ? '+' : ''}${mb.beta3_log_age}·logAge+FE)
    </div>
    <div class="fit-stats">
      <span>Solana Peers: <b>${m.n_tokened_fit}</b></span>
      <span>5-Fold CV R²: <b>${ens.r2}</b></span>
      <span>CV MedAPE: <b>${ens.medape_pct}%</b></span>
      <span>90% CI Resid: <b>[${ens.resid_q05_log10}, +${ens.resid_q95_log10}]</b></span>
    </div>
  `;
}

function renderWalletBar() {
  const w = state.wallet;
  if (!w) {
    $('walletDot').classList.remove('live');
    $('disconnectWalletBtn').classList.add('hidden');
    $('walletSummary').innerHTML =
      '<strong>Read-Only Solana Wallet Matcher:</strong> Connect Phantom/Solflare or inspect any Solana address to auto-match pre-token protocols to your live SOL + USDC capital tier (zero transaction signing).';
    return;
  }
  $('walletDot').classList.add('live');
  $('disconnectWalletBtn').classList.remove('hidden');
  if (w.rpcFallback) {
    $('walletSummary').innerHTML =
      `<strong>${esc(shortAddr(w.pubkey))}</strong> · <span class="pill pill-amber">RPC Rate-Limited Fallback</span> · Matching default tier ≤ <strong>${fmtUsd(w.deployableUsd)}</strong> (${esc(w.rpcNote)})`;
  } else {
    $('walletSummary').innerHTML =
      `<strong>${esc(shortAddr(w.pubkey))}</strong> · <b>${w.solBalance.toFixed(3)} SOL</b> · <b>$${w.usdcBalance.toFixed(2)} USDC</b> · <b>${w.nonZeroSplCount}</b> active SPL tokens (${w.splAccountCount} accounts) · Auto-matching ≤ <strong>${fmtUsd(w.deployableUsd)}</strong>`;
  }
}

function filteredRows() {
  const q = state.search.trim().toLowerCase();
  const rows = DATA.rows.filter((r) => {
    if (state.nativeOnly && !r.solana_native) return false;
    if (state.posEvOnly && r.ev.net_ev_usd <= 0) return false;
    if (state.fitWalletOnly && !fitsWallet(r)) return false;
    if (state.savedOnly && !state.saved.has(r.slug)) return false;
    if (state.category && r.category !== state.category) return false;
    if (state.capital && String(r.ev.capital_usd) !== state.capital) return false;
    if (state.risk === 'clean' && r.risk_flags.length > 0) return false;
    if (state.risk === 'flagged' && r.risk_flags.length === 0) return false;
    if (q && !`${r.name} ${r.slug} ${r.category || ''}`.toLowerCase().includes(q)) return false;
    return true;
  });

  const keyFn = {
    rank: (r) => r.rank,
    tvl: (r) => r.solana_tvl_usd,
    growth: (r) => r.change_7d ?? -9999,
    implied: (r) => r.implied_value_usd,
    odds: (r) => r.launch_odds_1y,
    ev: (r) => r.ev.net_ev_usd,
    age: (r) => r.age_days ?? -1,
  }[state.sortKey];

  rows.sort((a, b) => (state.sortAsc ? keyFn(a) - keyFn(b) : keyFn(b) - keyFn(a)));
  return rows;
}

function renderTable() {
  const rows = filteredRows();
  $('resultCount').textContent = `Showing ${rows.length} of ${DATA.rows.length} pre-token Solana protocols`;
  const body = $('boardBody');
  if (rows.length === 0) {
    body.innerHTML = '<tr><td colspan="10" style="text-align:center;padding:24px;color:var(--text-dim)">No Solana protocols match active filters.</td></tr>';
    return;
  }

  body.innerHTML = rows.map((r) => {
    const saved = state.saved.has(r.slug);
    const fit = fitsWallet(r);
    const gCls = r.change_7d == null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
    const evCls = r.ev.net_ev_usd >= 0 ? 'pos' : 'neg';
    const nativeTag = r.solana_native ? '<span class="tag tag-sol">SOL-NATIVE</span>' : '';
    const fitTag = fit ? '<span class="tag tag-fit">FITS WALLET</span>' : '';
    const flagTags = r.risk_flags.slice(0, 2).map((f) => `<span class="tag tag-flag">${esc(f.replace('TVL_DOUBLE_COUNT', '2x TVL'))}</span>`).join('');

    const loLog = Math.log10(Math.max(r.implied_low_usd, 1e5));
    const ptLog = Math.log10(Math.max(r.implied_value_usd, 1e5));
    const hiLog = Math.log10(Math.max(r.implied_high_usd, 1e5));
    const norm = (v) => Math.max(0, Math.min(100, ((v - 5.0) / 4.5) * 100));
    const leftPct = norm(loLog).toFixed(1);
    const widthPct = Math.max(4, norm(hiLog) - norm(loLog)).toFixed(1);
    const dotPct = norm(ptLog).toFixed(1);

    return `<tr data-slug="${esc(r.slug)}">
      <td><button class="star-btn ${saved ? 'saved' : ''}" data-star="${esc(r.slug)}" type="button" aria-label="Toggle watchlist">${saved ? '★' : '☆'}</button></td>
      <td class="num">#${r.rank}</td>
      <td>
        <div class="proto-name">${esc(r.name)} ${nativeTag} ${fitTag} ${flagTags}</div>
        <div class="proto-slug">${esc(r.slug)}</div>
      </td>
      <td>${esc(r.category || 'DeFi')}</td>
      <td class="num">${fmtUsd(r.solana_tvl_usd)}</td>
      <td class="num ${gCls}">${fmtPct(r.change_7d)}</td>
      <td class="num">
        <div class="ci-cell">
          <b>${fmtUsd(r.implied_value_usd)}</b>
          <div class="ci-bar"><div class="ci-fill" style="left:${leftPct}%;width:${widthPct}%"></div><div class="ci-dot" style="left:${dotPct}%"></div></div>
          <div class="ci-sub">${fmtUsd(r.implied_low_usd)} – ${fmtUsd(r.implied_high_usd)}</div>
        </div>
      </td>
      <td class="num">${(r.launch_odds_1y * 100).toFixed(1)}%</td>
      <td class="num ${evCls}">
        <b>${fmtUsd(r.ev.net_ev_usd)}</b>
        <div class="ci-sub">Cap ${fmtUsd(r.ev.capital_usd)} · ${r.ev.hold_days}d</div>
      </td>
      <td class="num">${r.age_days == null ? '--' : `${r.age_days}d`}</td>
    </tr>`;
  }).join('');
}

function openDetail(slug) {
  const r = DATA.rows.find((x) => x.slug === slug);
  if (!r) return;
  const saved = state.saved.has(r.slug);
  const explorerUrl = r.url || `https://defillama.com/protocol/${r.slug}`;

  $('detailBadges').innerHTML = [
    `<span class="pill pill-sol">Rank #${r.rank}</span>`,
    r.solana_native ? '<span class="pill pill-purple">Solana Native</span>' : `<span class="pill pill-muted">${r.chains.length} Chains</span>`,
    fitsWallet(r) ? '<span class="pill pill-sol">Matches Wallet Tier</span>' : '',
    ...r.risk_flags.map((f) => `<span class="pill pill-amber">${esc(f)}</span>`),
  ].join('');
  $('detailTitle').textContent = r.name;
  $('detailSub').textContent = `${r.slug} · ${r.category || 'DeFi'} · Solana TVL ${fmtUsd(r.solana_tvl_usd)}`;

  const evCls = r.ev.net_ev_usd >= 0 ? 'pos' : 'neg';
  const peersHtml = r.comparables.map((c) => `
    <tr>
      <td>${esc(c.name)} <span class="muted">(${esc(c.symbol || '--')})</span></td>
      <td class="num">${fmtUsd(c.tvl_usd)}</td>
      <td class="num">${fmtUsd(c.mcap_usd)}</td>
      <td class="num">${c.mcap_tvl_ratio.toFixed(2)}x</td>
    </tr>
  `).join('');

  $('detailBody').innerHTML = `
    <div class="drawer-actions">
      <button id="detailStarBtn" class="btn btn-ghost" type="button">${saved ? '★ In My Watchlist' : '☆ Save to Watchlist'}</button>
      <button id="copyProtoUrlBtn" class="btn btn-ghost" type="button">Copy Protocol Explorer Link</button>
      <a class="btn btn-sol" href="${esc(explorerUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none">Open Protocol ↗</a>
    </div>

    <div class="panel">
      <h3>Out-of-Sample Valuation Breakdown</h3>
      <div class="stat-grid">
        <div class="stat-box"><div class="lbl">Ensemble Implied FDV</div><div class="val">${fmtUsd(r.implied_value_usd)}</div></div>
        <div class="stat-box"><div class="lbl">90% Prediction Interval</div><div class="val" style="font-size:12px">${fmtUsd(r.implied_low_usd)} – ${fmtUsd(r.implied_high_usd)}</div></div>
        <div class="stat-box"><div class="lbl">1Y Launch Odds</div><div class="val">${(r.launch_odds_1y * 100).toFixed(1)}%</div></div>
        <div class="stat-box"><div class="lbl">Model A (TVL Scale)</div><div class="val">${fmtUsd(r.model_a_usd)}</div></div>
        <div class="stat-box"><div class="lbl">Model B (Multi-Factor)</div><div class="val">${fmtUsd(r.model_b_usd)}</div></div>
        <div class="stat-box"><div class="lbl">Solana TVL / 7d Δ</div><div class="val" style="font-size:12px">${fmtUsd(r.solana_tvl_usd)} (${fmtPct(r.change_7d)})</div></div>
      </div>
    </div>

    <div class="panel">
      <h3>Solana-Native Net EV Economics</h3>
      <div class="stat-grid">
        <div class="stat-box"><div class="lbl">Capital Tier</div><div class="val">${fmtUsd(r.ev.capital_usd)}</div></div>
        <div class="stat-box"><div class="lbl">Hold / Active Time</div><div class="val">${r.ev.hold_days}d · ${r.ev.active_mins}m</div></div>
        <div class="stat-box"><div class="lbl">Gross EV (8% Pool)</div><div class="val">${fmtUsd(r.ev.gross_ev_usd)}</div></div>
        <div class="stat-box"><div class="lbl">Solana Gas (~$0.015/tx)</div><div class="val">-$${r.ev.gas_total_usd.toFixed(3)}</div></div>
        <div class="stat-box"><div class="lbl">Opp. Cost (4.5% APR)</div><div class="val">-${fmtUsd(r.ev.opp_cost_usd)}</div></div>
        <div class="stat-box"><div class="lbl">Net Expected Value</div><div class="val ${evCls}">${fmtUsd(r.ev.net_ev_usd)}</div></div>
      </div>
    </div>

    <div class="panel">
      <h3>Solana Farm Plan (${r.farm_steps.length} Concrete Steps)</h3>
      <ol class="steps-list">${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
    </div>

    <div class="panel">
      <h3>Top-3 Nearest Tokened Solana Comparables</h3>
      <table class="mini-table">
        <thead><tr><th>Peer</th><th class="num">TVL</th><th class="num">Market Cap</th><th class="num">MCap/TVL</th></tr></thead>
        <tbody>${peersHtml}</tbody>
      </table>
    </div>
  `;

  $('detailStarBtn').addEventListener('click', () => {
    toggleSaved(r.slug);
    openDetail(r.slug);
  });
  $('copyProtoUrlBtn').addEventListener('click', () => copyText(explorerUrl, `${r.name} link`));
  $('backdrop').classList.remove('hidden');
  $('detailDrawer').classList.remove('hidden');
}

function openMethod() {
  const m = DATA.meta;
  const liveRows = (DATA.live || []).slice(0, 12).map((l) => `
    <tr>
      <td><b>${esc(l.name)}</b> <span class="muted">${esc(l.symbol || '')}</span></td>
      <td>${esc(l.category || '--')}</td>
      <td class="num">${fmtUsd(l.solana_tvl_usd)}</td>
      <td class="num">${fmtUsd(l.mcap_usd)}</td>
      <td class="num">${(l.mcap_usd / Math.max(l.tvl_usd, 1)).toFixed(2)}x</td>
    </tr>
  `).join('');

  $('methodBody').innerHTML = `
    <div class="panel">
      <h3>5-Fold Out-of-Sample Cross-Validation (${m.n_tokened_fit} Solana Peers)</h3>
      <table class="mini-table">
        <thead><tr><th>Model</th><th class="num">Weight</th><th class="num">CV R²</th><th class="num">CV RMSE</th><th class="num">CV MedAPE</th></tr></thead>
        <tbody>
          <tr><td>Model A: log10(MCap) ~ β0 + β1·log10(TVL)</td><td class="num">${m.ensemble.weight_a.toFixed(2)}</td><td class="num">${m.model_a.r2}</td><td class="num">${m.model_a.rmse}</td><td class="num">${m.model_a.medape_pct}%</td></tr>
          <tr><td>Model B: Multi-Factor + Ridge Category FE (λ=${m.model_b.ridge_lambda})</td><td class="num">${m.ensemble.weight_b.toFixed(2)}</td><td class="num">${m.model_b.r2}</td><td class="num">${m.model_b.rmse}</td><td class="num">${m.model_b.medape_pct}%</td></tr>
          <tr><td><b>Ensemble Blend</b></td><td class="num"><b>1.00</b></td><td class="num"><b>${m.ensemble.r2}</b></td><td class="num"><b>${m.ensemble.rmse}</b></td><td class="num"><b>${m.ensemble.medape_pct}%</b></td></tr>
        </tbody>
      </table>
    </div>
    <div class="panel">
      <h3>Top Tokened Solana Benchmarks (Calibration Set)</h3>
      <table class="mini-table">
        <thead><tr><th>Protocol</th><th>Category</th><th class="num">Solana TVL</th><th class="num">Market Cap</th><th class="num">MCap/TVL</th></tr></thead>
        <tbody>${liveRows}</tbody>
      </table>
    </div>
  `;
  $('backdrop').classList.remove('hidden');
  $('methodDrawer').classList.remove('hidden');
}

function closeDrawers() {
  $('backdrop').classList.add('hidden');
  $('detailDrawer').classList.add('hidden');
  $('methodDrawer').classList.add('hidden');
}

function toggleSaved(slug) {
  if (state.saved.has(slug)) state.saved.delete(slug);
  else state.saved.add(slug);
  persistSaved();
  renderTable();
}

async function handleWalletInspect(pubkey) {
  $('walletSummary').textContent = `Querying Solana Mainnet RPC for ${shortAddr(pubkey)} ...`;
  const snap = await fetchWalletSnapshot(pubkey);
  state.wallet = snap;
  renderWalletBar();
  renderHeaderAndKpis();
  renderTable();
}

function bindEvents() {
  $('connectWalletBtn').addEventListener('click', async () => {
    try {
      const { pubkey } = await connectBrowserWallet();
      $('manualAddrInput').value = pubkey;
      await handleWalletInspect(pubkey);
      showToast(`Connected ${shortAddr(pubkey)}`);
    } catch (err) {
      showToast(err.message);
    }
  });
  $('inspectAddrBtn').addEventListener('click', async () => {
    const addr = $('manualAddrInput').value.trim();
    if (!isValidSolanaAddress(addr)) {
      showToast('Enter a valid base58 Solana public key');
      return;
    }
    await handleWalletInspect(addr);
    showToast(`Loaded Solana wallet ${shortAddr(addr)}`);
  });
  $('disconnectWalletBtn').addEventListener('click', () => {
    state.wallet = null;
    state.fitWalletOnly = false;
    $('fitWalletToggle').setAttribute('aria-pressed', 'false');
    $('manualAddrInput').value = '';
    renderWalletBar();
    renderHeaderAndKpis();
    renderTable();
  });
  $('copyRpcBtn').addEventListener('click', () => copyText(SOLANA_RPC_URL, 'Solana RPC URL'));
  $('openMethodBtn').addEventListener('click', openMethod);
  $('closeDetailBtn').addEventListener('click', closeDrawers);
  $('closeMethodBtn').addEventListener('click', closeDrawers);
  $('backdrop').addEventListener('click', closeDrawers);

  $('searchInput').addEventListener('input', (e) => { state.search = e.target.value; renderTable(); });
  $('catSelect').addEventListener('change', (e) => { state.category = e.target.value; renderTable(); });
  $('capSelect').addEventListener('change', (e) => { state.capital = e.target.value; renderTable(); });
  $('riskSelect').addEventListener('change', (e) => { state.risk = e.target.value; renderTable(); });

  const wireChip = (id, key) => {
    $(id).addEventListener('click', (e) => {
      state[key] = !state[key];
      e.currentTarget.setAttribute('aria-pressed', String(state[key]));
      renderTable();
    });
  };
  wireChip('nativeToggle', 'nativeOnly');
  wireChip('evToggle', 'posEvOnly');
  wireChip('fitWalletToggle', 'fitWalletOnly');
  wireChip('savedToggle', 'savedOnly');

  $('resetBtn').addEventListener('click', () => {
    Object.assign(state, { search: '', category: '', capital: '', risk: '', nativeOnly: false, posEvOnly: false, fitWalletOnly: false, savedOnly: false, sortKey: 'rank', sortAsc: true });
    $('searchInput').value = '';
    $('catSelect').value = '';
    $('capSelect').value = '';
    $('riskSelect').value = '';
    ['nativeToggle', 'evToggle', 'fitWalletToggle', 'savedToggle'].forEach((id) => $(id).setAttribute('aria-pressed', 'false'));
    document.querySelectorAll('.sort-btn').forEach((b) => b.classList.toggle('active', b.dataset.sort === 'rank'));
    renderTable();
  });

  document.querySelectorAll('.sort-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.sort;
      if (state.sortKey === key) state.sortAsc = !state.sortAsc;
      else { state.sortKey = key; state.sortAsc = key === 'rank'; }
      document.querySelectorAll('.sort-btn').forEach((b) => b.classList.toggle('active', b.dataset.sort === key));
      renderTable();
    });
  });

  $('boardBody').addEventListener('click', (e) => {
    const star = e.target.closest('button[data-star]');
    if (star) {
      e.stopPropagation();
      toggleSaved(star.dataset.star);
      return;
    }
    const tr = e.target.closest('tr[data-slug]');
    if (tr) openDetail(tr.dataset.slug);
  });
}

async function boot() {
  const res = await fetch('./data/solana-radar.json');
  if (!res.ok) throw new Error(`Failed to load solana-radar.json (HTTP ${res.status})`);
  DATA = await res.json();
  const cats = [...new Set(DATA.rows.map((r) => r.category).filter(Boolean))].sort();
  cats.forEach((c) => {
    const o = document.createElement('option');
    o.value = c;
    o.textContent = c;
    $('catSelect').appendChild(o);
  });
  persistSaved();
  renderWalletBar();
  renderHeaderAndKpis();
  bindEvents();
  renderTable();
}

boot().catch((err) => {
  $('boardBody').innerHTML = `<tr><td colspan="10" style="padding:20px;color:var(--red)">Error loading radar data: ${esc(err.message)}</td></tr>`;
});
