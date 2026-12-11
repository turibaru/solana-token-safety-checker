/* Solana Token Safety Checker — configuration.
 * No secrets in this file. The optional Solscan API key is entered by the
 * user in the app's Settings panel and stored only in their browser
 * (localStorage). It is never written into this file or sent anywhere
 * except to Solscan's own API.
 */
const CONFIG = {
  // Solscan Pro API v2 (https://pro-api.solscan.io).
  // Free "Level 1" key: lower rate limit, core endpoints. Get one at
  // https://pro-api.solscan.io (sign up -> dashboard -> create key).
  // Auth header: `token: <api-key>`. Endpoints used by this app:
  //   GET /v2.0/token/meta?address=<mint>
  //   GET /v2.0/token/holders?address=<mint>&page=1&page_size=40
  //   GET /v2.0/token/markets?address=<mint>
  SOLSCAN_BASE: "https://pro-api.solscan.io/v2.0",

  // DexScreener — free, no key. Pairs, liquidity, price, 24h volume.
  // GET https://api.dexscreener.com/latest/dex/tokens/<mint>
  DEXSCREENER_BASE: "https://api.dexscreener.com/latest/dex/tokens",

  // CoinGecko — free, no key (rate-limited). Price, market cap, 24h volume.
  // GET https://api.coingecko.com/api/v3/simple/token_price/solana
  COINGECKO_BASE: "https://api.coingecko.com/api/v3/simple/token_price/solana",

  // Solana JSON-RPC (public, no key) — mint/freeze authority lookup.
  // Primary is the official endpoint; publicnode is the fallback if the
  // primary is slow or rate-limited (both returned identical data in tests).
  SOLANA_RPC: "https://api.mainnet-beta.solana.com",
  SOLANA_RPC_FALLBACK: "https://solana-rpc.publicnode.com",

  // Per-request timeout (ms) and cache lifetime (ms).
  FETCH_TIMEOUT_MS: 15000,
  CACHE_TTL_MS: 5 * 60 * 1000, // 5 minutes

  // Example token: USDC on Solana (well-known mint).
  EXAMPLE_TOKEN: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  EXAMPLE_LABEL: "USDC",

  // localStorage keys (browser-only, never leave the user's machine).
  LS_API_KEY: "stsc_solscan_key",
  LS_CACHE_PREFIX: "stsc_cache_",
};
