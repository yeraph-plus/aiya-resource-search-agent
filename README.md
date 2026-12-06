# Resource Search Agent

A self-hosted, AI-assisted resource search agent. Describe what you are looking for in natural language; the app extracts the intent, picks a small set of matching sources per round, queries them through a private SearXNG instance, and returns candidate cards with original links. Rounds advance on demand ("continue" queries the next batch of sources). Conversation history lives only in the browser (IndexedDB); the server persists settings, source bindings and usage metadata in SQLite.

Key properties:

- **Round-based search** — hard capability filtering first, then human-maintained quality scores pick which sources to query (1–5 per round, default 3, concurrency 2). Failed sources are only retried on explicit "retry"; follow-up questions about existing cards do not trigger new searches.
- **Source registry owned by the app** — every source is a declarative recipe (SearXNG builtin engine or XPath definition) stored in SQLite, verified by a controlled probe (results must come from the allow-listed domains) before it can be enabled. Ratings, notes, enable/disable state and audit history are managed in `/admin/`.
- **Optional CF Worker relay** — sources blocked by WAFs can be routed through a small Cloudflare Worker (`rsa-edge`, separate repo) that relays signed, host-bound search requests. Optional main-site integration is hidden unless enabled at deploy time.
- **Single-binary simplicity** — zero runtime npm dependencies, multi-stage Docker image, SQLite storage, one app instance per deployment (SQLite is not a shared ledger; do not scale the app service).

## Deployment (Docker Compose)

Requirements: Docker + Compose v2 on a host that can reach `ghcr.io`.

1. Clone this repo and edit the three placeholder values at the top of `compose.yaml`:
   - `PUBLIC_ORIGIN` — your public URL (drives Host/Origin validation and Secure cookies);
   - `APP_MASTER_KEY` — run `openssl rand -hex 32`. It encrypts API keys stored in SQLite; **losing it means stored keys can never be decrypted**, so back it up together with the data volume. If unset, the app generates `master.key` inside the data volume on first boot.
   - `ADMIN_INITIAL_PASSWORD` — used only to initialize the administrator on first boot; change it in `/admin/` afterwards.
2. Start the stack (app + SearXNG, two containers, one compose file):
   ```
   docker compose up -d
   ```
   The app listens on `127.0.0.1:8798` only — put an HTTPS reverse proxy in front (examples in [docs/18](docs/18-deployment.md)). SearXNG stays on the compose-internal network.
3. Optionally restore the shipped source snapshot (163 source bindings incl. recipes, probe verification and relay flags; no secrets):
   ```
   docker compose exec app node scripts/sources.ts import sources/runtime-export.json
   ```
4. Open `/admin/`, sign in with the initial password, fill in the model API key and search settings, change the password, then on the "Sources" page write the managed engine block to `settings.yml` and run `docker compose restart searxng`.

### Environment variables

| Variable | Purpose |
| --- | --- |
| `PUBLIC_ORIGIN` | Public URL; allow-lists Host/Origin, enables Secure cookies |
| `APP_MASTER_KEY` / `APP_MASTER_KEY_FILE` | Inline hex master key, or file path (compose secrets); precedence file > inline > auto-generated `data/master.key` |
| `ADMIN_INITIAL_PASSWORD` / `ADMIN_INITIAL_PASSWORD_FILE` | First-boot administrator password (inline or file) |
| `ADMIN_INITIAL_USERNAME` | Administrator login name (default `admin`) |
| `SEARXNG_BASE_URL` | SearXNG endpoint the app queries (default `http://searxng:8080/`) |
| `SEARXNG_CONFIG_FILE` | Path of the settings.yml the app owns and writes the managed engine block into (must be mounted into both containers) |
| `MODEL_PRESET` / `MODEL_ENDPOINT` / `MODEL_NAME` / `MODEL_API_KEY` / `MODEL_ACCOUNT_ID` | Optional first-boot model seed; daily configuration lives in `/admin/` |
| `SITE_INTEGRATION_ENABLED` / `SITE_SESSION_COOKIE` | Optional main-site association, fully hidden unless enabled (default off) |
| `CF_PROXY_HOST` / `CF_PROXY_KEY` | CF Worker relay hostname and shared key; required only when a source uses the `proxy=cf` relay |
| `APP_REPORTS_DIR`, `SEARCH_AGENT_PORT`, `APP_HOST`, `APP_SECURE_COOKIES` | Reports dir (default `/app/data/reports`), port (default 8798), bind address, force-Secure-cookies |

See [.env.example](.env.example) for the full list with comments.

### CF Worker relay

The relay lives in its own repository (`rsa-edge`, deployed with `wrangler deploy`). Set `CF_PROXY_HOST` (worker hostname; `*.workers.dev` is unreachable from mainland China — bind a custom domain there) and `CF_PROXY_KEY` (same value as the worker's `PROXY_KEY` secret). Recipe generation fails closed if relay-bound sources exist but these are unset.

### Operations

- **Health**: `GET /health/live` (process up), `GET /health/ready` (503 `needs_config` until configured).
- **Upgrade**: `git pull` → `docker compose pull app` → `docker compose up -d`. SQLite migrations run automatically on startup (additive only).
- **Backup**: the data volume, the master key value, and an admin `sources:export` — see [docs/18](docs/18-deployment.md) for the exact commands and restore procedure.
- **Admin reset**: `docker compose run --rm app node scripts/admin-reset.ts --username admin --password-stdin`.

## Development

Node ≥ 24.12. The server has zero third-party runtime dependencies; the frontend is React 19 + Vite + Tailwind 4 + shadcn/ui with TypeScript type checking.

```
npm install
npm run build        # build the frontend into web/dist
npm run dev          # run the app on http://127.0.0.1:8798 (needs SearXNG: see below)
npm run check        # typecheck + tests + JSON/link verification
npm run dev:web      # frontend dev server on 5173 (proxies the API)
```

For a local SearXNG, run the bundled stack from `compose.yaml` and uncomment its loopback port block (`127.0.0.1:8797:8080`), or point `SEARXNG_BASE_URL` in `.env` at any reachable instance.

Useful source-registry commands: `npm run sources:list|build|check|probe|export|import` (see the admin page or [docs/16](docs/16-source-maintenance.md)).

## Repository layout

| Path | Contents |
| --- | --- |
| `src/` | Node server (zero runtime deps), SQLite store, round orchestration, source registry, SearXNG settings generator |
| `web/` | React frontend |
| `scripts/` | CLI: doctor, probes, source registry, admin reset, eval harness |
| `sources/` | Read-only reference catalog and shipped runtime snapshot (`runtime-export.json`) |
| `tests/`, `eval/` | Offline test suite and evaluation harness (reports land in ignored `eval/runs/`) |
| `docs/` | Design contracts and evidence records (Chinese) |

## Documentation

| Doc | Contents |
| --- | --- |
| [docs/18-deployment.md](docs/18-deployment.md) | Deployment: image build (GitHub Actions → GHCR), first boot, reverse proxy, upgrade/rollback, backup & restore |
| [docs/CHANGELOG.md](docs/CHANGELOG.md) | Milestones and decided trade-offs |
| [docs/03-architecture.md](docs/03-architecture.md) | Architecture: app ↔ model ↔ SearXNG division of labor, main-site association semantics |
| [docs/16-source-maintenance.md](docs/16-source-maintenance.md) | Source registry contract: recipes, probe gate, managed settings.yml |
| [docs/14-source-ranking.md](docs/14-source-ranking.md) | Five-dimension source scoring and ordering rules |
| [docs/17-frontend-stack.md](docs/17-frontend-stack.md) | Frontend stack choices and dependency list |
| [docs/04-routing.md](docs/04-routing.md) | Intent tags, source capability filtering, round rules (history) |
| [docs/22-cf-worker-proxy.md](docs/22-cf-worker-proxy.md) | CF Worker relay contract and implementation record |
| [docs/13-source-catalog.md](docs/13-source-catalog.md) | Merged candidate catalog (155 sites) provenance |
