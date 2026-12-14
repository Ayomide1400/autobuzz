# Auto Buzz Trader

A personal, multi-page trading dashboard that watches [Stocktwits' trending
symbols](https://api.stocktwits.com/api/2/trending/symbols.json) and automatically
places **paper** trades on Alpaca based on one explainable, tunable rule set:
"Buzz Momentum v2."

This is a single-user dashboard wired to one personal Alpaca account. Viewing is
public; anything that changes state (manual trades, pause/resume, settings,
watchlist) requires the `ADMIN_KEY`. It is **not** intended to run against a
live/real-money account.

> ⚠️ **Paper trading only.** The base URL is hard-pinned to
> `https://paper-api.alpaca.markets`. Do not point this at a live Alpaca account.

## The strategy (v2, since 2026-12-14)

Trending on Stocktwits only gets a stock onto the shortlist. It must pass every
check below before the bot buys.

| | |
|---|---|
| **Entry** | Up 2%–15% on the day (no chasing bigger moves), trading above today's VWAP, on ≥2x its normal volume for this time of day, priced $5+, liquid enough (avg daily $ volume floor) |
| **Excluded** | Leveraged, inverse and volatility funds (UVXY, NVDL, SOXL…), crypto tickers, anything reporting earnings within 2 days, the first 15 and last 30 minutes of the session |
| **Ranking** | Qualifying candidates are taken in order of relative volume (unusual volume is the strongest sign the buzz is real money) |
| **Sizing** | Risk-based: shares = (0.5% of equity) ÷ (distance to stop), capped at 10% of equity per position. Up to 6 positions, at most 2 per sector (Finnhub industry) |
| **Stop** | 1.5x the stock's average true range (ATR-14), clamped to 3%–12%. Placed as a GTC order attached at entry, so it rests at the broker overnight |
| **Profit** | At +1R (gain equal to the amount risked) sell half and replace the stop with a trailing stop that trails by 1R, which starts at breakeven |
| **Time / momentum exits** | Close if no +1R after 3 trading days; close the trailing half after 10; close early if it drops off trending *and* falls below VWAP |
| **Market safety** | No new buys if SPY is below its 20-day average, SPY is down ≥1.5% on the day, VIXY is ≥15% above its 20-day average, or the account is down ≥1.5% on the day |

Every number above is a runtime setting (`/settings` in the app, backed by
`state/strategy-config.json`). The pure decision logic lives in
`api/_lib/strategy.js`.

**v1 (Sept 3 – Dec 12, 2026)** was $35 per trade with a fixed +10%/−5% bracket and a
sell whenever a symbol left the trending list. Result: 242 closed trades, 34% win
rate, −$53.51 (−$0.22 per trade). Those trades stay in the log tagged `v1` and are reported separately
from v2 on the dashboard.

## How it works

- **Scheduling.** An external scheduler (cron-job.org) POSTs to
  `/api/cron/trade-cycle` every 5 minutes on weekdays with `Authorization: Bearer
  $CRON_SECRET`. The GitHub Actions workflow is kept as a backup only: from Sept to Dec
  2026 GitHub fired it about once a day at random hours instead of every 15 minutes.
- **Market-hours guard.** Each cycle asks Alpaca's clock first and does nothing while
  the market is closed, so a late or stray trigger can't place an order.
- **Every cycle:** equity snapshot → reconcile positions that closed at the broker
  (stop / trailing stop fills, logged at the real fill price) → manage open positions
  (partial exit, time stop, momentum exit, re-attach any missing stop) → market-wide
  gates → screen trending candidates → buy.
- **Dry run.** `POST /api/cron/trade-cycle?dryRun=1` with the `x-admin-key` header
  runs the full evaluation without placing orders and returns every decision with a
  plain-language reason ("volume only 1.2x normal", "would buy 208 sh, stop $27.60").
- **Market data** uses Alpaca's IEX feed (what this account is entitled to, about 2%
  of US volume). Volume rules are ratios against the same feed, so they stay accurate.
- **Ownership.** Orders are tagged with a `buzz-` `client_order_id`, and the trade log
  records each open buy, so only positions this bot opened are managed. Manual
  positions in the same account are left alone.
- **Trade log.** Every event in `state/trade-log.json` records its strategy version,
  the buy it closes (`matchedBuyId`), and for v2 buys the stop, risk per share, ATR,
  relative volume and sector. Partial exits are `partial: true` sells; win rate and
  "avg result per trade" group a buy with all of its sells.
- No separate database: `state/*.json` files in this repo, read/written via the
  GitHub Contents API, so every state change is also a small timestamped commit.

## The product

- **Dashboard** — account stats, the strategy as a structured card, trending list
  with a 0–100 confidence score (momentum + liquidity + buzz), open positions, and a
  benchmark chart (this strategy's real P/L vs. the same dollars in the S&P 500,
  aligned by calendar date).
- **Stock Detail** (`/stock/:symbol`) — 90-day price chart, news, a manual buy/sell
  form (capped $200, bypasses the strategy entirely), and that symbol's trade
  history.
- **Watchlist** — a personal symbol list separate from the algorithmic trending
  list (validated against real price data before adding), plus an earnings
  calendar scoped to symbols actually held or watched.
- **Market** — market-wide gainers/losers, combined news (Alpaca + Finnhub, a wider
  range including real-world stories, not just company press releases), and a
  performance heatmap (indices + holdings + watchlist).
- **Settings** — every strategy threshold as a slider.
- **History** — full trade log and a portfolio allocation chart.
- A live scrolling ticker (indices + current holdings) and a Market Open/Closed
  badge appear in the header on every page.

## Stack

- **Frontend:** React + Vite + React Router, deployed on Vercel.
- **Backend:** Vercel serverless functions under `/api` — all credentials stay
  server-side, never shipped to the browser. Capped at **12 functions total**
  (Vercel Hobby plan limit) — related lookups (search, market movers, the ticker
  feed) are folded into existing routes via query params rather than one file per
  feature.
- **Data sources:** Stocktwits public trending endpoint (no key), Alpaca paper
  trading + market data API, Finnhub (general news + earnings calendar — its
  economic/macro calendar is a separate paid product, confirmed by testing, not
  used here).

## Local development

```bash
npm install
cp .env.example .env.local   # fill in real values — this file is gitignored
npm run dev
```

`.env.local` needs:

| Variable | Purpose |
|---|---|
| `ALPACA_API_KEY_ID` / `ALPACA_API_SECRET_KEY` | Paper trading credentials |
| `ALPACA_BASE_URL` | Always `https://paper-api.alpaca.markets` |
| `CRON_SECRET` | Shared secret the GitHub Actions workflow sends as `Authorization: Bearer …`; the trade-cycle endpoint rejects any request without it |
| `GITHUB_TOKEN` | Token with `repo` scope, used to read/write the `state/*.json` files |
| `GITHUB_REPO` | `Ayomide1400/auto-buzz-trader` |
| `FINNHUB_API_KEY` | Free-tier key for general news + earnings calendar |
| `NTFY_TOPIC` | Optional — push notifications on every trade via [ntfy.sh](https://ntfy.sh), no signup required |

Note: `vercel env pull` returns `[SENSITIVE]` placeholders for any env var marked
Sensitive-type — that's deliberate on Vercel's part (write-only secrets), not a bug.
Verify behavior against the live deployment instead of relying on a local pull.

## Deployment

- Vercel hosts the app and serverless functions. `vercel.json` has the SPA rewrite and
  gives the trade cycle up to 60 seconds.
- Vercel env vars: `ALPACA_API_KEY_ID`, `ALPACA_API_SECRET_KEY`, `CRON_SECRET`,
  `ADMIN_KEY`, `GITHUB_TOKEN`, `GITHUB_REPO`, `FINNHUB_API_KEY`, optional `NTFY_TOPIC`
  and `ALPACA_DATA_FEED` (defaults to `iex`).
- Primary trigger: a cron-job.org job, every 5 minutes Mon–Fri 9:00–16:30 ET,
  `POST https://auto-buzz-trader.vercel.app/api/cron/trade-cycle` with header
  `Authorization: Bearer <CRON_SECRET>`.
- Backup trigger: the GitHub Actions workflow, with `CRON_SECRET` set as a repo secret.

## Known limitations

- **Unproven.** v2 starts with no track record. Judge it on "avg result per trade" and
  the S&P comparison after a few weeks of paper trading, not on any single day.
- **Event days.** There is no Fed-meeting / CPI calendar (Finnhub's macro calendar is
  paid). The SPY and VIXY checks catch the market's reaction, not the event itself.
- **Slippage.** Stops are stop-market orders. A gap or fast move can fill below the
  stop price.
- **IEX data.** Prices, VWAP and ATR come from the IEX feed. They track the full market
  closely for liquid stocks but can be noisier on thin ones (hence the liquidity floor).
- One historical v1 trade (BTDR, ~$25) closed on the account without its exit being
  logged; the money is reflected in equity.
- Runs only during regular US market hours.

## Safety notes

- Credentials never touch the client bundle; every Alpaca/Finnhub call happens inside
  a serverless function.
- Write endpoints (`/api/trade`, `/api/trading-status`, `/api/config`,
  `/api/watchlist`) require the `x-admin-key` header matching `ADMIN_KEY`, and refuse
  all writes if it isn't configured. The dashboard asks for the key once per browser.
- The trade-cycle endpoint requires `CRON_SECRET` (dry runs also accept the admin key).
- The pause toggle (`state/trading-status.json`) takes effect immediately and is
  checked first thing in every live cycle.
- Every position carries a resting GTC stop at the broker, so it stays protected
  between runs and overnight.
- A manual trade option exists on every stock's page, capped at $200.
- A permanent risk disclosure lives in the app itself (Dashboard).
