/* Solana Token Safety Checker — app logic (vanilla JS, no build step).
 *
 * What it does:
 *   1. Takes a Solana token (mint) address from the user.
 *   2. Fetches data from up to 4 independent public sources:
 *        - Solscan Pro API v2  (token meta, holders, markets) — needs a
 *          free API key, entered in Settings, stored in localStorage.
 *        - DexScreener         (pairs, liquidity, price, 24h volume) — no key.
 *        - CoinGecko           (price, market cap, 24h volume) — no key.
 *        - Solana JSON-RPC     (mint authority / freeze authority) — no key.
 *   3. Turns the data into plain-language safety checks + a simple score.
 *   4. Caches results per token for 5 minutes and explains every failure
 *      instead of pretending the data exists.
 *
 * What it never does: it never sends the user's API key anywhere except
 * Solscan's own API, never stores a key in code, and never gives
 * investment advice. The score is a learning aid, not a verdict.
 */

"use strict";

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

const $ = (id) => document.getElementById(id);

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function isValidSolanaAddress(addr) {
  return BASE58_RE.test(addr.trim());
}

function fmtUsd(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  if (n >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return "$" + (n / 1e3).toFixed(2) + "K";
  return "$" + n.toFixed(2);
}

function fmtNum(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return n.toLocaleString("en-US");
}

function fmtPct(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return n.toFixed(2) + "%";
}

function shortAddr(a) {
  if (!a) return "—";
  return a.slice(0, 4) + "…" + a.slice(-4);
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* ------------------------------------------------------------------ */
/* Fetch layer: timeout, rate-limit awareness, per-source status        */
/* ------------------------------------------------------------------ */

const sourceStatus = {}; // source -> {state: 'ok'|'skipped'|'error', note}

function setSource(name, state, note) {
  sourceStatus[name] = { state, note: note || "" };
  renderSources();
}

async function fetchJson(url, { timeoutMs, headers } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs || CONFIG.FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal });
    if (res.status === 429) {
      const retryAfter = res.headers.get("retry-after");
      const err = new Error("Rate limited (HTTP 429)");
      err.isRateLimit = true;
      err.retryAfter = retryAfter ? Number(retryAfter) : null;
      throw err;
    }
    if (!res.ok) {
      const err = new Error("HTTP " + res.status);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

function getApiKey() {
  return (localStorage.getItem(CONFIG.LS_API_KEY) || "").trim();
}

/* ------------------------------------------------------------------ */
/* Data sources                                                        */
/* ------------------------------------------------------------------ */

async function fetchSolscan(path, apiKey) {
  if (!apiKey) {
    setSource("Solscan", "skipped", "No API key set — add a free key in Settings.");
    return null;
  }
  try {
    const json = await fetchJson(CONFIG.SOLSCAN_BASE + path, {
      headers: { token: apiKey },
    });
    // Solscan wraps payloads as { success, data }.
    const data = json && json.data !== undefined ? json.data : json;
    setSource("Solscan", "ok", "Connected.");
    return data;
  } catch (e) {
    setSource("Solscan", "error", friendlyError(e));
    return null;
  }
}

async function fetchDexScreener(address) {
  try {
    const json = await fetchJson(
      `${CONFIG.DEXSCREENER_BASE}/${encodeURIComponent(address)}`
    );
    const pairs = Array.isArray(json.pairs) ? json.pairs : [];
    // Most liquid pair first.
    pairs.sort((a, b) => (b?.liquidity?.usd || 0) - (a?.liquidity?.usd || 0));
    setSource("DexScreener", "ok", pairs.length ? `${pairs.length} pair(s) found.` : "No pairs found.");
    return pairs;
  } catch (e) {
    setSource("DexScreener", "error", friendlyError(e));
    return null;
  }
}

async function fetchCoinGecko(address) {
  try {
    const params = new URLSearchParams({
      contract_addresses: address,
      vs_currencies: "usd",
      include_market_cap: "true",
      include_24hr_vol: "true",
      include_24hr_change: "true",
    });
    const json = await fetchJson(`${CONFIG.COINGECKO_BASE}?${params}`);
    const row = json[address.toLowerCase()] || json[address] || null;
    setSource("CoinGecko", "ok", row ? "Price data found." : "Token not listed on CoinGecko.");
    return row;
  } catch (e) {
    setSource("CoinGecko", "error", friendlyError(e));
    return null;
  }
}

async function fetchMintAuthorities(address) {
  const rpcCall = async (rpcUrl) => {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getAccountInfo",
        params: [address, { encoding: "jsonParsed" }],
      }),
      signal: AbortSignal.timeout(CONFIG.FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const json = await res.json();
    const info = json?.result?.value?.data?.parsed?.info;
    if (!info) throw new Error("Mint account not found on-chain.");
    return {
      mintAuthority: info.mintAuthority ?? null, // null = renounced
      freezeAuthority: info.freezeAuthority ?? null, // null = renounced
      supply: info.supply != null ? Number(info.supply) / Math.pow(10, info.decimals || 0) : null,
      decimals: info.decimals ?? null,
    };
  };

  try {
    const out = await rpcCall(CONFIG.SOLANA_RPC);
    setSource("Solana RPC", "ok", "Authorities read from chain.");
    return out;
  } catch (e1) {
    // Fallback RPC before giving up (the primary is sometimes slow).
    try {
      const out = await rpcCall(CONFIG.SOLANA_RPC_FALLBACK);
      setSource("Solana RPC", "ok", "Authorities read from chain (fallback RPC).");
      return out;
    } catch (e2) {
      setSource("Solana RPC", "error", friendlyError(e2));
      return null;
    }
  }
}

function friendlyError(e) {
  if (e.name === "AbortError" || e.name === "TimeoutError") {
    return "Request timed out — the API is slow right now. Try again.";
  }
  if (e.isRateLimit) {
    return e.retryAfter
      ? `Rate limited — too many requests. Wait ${e.retryAfter}s and try again.`
      : "Rate limited — too many requests. Wait a minute and try again.";
  }
  if (e.status === 401 || e.status === 403) {
    return "Unauthorized — your API key may be wrong or expired. Check Settings.";
  }
  if (e.status === 404) {
    return "Not found — this token may not exist on this API.";
  }
  if (e.message && e.message.startsWith("HTTP")) {
    return `API error (${e.message}). Try again in a moment.`;
  }
  return "Network error — check your connection and try again.";
}

/* ------------------------------------------------------------------ */
/* Cache (localStorage, 5-minute TTL)                                  */
/* ------------------------------------------------------------------ */

function cacheKey(address) {
  return CONFIG.LS_CACHE_PREFIX + address;
}

function readCache(address) {
  try {
    const raw = localStorage.getItem(cacheKey(address));
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (Date.now() - entry.ts > CONFIG.CACHE_TTL_MS) return null;
    return entry;
  } catch {
    return null;
  }
}

function writeCache(address, data) {
  try {
    localStorage.setItem(cacheKey(address), JSON.stringify({ ts: Date.now(), data }));
  } catch {
    // Storage full or unavailable — checking still works, just uncached.
  }
}

/* ------------------------------------------------------------------ */
/* Checks + scoring                                                    */
/* ------------------------------------------------------------------ */

// Each check: { id, title, status: 'pass'|'warn'|'fail'|'unknown',
//                points, maxPoints, detail (plain language) }
function buildChecks(bundle) {
  const { meta, holders, markets, dexPairs, gecko, authorities } = bundle;
  const checks = [];

  // 1. Mint authority — can the creator print more tokens?
  if (authorities) {
    if (authorities.mintAuthority === null) {
      checks.push({
        id: "mint", title: "Mint authority",
        status: "pass", points: 25, maxPoints: 25,
        detail: "Mint authority is renounced (null). Nobody can create new tokens out of thin air — the supply is fixed.",
      });
    } else {
      checks.push({
        id: "mint", title: "Mint authority",
        status: "warn", points: 0, maxPoints: 25,
        detail: `Mint authority is still active (${shortAddr(authorities.mintAuthority)}). The owner can mint new tokens and dilute holders.`,
      });
    }
  } else {
    checks.push({
      id: "mint", title: "Mint authority",
      status: "unknown", points: 0, maxPoints: 25,
      detail: "Could not read the mint authority right now (Solana RPC failed). This check is skipped — not counted as safe.",
    });
  }

  // 2. Freeze authority — can someone freeze your tokens?
  if (authorities) {
    if (authorities.freezeAuthority === null) {
      checks.push({
        id: "freeze", title: "Freeze authority",
        status: "pass", points: 15, maxPoints: 15,
        detail: "Freeze authority is renounced (null). Nobody can freeze tokens in your wallet.",
      });
    } else {
      checks.push({
        id: "freeze", title: "Freeze authority",
        status: "warn", points: 0, maxPoints: 15,
        detail: `Freeze authority is still active (${shortAddr(authorities.freezeAuthority)}). The owner can freeze token accounts.`,
      });
    }
  } else {
    checks.push({
      id: "freeze", title: "Freeze authority",
      status: "unknown", points: 0, maxPoints: 15,
      detail: "Could not read the freeze authority right now (Solana RPC failed). This check is skipped — not counted as safe.",
    });
  }

  // 3. Top-10 holder concentration.
  const top10 = holders && holders.top10Pct !== null && holders.top10Pct !== undefined
    ? holders.top10Pct : null;
  if (top10 !== null) {
    if (top10 < 20) {
      checks.push({
        id: "top10", title: "Top 10 holders",
        status: "pass", points: 20, maxPoints: 20,
        detail: `Top 10 holders own ${fmtPct(top10)} of supply. Ownership is spread out — no small group can easily crash the price by selling.`,
      });
    } else if (top10 <= 40) {
      checks.push({
        id: "top10", title: "Top 10 holders",
        status: "warn", points: 10, maxPoints: 20,
        detail: `Top 10 holders own ${fmtPct(top10)} of supply. A few big wallets hold a meaningful share — watch what they do.`,
      });
    } else {
      checks.push({
        id: "top10", title: "Top 10 holders",
        status: "fail", points: 0, maxPoints: 20,
        detail: `Top 10 holders own ${fmtPct(top10)} of supply. Ownership is heavily concentrated — a few sellers can move the price a lot.`,
      });
    }
  } else {
    checks.push({
      id: "top10", title: "Top 10 holders",
      status: "unknown", points: 0, maxPoints: 20,
      detail: "Holder data is unavailable (Solscan holders endpoint needs a free API key, or the request failed).",
    });
  }

  // 4. Holder count.
  const holderCount = meta && meta.holder != null ? meta.holder
    : holders && holders.total != null ? holders.total : null;
  if (holderCount !== null) {
    if (holderCount >= 5000) {
      checks.push({
        id: "holders", title: "Holder count",
        status: "pass", points: 15, maxPoints: 15,
        detail: `${fmtNum(holderCount)} holders. A large holder base usually means real usage, not just a few insiders.`,
      });
    } else if (holderCount >= 1000) {
      checks.push({
        id: "holders", title: "Holder count",
        status: "pass", points: 10, maxPoints: 15,
        detail: `${fmtNum(holderCount)} holders. A decent community, still growing.`,
      });
    } else if (holderCount >= 100) {
      checks.push({
        id: "holders", title: "Holder count",
        status: "warn", points: 5, maxPoints: 15,
        detail: `${fmtNum(holderCount)} holders. A small holder base — price can be volatile and thin.`,
      });
    } else {
      checks.push({
        id: "holders", title: "Holder count",
        status: "fail", points: 0, maxPoints: 15,
        detail: `${fmtNum(holderCount)} holders. Very few holders — high risk of manipulation and no exit liquidity.`,
      });
    }
  } else {
    checks.push({
      id: "holders", title: "Holder count",
      status: "unknown", points: 0, maxPoints: 15,
      detail: "Holder count is unavailable from the APIs right now.",
    });
  }

  // 5. Liquidity (largest DEX pair).
  const liq = dexPairs && dexPairs.length ? (dexPairs[0]?.liquidity?.usd ?? null) : null;
  const pairInfo = dexPairs && dexPairs.length
    ? `${dexPairs[0].dexId || "?"} / ${dexPairs[0].pairAddress ? shortAddr(dexPairs[0].pairAddress) : "?"}`
    : null;
  if (liq !== null) {
    if (liq >= 100000) {
      checks.push({
        id: "liquidity", title: "Liquidity (largest pair)",
        status: "pass", points: 15, maxPoints: 15,
        detail: `${fmtUsd(liq)} in the largest pair (${escapeHtml(pairInfo)}). Deep enough to buy/sell normal amounts without huge slippage.`,
      });
    } else if (liq >= 10000) {
      checks.push({
        id: "liquidity", title: "Liquidity (largest pair)",
        status: "pass", points: 10, maxPoints: 15,
        detail: `${fmtUsd(liq)} in the largest pair (${escapeHtml(pairInfo)}). Usable, but big orders will move the price.`,
      });
    } else if (liq >= 1000) {
      checks.push({
        id: "liquidity", title: "Liquidity (largest pair)",
        status: "warn", points: 5, maxPoints: 15,
        detail: `${fmtUsd(liq)} in the largest pair (${escapeHtml(pairInfo)}). Thin liquidity — even small trades can swing the price.`,
      });
    } else {
      checks.push({
        id: "liquidity", title: "Liquidity (largest pair)",
        status: "fail", points: 0, maxPoints: 15,
        detail: `${fmtUsd(liq)} in the largest pair (${escapeHtml(pairInfo)}). Almost no liquidity — you may not be able to sell at all.`,
      });
    }
  } else {
    checks.push({
      id: "liquidity", title: "Liquidity (largest pair)",
      status: "unknown", points: 0, maxPoints: 15,
      detail: "No DEX pair found, or DexScreener failed. If the token has no trading pair, you cannot sell it on a DEX.",
    });
  }

  // 6. 24h trading activity.
  const vol24 = dexPairs && dexPairs.length && dexPairs[0]?.volume?.h24 != null
    ? dexPairs[0].volume.h24
    : gecko && gecko.usd_24h_vol != null ? gecko.usd_24h_vol : null;
  if (vol24 !== null) {
    if (vol24 >= 10000) {
      checks.push({
        id: "volume", title: "24h trading volume",
        status: "pass", points: 10, maxPoints: 10,
        detail: `${fmtUsd(vol24)} traded in the last 24h. The token is actively traded.`,
      });
    } else if (vol24 >= 1000) {
      checks.push({
        id: "volume", title: "24h trading volume",
        status: "warn", points: 5, maxPoints: 10,
        detail: `${fmtUsd(vol24)} traded in the last 24h. Low activity — the market is quiet.`,
      });
    } else {
      checks.push({
        id: "volume", title: "24h trading volume",
        status: "fail", points: 0, maxPoints: 10,
        detail: `${fmtUsd(vol24)} traded in the last 24h. Almost no trading — the market may be dead.`,
      });
    }
  } else {
    checks.push({
      id: "volume", title: "24h trading volume",
      status: "unknown", points: 0, maxPoints: 10,
      detail: "24h volume is unavailable from the APIs right now.",
    });
  }

  // LP-lock status is deliberately NOT scored in v1: no free public API
  // reliably reports it. It is shown as an explicit "check manually" note.
  return checks;
}

function scoreBand(points, maxChecked) {
  if (maxChecked === 0) return { label: "No data", className: "band-unknown" };
  const ratio = points / maxChecked;
  if (ratio >= 0.8) return { label: "Relatively safe — still DYOR", className: "band-good" };
  if (ratio >= 0.5) return { label: "Caution — some risks found", className: "band-warn" };
  if (ratio >= 0.2) return { label: "High risk", className: "band-bad" };
  return { label: "Very high risk / not enough data", className: "band-bad" };
}

/* ------------------------------------------------------------------ */
/* Orchestration                                                       */
/* ------------------------------------------------------------------ */

async function runCheck(address, { forceRefresh = false } = {}) {
  if (!isValidSolanaAddress(address)) {
    showError("That doesn't look like a Solana token address. It should be 32–44 base58 characters (no 0, O, I, or l).");
    return;
  }
  hideError();
  setLoading(true);

  // Fresh cache first (unless the user forced a refresh).
  if (!forceRefresh) {
    const cached = readCache(address);
    if (cached) {
      renderAll(address, cached.data, { fromCache: true, cachedAt: cached.ts });
      setLoading(false);
      return;
    }
  }

  // Reset per-source status, then fetch everything in parallel.
  Object.keys(sourceStatus).forEach((k) => delete sourceStatus[k]);
  renderSources();
  const apiKey = getApiKey();

  const [meta, holdersRaw, markets, dexPairs, gecko, authorities] = await Promise.all([
    fetchSolscan(`/token/meta?address=${encodeURIComponent(address)}`, apiKey),
    fetchSolscan(`/token/holders?address=${encodeURIComponent(address)}&page=1&page_size=40`, apiKey),
    fetchSolscan(`/token/markets?address=${encodeURIComponent(address)}`, apiKey),
    fetchDexScreener(address),
    fetchCoinGecko(address),
    fetchMintAuthorities(address),
  ]);

  // Normalise holders: top-10 share from percentages when present,
  // otherwise from raw amounts vs total supply.
  let holders = null;
  if (holdersRaw) {
    const items = Array.isArray(holdersRaw.data) ? holdersRaw.data : [];
    let top10Pct = null;
    if (items.length && items[0].percentage != null) {
      top10Pct = items.slice(0, 10).reduce((s, it) => s + (Number(it.percentage) || 0), 0);
    } else if (items.length && meta && meta.supply) {
      const supply = Number(meta.supply);
      if (supply > 0) {
        const top10Amt = items.slice(0, 10).reduce((s, it) => s + (Number(it.amount) || 0), 0);
        top10Pct = (top10Amt / supply) * 100;
      }
    }
    holders = { total: holdersRaw.total ?? null, top10Pct, items: items.slice(0, 10) };
  }

  const bundle = { meta, holders, markets, dexPairs, gecko, authorities };
  writeCache(address, bundle);
  renderAll(address, bundle, { fromCache: false });
  setLoading(false);
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

function renderSources() {
  const el = $("sources");
  if (!el) return;
  const names = ["Solscan", "DexScreener", "CoinGecko", "Solana RPC"];
  el.innerHTML = names.map((n) => {
    const s = sourceStatus[n];
    const badge = !s ? "…" : s.state === "ok" ? "✓" : s.state === "skipped" ? "–" : "✕";
    const cls = !s ? "src-pending" : s.state === "ok" ? "src-ok" : s.state === "skipped" ? "src-skip" : "src-err";
    const note = s && s.note ? ` — ${escapeHtml(s.note)}` : "";
    return `<span class="src ${cls}"><b>${escapeHtml(n)}</b> ${badge}${note}</span>`;
  }).join("");
}

function renderAll(address, bundle, { fromCache, cachedAt }) {
  const { meta, holders, markets, dexPairs, gecko, authorities } = bundle;
  const checks = buildChecks(bundle);
  const earned = checks.reduce((s, c) => s + c.points, 0);
  const maxChecked = checks.reduce((s, c) => s + (c.status === "unknown" ? 0 : c.maxPoints), 0);
  const band = scoreBand(earned, maxChecked);

  // Header: token identity. Solscan meta is the primary name source, but
  // it needs an API key — without one, fall back to the name/symbol
  // DexScreener reports for this mint (matched by address, since the
  // token can be either side of a pair) instead of "Unknown token".
  const dexToken =
    dexPairs?.find((p) => p?.baseToken?.address === address)?.baseToken ||
    dexPairs?.find((p) => p?.quoteToken?.address === address)?.quoteToken ||
    dexPairs?.[0]?.baseToken ||
    null;
  const name = meta?.name || dexToken?.name || meta?.symbol || dexToken?.symbol || "Unknown token";
  const symbol = meta?.symbol || dexToken?.symbol || "";
  const price = gecko?.usd ?? dexPairs?.[0]?.priceUsd ?? meta?.price ?? null;
  const priceNum = price != null ? Number(price) : null;
  const change24 = gecko?.usd_24h_change ?? null;
  const mcap = gecko?.usd_market_cap ?? meta?.marketCap ?? null;

  $("tokenName").textContent = name + (symbol && symbol !== name ? ` (${symbol})` : "");
  $("tokenAddr").textContent = address;
  $("tokenPrice").textContent = priceNum !== null ? "$" + priceNum.toPrecision(6) : "—";
  $("tokenChange").textContent = change24 !== null
    ? `${change24 >= 0 ? "▲" : "▼"} ${Math.abs(change24).toFixed(2)}% (24h)`
    : "24h change —";
  $("tokenChange").className = change24 === null ? "" : change24 >= 0 ? "up" : "down";
  $("tokenMcap").textContent = "Market cap: " + fmtUsd(mcap);
  $("tokenHolders").textContent = "Holders: " + fmtNum(
    meta?.holder ?? holders?.total ?? null
  );
  $("tokenSupply").textContent = "Supply: " + fmtNum(
    meta?.supply != null ? Number(meta.supply) : authorities?.supply ?? null
  );

  // Score.
  $("scoreValue").textContent = `${earned} / ${maxChecked}`;
  $("scoreBand").textContent = band.label;
  $("scoreBand").className = "score-band " + band.className;
  $("scoreNote").textContent = maxChecked < 100
    ? `Score is out of ${maxChecked} because ${100 - maxChecked} points of checks had no data. Unknown checks are never counted as safe.`
    : "All 6 checks had data.";

  // Cache badge.
  const cacheEl = $("cacheBadge");
  if (fromCache && cachedAt) {
    const mins = Math.max(0, Math.round((Date.now() - cachedAt) / 60000));
    cacheEl.textContent = `Showing cached data from ${mins} min ago — `;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "link-btn";
    btn.textContent = "Refresh now";
    btn.onclick = () => runCheck(address, { forceRefresh: true });
    cacheEl.appendChild(btn);
    cacheEl.hidden = false;
  } else {
    cacheEl.hidden = true;
    cacheEl.textContent = "";
  }

  // Check cards.
  const statusIcon = { pass: "✓", warn: "!", fail: "✕", unknown: "?" };
  const statusWord = { pass: "Good", warn: "Caution", fail: "Risk", unknown: "No data" };
  $("checks").innerHTML = checks.map((c) => `
    <article class="check check-${c.status}">
      <header>
        <span class="check-icon">${statusIcon[c.status]}</span>
        <h3>${escapeHtml(c.title)}</h3>
        <span class="check-status">${statusWord[c.status]}</span>
        <span class="check-points">${c.status === "unknown" ? "—" : c.points + " / " + c.maxPoints + " pts"}</span>
      </header>
      <p>${c.detail}</p>
    </article>`).join("");

  // Top holders table.
  const topEl = $("topHolders");
  if (holders && holders.items && holders.items.length) {
    topEl.innerHTML = `
      <table>
        <thead><tr><th>#</th><th>Owner</th><th>Share</th><th>Value</th></tr></thead>
        <tbody>${holders.items.map((it, i) => `
          <tr>
            <td>${i + 1}</td>
            <td><code>${escapeHtml(shortAddr(it.owner || it.address || ""))}</code></td>
            <td>${it.percentage != null ? fmtPct(Number(it.percentage)) : "—"}</td>
            <td>${it.value != null ? fmtUsd(Number(it.value)) : "—"}</td>
          </tr>`).join("")}
        </tbody>
      </table>
      <p class="muted">Top ${holders.items.length} holders by balance (Solscan). Pool/DEX accounts often appear at the top — that is normal.</p>`;
  } else {
    topEl.innerHTML = `<p class="muted">Top-holder list is unavailable. Add a free Solscan API key in Settings to enable it.</p>`;
  }

  // LP-lock note (v1 honesty box).
  $("lpNote").innerHTML = `
    <strong>LP lock status: not checked automatically (v1).</strong>
    No free public API reliably reports whether liquidity-pool tokens are
    locked or burned. Before buying any token, verify this yourself:
    check the largest pair on DexScreener
    ${dexPairs && dexPairs.length ? `(<a href="${escapeHtml(dexPairs[0].url || "https://dexscreener.com/solana/" + encodeURIComponent(address))}" target="_blank" rel="noopener">open pair ↗</a>)` : ""} and look for a lock/burn proof. Automated LP-lock checking is planned for v2.`;

  // Markets (pairs) list.
  const mEl = $("markets");
  if (dexPairs && dexPairs.length) {
    mEl.innerHTML = dexPairs.slice(0, 5).map((p) => `
      <div class="pair">
        <b>${escapeHtml(p.dexId || "?")}</b> — ${escapeHtml(p.baseToken?.symbol || "?")}/${escapeHtml(p.quoteToken?.symbol || "?")}
        · Liq ${fmtUsd(p.liquidity?.usd)} · Vol 24h ${fmtUsd(p.volume?.h24)}
        · <a href="${escapeHtml(p.url || "#")}" target="_blank" rel="noopener">DexScreener ↗</a>
      </div>`).join("");
  } else {
    mEl.innerHTML = `<p class="muted">No trading pairs found for this token.</p>`;
  }

  $("results").hidden = false;
  $("results").scrollIntoView({ behavior: "smooth", block: "start" });
}

function showError(msg) {
  const el = $("errorBox");
  el.textContent = msg;
  el.hidden = false;
}

function hideError() {
  $("errorBox").hidden = true;
}

function setLoading(isLoading) {
  $("checkBtn").disabled = isLoading;
  $("checkBtn").textContent = isLoading ? "Checking…" : "Check token";
  $("loading").hidden = !isLoading;
}

/* ------------------------------------------------------------------ */
/* Settings: Solscan API key (localStorage only)                       */
/* ------------------------------------------------------------------ */

function refreshKeyState() {
  const has = !!getApiKey();
  $("keyState").textContent = has
    ? "A Solscan API key is saved in this browser (localStorage). It is only sent to Solscan's API."
    : "No Solscan API key set. Holder data and some checks will be unavailable until you add a free key.";
  $("clearKeyBtn").disabled = !has;
}

function saveKey() {
  const v = $("apiKeyInput").value.trim();
  if (!v) {
    $("keyState").textContent = "Paste your key first, then press Save.";
    return;
  }
  localStorage.setItem(CONFIG.LS_API_KEY, v);
  $("apiKeyInput").value = "";
  refreshKeyState();
}

function clearKey() {
  localStorage.removeItem(CONFIG.LS_API_KEY);
  refreshKeyState();
}

/* ------------------------------------------------------------------ */
/* Wiring                                                              */
/* ------------------------------------------------------------------ */

document.addEventListener("DOMContentLoaded", () => {
  $("checkBtn").addEventListener("click", () => {
    runCheck($("tokenInput").value);
  });
  $("tokenInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") runCheck($("tokenInput").value);
  });
  $("exampleBtn").addEventListener("click", () => {
    $("tokenInput").value = CONFIG.EXAMPLE_TOKEN;
    runCheck(CONFIG.EXAMPLE_TOKEN);
  });
  $("saveKeyBtn").addEventListener("click", saveKey);
  $("clearKeyBtn").addEventListener("click", clearKey);
  $("toggleSettings").addEventListener("click", () => {
    const panel = $("settingsPanel");
    panel.hidden = !panel.hidden;
    $("toggleSettings").textContent = panel.hidden ? "Settings ⚙" : "Settings ⚙ (hide)";
  });
  refreshKeyState();
  renderSources();
});
