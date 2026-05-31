# TradeQuote AI

Voice-friendly quoting for contractors. Drop in a job description, get a clean professional quote back with line items, totals, scope, exclusions, and timeline.

App #2 on the Shultz Enterprises 12-app roadmap (gated on IronEdit's first paying customer; this is the foundational build).

## Stack
- Node.js + Express (no framework on the front-end — plain HTML/CSS for speed)
- Anthropic Claude Sonnet 4.6 via `@anthropic-ai/sdk`
- Reads `ANTHROPIC_API_KEY` from a shared `.env` so the key isn't duplicated

## Endpoints

| Method | Path     | Purpose                                        |
|--------|----------|------------------------------------------------|
| GET    | `/`      | Web UI                                         |
| GET    | `/health`| `{ ok, app, version, uptime }`                 |
| POST   | `/quote` | Body: `{ job_description, client_name?, address?, timeline?, region? }` → returns `{ ok, quote }` |

`quote` shape: see the system prompt in `server.js` — `job_title`, `scope_of_work`, `exclusions`, `line_items` (each with category/qty/unit/unit_price_usd/subtotal_usd), `subtotal_usd`, `tax_pct`, `tax_usd`, `total_usd`, `estimated_timeline`, `validity_days`, `notes_to_client`, `assumptions`.

## Running locally

```bash
npm install
cp .env.example .env   # then set ANTHROPIC_API_KEY
node server.js
```

Defaults to port `4001`. Override with `TRADEQUOTE_PORT` or `PORT`.

## Deploy (PM2)

```bash
pm2 start server.js --name tradequote-ai
pm2 save
```

The shipped instance binds to `0.0.0.0` so it is reachable on the public IP.

## License
MIT — see [LICENSE](./LICENSE).
