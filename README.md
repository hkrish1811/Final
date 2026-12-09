# AegisGrid — AI-Powered Emergency Relief & Supply Chain Orchestrator

**AegisGrid** is a disaster-response logistics and supply-chain coordination platform built for **District Emergency Operations Centres (DEOCs)** managing floods, cyclones, and landslides. It continuously monitors weather hazards and convoy locations, allocates regional relief inventory, computes provably optimal shortest safe delivery routes around damaged infrastructure, and coordinates relief orders through a collaborative network of five specialised AI agents.

---

## Key Capabilities

- **Collaborative Multi-Agent Decision Engine**
  - **`WeatherHazardAgent`**: Validates meteorological telemetry with `.strict()` Zod schemas, computes normalized road hazard scores `H(e) ∈ [0, 100]`, flags washed-out bridges or `H(e) >= 85` edges as impassable, and applies a conservative `+20` uncertainty penalty to adjacent roads when weather stations go stale (`> 15 min`).
  - **`InventoryAllocationAgent`**: Scores candidate warehouses via weighted multi-criteria utility (`0.40 * Coverage + 0.25 * Proximity + 0.20 * Reliability + 0.15 * ColdChainMatch`), executes greedy multi-hub split allocations while enforcing cold-chain certification, and resolves camp contention with an atomic Priority Triage lock.
  - **`RouteSafetyAgent`**: Computes provably optimal shortest safe paths using binary-heap **A\*** (`O((V + E) log V)`) with an admissible scaled-Haversine heuristic, vehicle-aware clearance limits (`H_max`: standard van `50`, refrigerated van `55`, high-clearance 4x4 `80`), disaster-profile routing strategies (`FloodRoutingStrategy`, `LandslideRoutingStrategy`), and an epoch-keyed LRU route cache.
  - **`DispatchCoordinatorAgent`**: Matches payload weight, cold-chain certification, hazard clearance, and `>= 1.25x` round-trip fuel reserve before locking a vehicle.
  - **`AssistantBriefingAgent`**: Synthesizes structured commander briefings (rationale, rejected alternatives, risk scores, ETA deltas) using server-side Gemini Flash (`@google/genai`), falling back seamlessly to deterministic offline operational templates when running without an API key or on static hosts.

- **Interactive District Road Network Map & Data Table Twin**
  - Visualizes 24 nodes (4 regional hubs, 6 relief camps, 12 junctions, 2 NDRF air/boat staging zones) and 42 road corridors with colour + stroke-pattern accessibility parity (`solid` safe, `dashed` caution, `dotted + X` impassable) and a synchronized keyboard-accessible **Data Table Twin**.
  - **Optimal A\* Short Routes Finder (`Short routes`)**: Select any origin hub, destination camp, and vehicle class (or click hubs/camps directly on the map) to compute the live shortest safe route with directional arrowheads, per-segment distance badges (`km`), ETA, peak hazard, and detour delta bypassing affected corridors.
  - **Live Convoy Tracking & Animated Weather Radar**: Smoothly animates active convoys along their computed corridors and overlays animated precipitation heatmaps with opacity and time-slider playback controls.
  - **Live Edge Hazard Simulation**: Adjust individual road corridor hazards in real time to observe autonomous mid-transit rerouting.

- **Strict Relief Order Finite State Machine (FSM)**
  - `PENDING` → `ASSESSING` → `ROUTING` | `ESCALATED`
  - `ROUTING` → `DISPATCHED` | `ESCALATED`
  - `DISPATCHED` → `REROUTING` | `DELIVERED`
  - `REROUTING` → `DISPATCHED` (commander approval or 30s auto-accept) | `ESCALATED`

- **Five One-Click Disaster Scenarios**
  1. **Bridge Washout Reroute** — Mid-transit collapse on `E-14` triggering autonomous upland rerouting and assertive Commander alert.
  2. **Split Cold-Chain Medical** — Multi-hub split of 200 refrigerated insulin vials across Hub B and Hub C plus dry rations from Hub A.
  3. **Landslide Isolation Escalation** — Impassable hillside corridors (`E-41`, `E-42`) escalating cleanly to NDRF helicopter drop coordinates (`LZ-05`).
  4. **Multi-Camp Triage Contention** — Atomic Priority Triage allocation across competing relief camps.
  5. **Stale Sensor Fallback** — Conservative `+20` hazard spillover and `DEGRADED_TELEMETRY` briefing tag.

- **Role-Based Access Control (RBAC) & Compliance Exports**
  - Four least-privilege personas: **`COMMANDER`**, **`DISPATCHER`**, **`WAREHOUSE_OPERATOR`**, and **`AUDITOR`** (strictly read-only).
  - Immutable SHA-256 decision traces, SLA metrics, RBAC 403 security audit logs, and one-click **CSV** and **PDF** compliance report exports.

---

## Architecture Overview

```mermaid
flowchart LR
  UI["React 19 + TypeScript UI\n(SVG Map · Short Routes · Weather Radar · Table Twin)"] -->|HttpOnly JWT + CSRF| GW["Express API Gateway\n(Zod .strict · XSS Sanitizer · Rate Limit · RBAC)"]
  GW --> ORCH["ReliefOrchestrator\nStrict Order FSM + SHA-256 Trace"]
  ORCH --> A1["WeatherHazardAgent"]
  ORCH --> A2["InventoryAllocationAgent"]
  ORCH --> A3["RouteSafetyAgent (Admissible A*)"]
  ORCH --> A4["DispatchCoordinatorAgent"]
  ORCH --> A5["AssistantBriefingAgent (Gemini / Offline)"]
  A3 <--> LRU["Epoch-Keyed LRU Cache"]
  ORCH <--> REPO["Atomic State Repositories"]
  REPO -->|1 Hz Coalesced SSE| UI
```

> **Dual-Mode Runtime:** When served by the Express backend (`npm run dev` / `npm start`), all orchestration and authentication execute server-side with SSE live telemetry. When deployed as a static site (Netlify or GitHub Pages), the frontend automatically activates its built-in browser runtime (`src/services/browser-runtime.ts`) running the exact same TypeScript multi-agent engine directly in the browser with zero backend required.

---

## Security, Performance & Accessibility

- **Security**: HttpOnly HS256 JWT cookies with refresh token rotation, explicit same-origin `Origin`/`Referer` CSRF verification on all state-changing API routes, declarative `requireRole([...])` RBAC guards, `.strict()` Zod schema validation, multi-pass XSS/event-handler/data-URI/prototype-pollution sanitization, tiered rate limiting, global HTTP security headers (`CSP`, `HSTS`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`), recursive PII redaction, and RFC 7807 error responses with zero stack-trace leakage.
- **Performance**: Admissible binary-heap A\* pathfinding, epoch-keyed LRU caching, 1 Hz coalesced SSE diff streaming, Brotli/Gzip compression, cursor pagination, debounced search, isolated leaf convoy animation (`LiveConvoyLayer`), `React.lazy` workspace splitting, on-demand dynamic imports for `jspdf` and the static fallback runtime, and tuned Vite chunk splitting (zero chunks > 500 kB).
- **Accessibility (WCAG 2.1 AA)**: Semantic landmarks, skip-to-content link, `>= 44×44px` interactive controls, keyboard-navigable SVG hubs and relief camps (`role="button"`, `tabIndex`, `Enter`/`Space`, `aria-label`), `aria-valuetext` on all interactive sliders, keyboard-trapped modals with `Escape` handling, polite/assertive `aria-live` regions, `prefers-reduced-motion` support, and full Data Table Twin parity for the SVG map.

---

## Local Development & Testing

### Prerequisites
- **Node.js >= 22 LTS**

### Run Locally (Full-Stack Mode)
```bash
# 1. Install dependencies
npm install

# 2. Optional: copy environment template (works fully offline without an API key)
cp .env.example .env

# 3. Start Express API + Vite dev server on http://localhost:3000
npm run dev
```

### Verification & Build Scripts
```bash
# Strict TypeScript, ESLint, and Oxlint static analysis (zero warnings)
npm run lint

# Run all 69 Vitest unit, HTTP API integration, continuous monitor, routing, export, and security tests
npm test

# Run tests with V8 coverage report (~82%+ line coverage; 98%+ across core agents & graph)
npm run test:coverage

# Build production static bundle into dist/ (zero chunks > 500 kB)
npm run build

# Preview production static bundle locally
npm run preview
```

---

## Deployment

### Option 1: Deploy to Netlify (GitHub Repo or Drag-and-Drop)
- **From GitHub**: Import this repository in Netlify. The root `netlify.toml` automatically runs `npm run build` and publishes `dist/` with SPA redirects and security headers.
- **From Static Zip (Netlify Drop)**: Run `npm run build` and drag-and-drop `dist/` (or the pre-built static archive) onto [app.netlify.com/drop](https://app.netlify.com/drop).

### Option 2: Deploy to GitHub Pages (Automated Workflow Included)
- Push this repository to GitHub and enable **Settings → Pages → Source: GitHub Actions**.
- The included `.github/workflows/deploy-pages.yml` automatically builds `dist/` (using relative paths `base: './'` and `.nojekyll`) and publishes the live static site on every push to `main`.
- `.github/workflows/ci.yml` automatically runs TypeScript typechecking (`npm run typecheck`), all 54 Vitest tests with V8 coverage (`npm run test:coverage`), and the production Vite build (`npm run build`) on every push and pull request.

> **Note on opening `index.html` directly:** Modern browsers block ES modules (`<script type="module">`) over the `file://` protocol due to CORS rules. Always view the built `dist/` folder via a live URL (Netlify / GitHub Pages) or a local HTTP server (`npm run preview`, `npx serve dist`, or `python3 -m http.server --directory dist`).

---

## Project Structure

```text
├── server.ts                      # Express + Vite server entry point
├── server/
│   ├── engine/
│   │   ├── agents/                # Weather, Inventory, RouteSafety, Dispatch, Briefing agents
│   │   ├── graph/                 # Admissible binary-heap A*, RoadGraph, epoch LRU cache
│   │   ├── strategies/            # Flood & Landslide routing strategies
│   │   ├── orchestrator.ts        # Order FSM & multi-agent mediator
│   │   └── reroute-evaluator.ts   # Mid-transit detour & fuel SLA evaluator
│   ├── middleware/                # Auth JWT, Origin CSRF, RBAC, Zod, hardened sanitizer, rate limiter
│   ├── repositories/              # Atomic inventory, fleet, orders, and SHA-256 audit stores
│   ├── services/                  # Continuous weather/GPS monitor & 5-scenario simulation service
│   └── routes/                    # Versioned REST API & SSE telemetry stream
├── shared/                        # Shared TypeScript domain types, Zod schemas & weather radar synth
├── src/
│   ├── components/                # Modular SVG Canvas, Convoy Layer, Route Planner, Radar, ErrorBoundary
│   ├── pages/                     # CommandDashboard, InventoryHub, AuditLogsPage
│   ├── services/                  # API client, lazy static runtime & scenario/telemetry/audit submodules
│   └── context/                   # Auth & live telemetry providers
├── tests/                         # 12 Vitest suites (69 tests: agents, HTTP API, monitor, LRU, FSM, RBAC, CSRF, XSS)
├── .github/workflows/             # Automated CI (lint + 69 tests + build) & GitHub Pages deployment
├── eslint.config.js               # Flat ESLint configuration (paired with Oxlint + tsc)
├── netlify.toml                   # Root Netlify build (Node 22) & security header config
└── vite.config.ts                 # Vite config with chunk splitting (<500 kB) & relative base ('./')
```
