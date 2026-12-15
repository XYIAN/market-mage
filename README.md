# Market-Mage

A stock and crypto dashboard built with Next.js and PrimeReact: configurable dashboards, a watchlist, crypto prices, a news ticker and a once-a-day AI market commentary.

![Version](https://img.shields.io/badge/version-2.0.0-blue) ![Next.js](https://img.shields.io/badge/Next.js-16.5-black) ![React](https://img.shields.io/badge/React-19.3-61dafb) ![TypeScript](https://img.shields.io/badge/TypeScript-6.0-blue) ![PrimeReact](https://img.shields.io/badge/PrimeReact-10.9.9-purple)

**Live demo:** https://market-mage.netlify.app

![Home page](docs/screenshots/home.jpg)

> **Not financial advice.** Market-Mage is a personal project for learning and demonstration. Nothing it shows, including the AI commentary, is investment advice. Some of what it shows is sample data (see below). Do your own research before making any investment decision.

## What it does

| Area | Where | Data |
|---|---|---|
| Stock dashboard | `/market` | Quotes from Finnhub, then Polygon, through `/api/market/quotes`. Needs a key. |
| Crypto dashboard | `/crypto` | Coinbase and CoinGecko public APIs through `/api/crypto/*`. No key needed. |
| News ticker | every page | NewsAPI business headlines through `/api/news`. Needs a key; sample headlines otherwise. |
| AI Oracle | `/market` dashboard | One commentary per day from OpenAI through `/api/ai-insight`. Needs a key. |
| News pages | `/news`, `/crypto/news` | Mostly sample content today (see "Known limits"). |

Dashboards, watchlists, notes and the cookie choice are stored in the browser's `localStorage`. There are no accounts and no database.

### Known limits

This list is here so nobody mistakes sample content for live data:

- Without provider keys, the stock dashboard has no quotes and the ticker shows sample headlines.
- "Popular Insights", "Market Sentiment" and the crypto news cards are hard-coded sample content.
- The crypto dashboard's "AI Oracle" shows canned sentences, not model output.
- The "market cap" shown for stocks is price × volume, not real market capitalisation.
- The Binance source fails from US-hosted servers.

These are tracked in the repository's issues.

## Getting started

Requires Node 24 or newer (the project is developed and built on Node 26; see `.nvmrc`).

```bash
git clone https://github.com/XYIAN/market-mage.git
cd market-mage
npm ci
cp .env.example .env.local   # optional: every variable can stay empty (set INSIGHT_STORE=memory to try the AI route)
npm run dev                  # http://localhost:3000
```

The app runs with no keys at all: the crypto dashboard works, and the features that need a key fall back to sample data or show a "not configured" message.

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Development server (Turbopack) |
| `npm run build` | Production build |
| `npm start` | Serve the production build |
| `npm run lint` | ESLint 10 (flat config) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest (no network access needed) |

## Configuration

All variables are optional and **server-only**. Put them in `.env.local` for local work or in the host's environment settings. Do not prefix any of them with `NEXT_PUBLIC_`: that would embed the value in the JavaScript sent to browsers.

| Variable | Used for | Where to get it |
|---|---|---|
| `FINNHUB_API_KEY` | Stock quotes (first choice) | https://finnhub.io |
| `POLYGON_API_KEY` | Stock quotes (used when a Finnhub call fails, or when there is no Finnhub key) | https://polygon.io |
| `NEWS_API_KEY` | Business headlines for the ticker | https://newsapi.org |
| `OPENAI_API_KEY` | Daily AI commentary | https://platform.openai.com |
| `OPENAI_MODEL` | Optional model override for the commentary | Default is set in `src/lib/server/insight.ts` |
| `OPENAI_REASONING_EFFORT` | Optional. `none`, `minimal`, `low` (default), `medium` or `high`; `off` sends no reasoning setting | Use `off` for a model that rejects the parameter |
| `INSIGHT_STORE` | **Local development only.** Set to `memory` to let the AI route keep its daily insight in the memory of the one local process. Without it, and without Netlify Blobs, the AI route answers 503 | Never set it on serverless hosting |

For one release the server also accepts the old names `NEXT_PUBLIC_FINNHUB_API_KEY`, `NEXT_PUBLIC_POLYGON_API_KEY` and `NEXT_PUBLIC_NEWS_API_KEY` as a fallback, so an existing deployment keeps working until its variables are renamed. They are only read on the server. A key that was ever deployed under one of those names was public and should be revoked at the provider.

Check the terms of each provider before deploying publicly; NewsAPI's free plan, for example, is limited to development use.

## API routes

| Route | Notes |
|---|---|
| `GET /api/market/quotes?symbols=AAPL,MSFT` | 1 to 10 ticker symbols. Quotes are cached for 2 minutes per instance and 60 s in the browser (not at the CDN); unknown symbols are remembered for 5 minutes and failed lookups for 2; each provider is limited to 30 calls a minute per instance and paused after a 429. |
| `GET /api/news` | Cached for 15 minutes. After a failed upstream call NewsAPI is not asked again for 2 to 15 minutes. |
| `GET /api/ai-insight` | Today's commentary if one exists, otherwise 404. Never calls OpenAI. |
| `POST /api/ai-insight` | Returns today's commentary, generating it on the first request of the UTC day. |
| `GET /api/crypto/coinbase/products`, `/api/crypto/coinbase/ticker/[productId]`, `/api/crypto/coingecko`, `/api/crypto/binance` | Pass-through proxies for public endpoints. |

### Cost and abuse controls on the AI route

- **One commentary per UTC day for the whole site.** On Netlify the commentary and the day's generation attempts are kept in Netlify Blobs, shared by all function instances. An instance may call OpenAI only after it has written the next attempt record with a create-only write **and read its own record back** (each record carries a random value). The write's own result is not trusted, so a store that refuses writes leads to no calls.
- **At most 3 OpenAI calls per UTC day**, and 1 when the first succeeds. A further attempt opens only when the previous one failed or was abandoned (no result after 90 seconds). One instance never starts more than 3 a day whatever the store says. Edge case: an attempt claimed just before midnight UTC runs into the next day, which has its own 3, so a calendar day can see 4.
- **The store fails closed.** If Blobs cannot be read (with strong consistency) or written within 2 seconds, the route answers 503 and does not call OpenAI: with the store down there are 0 generations.
- Concurrent requests on one instance share one attempt. 15 second timeout (Netlify stops a function after 30), no automatic retries. A response that is not complete is discarded.
- A per-address rate limit (10 requests per 10 minutes) in front of every store read and every generation, keyed on the address Netlify reports. A client-sent `X-Forwarded-For` is ignored; without Netlify's header all callers share one allowance. An insight the instance already holds in memory is served before the limit, since that costs nothing.

The rate limit, like the limits on the quotes and news routes, is held in memory per server instance. On serverless hosting it resets on cold starts and is not shared between instances, so it slows a single client down but is not a global limit. The bound on OpenAI cost is the store, not the rate limit. The route has no authentication.

Without a Blobs environment the AI route answers 503. For local development set `INSIGHT_STORE=memory` in `.env.local`: the same rules then run in the memory of the one process.

## Tech stack

- Next.js 16.5 (App Router, Turbopack), React 19.3, TypeScript 6.0
- PrimeReact 10.9.9, PrimeIcons 7.0.0 and PrimeFlex 3.3.1 (pinned: the last MIT-licensed releases of PrimeReact and PrimeIcons), plus Tailwind CSS 4 utilities
- Chart.js with react-chartjs-2
- OpenAI Node SDK 7 (Responses API), zod 4 for validating provider and model responses
- Vitest 5, ESLint 10, GitHub Actions (lint, typecheck, test, build, and a check that no key value reaches the client bundle), Dependabot
- Hosted on Netlify (Node 26, `netlify.toml`)

## Project layout

```
src/app            pages and route handlers (src/app/api)
src/components     UI components by area
src/hooks          client data hooks
src/lib/server     server-only code: provider keys, quotes, news, AI insight, rate limit
src/services       client-side data services (call this app's own API routes)
src/utils          storage, cache, date and API helpers
tests              Vitest suites for services, server modules and route handlers
```

## Author

Kyle Dilbeck ([XYIAN](https://github.com/XYIAN))

## License

[MIT](LICENSE)
