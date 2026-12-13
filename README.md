# 🛡️ Solana Token Safety Checker — DYOR Dashboard

> Paste a Solana token address and get a **plain-language safety check**:
> holders, top-holder concentration, mint/freeze authority, liquidity &
> LP status, price/volume. Built for the **Superteam Vietnam Winter
> Challenge** (Race Updates bounty).

**Live demo:** https://turibaru.github.io/solana-token-safety-checker/
(or open `index.html` locally — no build step).

> ⚠️ **Not investment advice.** The tool shows on-chain facts and simple
> heuristics. A high score means “fewer red flags found”, not “safe to
> buy”. Always verify the biggest risks yourself — especially LP-lock
> status, which no free API checks reliably yet (see “Honest limits”).

---

## How it works

1. You paste a Solana token (mint) address.
2. The app queries up to **4 independent public sources in parallel**:
   | Source | What it provides | Key needed? |
   |---|---|---|
   | [Solscan Pro API v2](https://pro-api.solscan.io) | Token meta, top holders, markets | Yes — **free** key |
   | [DexScreener](https://dexscreener.com) | Trading pairs, liquidity, price, 24h volume | No |
   | [CoinGecko](https://www.coingecko.com/en/api) | Price, market cap, 24h volume/change | No |
   | Solana JSON-RPC (`api.mainnet-beta.solana.com`) | Mint authority & freeze authority (read straight from chain) | No |
3. It turns the data into **6 plain-language checks** + a simple score.
4. Results are cached per token for 5 minutes; every failure is explained
   instead of hidden.

### The 6 checks (100 points total)

| Check | Points | What “good” looks like |
|---|---|---|
| Mint authority | 25 | Renounced (null) — nobody can print new tokens |
| Freeze authority | 15 | Renounced (null) — nobody can freeze your tokens |
| Top 10 holders | 20 | Own < 20% of supply |
| Holder count | 15 | 5,000+ holders |
| Liquidity (largest pair) | 15 | $100K+ in the biggest DEX pair |
| 24h trading volume | 10 | $10K+ traded in 24h |

Score bands: **≥80%** relatively safe (still DYOR) · **50–79%** caution ·
**20–49%** high risk · **<20%** very high risk. Checks with no data are
never counted as safe — the score is shown out of the points that could
actually be checked.

### Honest limits (v1)

- **LP-lock status is NOT checked automatically.** No free public API
  reports it reliably. The app says so explicitly and links the largest
  pair on DexScreener so you can verify the lock/burn proof yourself.
  Automated LP-lock checking is the top v2 item.
- Solscan holder data needs a free API key (see below). Without it, the
  holder checks show “No data”.
- Free-tier APIs are rate-limited. The app handles HTTP 429 with a
  friendly “wait and retry” message and caches results for 5 minutes.

---

## Run it locally

No build step, no dependencies. Any static server works:

```bash
# From this folder:
python3 -m http.server 8000
# then open http://localhost:8000
```

Or just open `index.html` directly in a browser (note: some browsers
restrict `fetch` from `file://` pages — a local server is recommended).

## Get a free Solscan API key

1. Go to <https://pro-api.solscan.io> and sign up (free).
2. Dashboard → create an API key (free “Level 1” tier: core endpoints,
   lower rate limit — enough for this app).
3. In the app, open **Settings ⚙**, paste the key, press **Save key**.

The key is stored **only in your browser (localStorage)** and is sent
only to Solscan's own API. This app has no server — there is nowhere
else for it to go. Use **Remove key** in Settings to delete it.

---

## Features

### v1 (this starter — target 28 Dec 2026)
- [x] Token address input with validation + USDC example
- [x] 6 safety checks with plain-language explanations
- [x] Simple score (0–100) with bands
- [x] Top-10 holders table
- [x] Trading pairs list (DexScreener)
- [x] Mint/freeze authority from Solana RPC
- [x] Price / market cap / 24h volume (CoinGecko + DexScreener)
- [x] 5-minute cache + “refresh” button
- [x] Per-source status + friendly errors (timeout, 429, bad key, not found)
- [x] API-key settings (localStorage only, no key in code)
- [ ] Verify against 3–5 real tokens (safe + risky) and fix field mismatches
- [ ] Deploy live demo (GitHub Pages) + link in repo About section
- [ ] Polish mobile layout after real-device test

### v2 (planned, after Winter Challenge video #1)
- [ ] Automated LP-lock / LP-burn check (pool token account analysis)
- [ ] Rug-pattern flags: recent mint-authority change, single-owner concentration, honeypot-style transfer blocks
- [ ] Holder history chart (holders over time, Solscan historical data)
- [ ] Shareable result link (`?token=<address>`)
- [ ] Indonesian (Bahasa Indonesia) UI toggle
- [ ] PWA / installable + offline cache of last check

---

## 2-minute demo script (for the Winter Challenge video)

1. **0:00–0:15 — the problem:** “I kept seeing new Solana tokens and had no fast way to tell if one was risky, so I built this.”
2. **0:15–0:45 — paste a token:** open the app, paste the USDC address (example button), press *Check token*.
3. **0:45–1:20 — walk the score:** point at the score, then one green check (USDC scores well on liquidity and holder count) and one honest yellow check — USDC's mint/freeze authorities are still active because Circle manages it, which is normal for a regulated stablecoin.
4. **1:20–1:50 — the honest part:** show the LP-lock note (“v1 doesn't auto-check this yet — here's how I verify it manually”).
5. **1:50–2:00 — what's next:** “v2 adds automated LP-lock checks. Repo link in the description.”

---

## Project structure

```
.
├── index.html      # UI: input, settings, results, score, cards
├── styles.css      # Styling (mobile-first, dark theme)
├── config.js       # API base URLs, timeouts, example token (no secrets)
├── app.js          # All logic: fetch, cache, checks, scoring, rendering
├── .env.example    # Placeholder only — never put a real key here
└── README.md
```

## Contributing

Issues and PRs are welcome. Please don’t commit secrets — see
`.env.example` and run a secret scan before pushing.

## License

MIT. Data provided by Solscan, DexScreener, CoinGecko, and Solana RPC.
