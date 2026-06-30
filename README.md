# l.hy.ws — short links

URL shortener on a single Cloudflare Worker + KV. Fully open (no auth), random
6-char codes, click counting, QR codes, and optional link expiry. Page styled
per `DESIGN.md` (Apple Glass / Soft-Futurism).

## Routes

- `GET /` — the shortener page
- `POST /api/shorten` — `{ "url": "...", "expiresInDays": 7 }` → `{ code, shortUrl, expires }`
- `GET /<code>` — 302 redirect (counts a click)
- `GET /<code>+` — stats page (clicks, destination, created, expires)

## Setup

Requires Node ≥ 22.

```bash
npm install
npx wrangler login                 # once, to authenticate
npm run kv:create                  # creates LINKS namespace (prod + preview)
```

Copy the two ids printed by `kv:create` into `wrangler.jsonc`
(`id` and `preview_id`).

## Develop

```bash
npm run dev        # http://localhost:8787  (local simulated KV)
```

## Deploy

`hy.ws` must be a zone on your Cloudflare account (the `routes` entry binds
`l.hy.ws` as a custom domain).

```bash
npm run deploy
```

## Notes

- Click counts use KV (last-write-wins, ~1 write/s per key) — fine for personal
  scale. Swap to a Durable Object / Analytics Engine if traffic grows.
- Expiry uses KV's native TTL when ≥ 60s out, plus a logical check at read time.
- QR codes render client-side from a pinned CDN script; if it's blocked the
  short link still works (QR is just hidden).
