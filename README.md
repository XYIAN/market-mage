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
cp .env.example .env.local   # optional: every variable can stay empty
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
| `POLYGON_API_KEY` | Stock quotes (fallback for symbols Finnhub does not return) | https://polygon.io |
| `NEWS_API_KEY` | Business headlines for the ticker | https://newsapi.org |
| `OPENAI_API_KEY` | Daily AI commentary | https://platform.openai.com |
| `OPENAI_MODEL` | Optional model override for the commentary | Default is set in `src/lib/server/insight.ts` |

For one release the server also accepts the old names `NEXT_PUBLIC_FINNHUB_API_KEY`, `NEXT_PUBLIC_POLYGON_API_KEY` and `NEXT_PUBLIC_NEWS_API_KEY` as a fallback, so an existing deployment keeps working until its variables are renamed. They are only read on the server. A key that was ever deployed under one of those names was public and should be revoked at the provider.

Check the terms of each provider before deploying publicly; NewsAPI's free plan, for example, is limited to development use.

## API routes

| Route | Notes |
|---|---|
| `GET /api/market/quotes?symbols=AAPL,MSFT` | 1 to 25 ticker symbols. Cached for 2 minutes per instance and 60 s at the CDN. |
| `GET /api/news` | Cached for 15 minutes. |
| `GET /api/ai-insight` | Today's commentary if one exists, otherwise 404. Never calls OpenAI. |
| `POST /api/ai-insight` | Returns today's commentary, generating it on the first request of the UTC day. |
| `GET /api/crypto/coinbase/products`, `/api/crypto/coinbase/ticker/[productId]`, `/api/crypto/coingecko`, `/api/crypto/binance` | Pass-through proxies for public endpoints. |

### Cost and abuse controls on the AI route

- One commentary per UTC day, shared by everyone. On Netlify it is stored in Netlify Blobs so all function instances share it; elsewhere it is kept in process memory.
- Concurrent requests share one OpenAI call. After three failed attempts in a day an instance stops trying.
- 20 second timeout, no automatic retries.
- A per-IP rate limit (10 requests per 10 minutes).

The rate limits are held in memory per server instance. On serverless hosting they reset on cold starts and are not shared between instances, so they slow a single client down but are not a global limit. The route has no authentication.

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
