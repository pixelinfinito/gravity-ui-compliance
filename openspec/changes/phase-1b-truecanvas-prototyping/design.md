# Design: Slim Truecanvas Prototyping Integration

## Context

See `proposal.md`, [ADR 0006](../../../docs/adr/0006-truecanvas-go-nogo-and-provider.md), and [ADR 0008](../../../docs/adr/0008-policy-driven-engine.md). Truecanvas is a development-only prototyping surface backed by the consumer's design-system package. This phase ships a slim `@pixelinfinito/gravity-ui-compliance-truecanvas` companion package without an MCP proxy or Tailwind v4 token bridge.

## Goals / Non-Goals

**Goals:**
- Pin exact `truecanvas@0.7.2` as a peer dependency in `packages/truecanvas` so pre-1.0 upstream churn stays isolated from core `@pixelinfinito/gravity-ui-compliance`.
- Wire `truecanvas.config.json#libraries` strictly to the consumer's design-system package from the policy file and render wrapped components inside a `data-theme`-synced Gravity `<Provider>`.
- Provide `< 200 ms` live policy-driven compliance feedback via `gravity-ui-lint watch` and an optional dev-only frame overlay.
- Guarantee the consumer's production build contains zero Truecanvas runtime, route, or overlay code.
- Verify rendering of a design-system-wrapped component in a Truecanvas `0.7.2` canvas on `@gravity-ui/uikit@7.51.0` + `React 19.3`.

**Non-Goals:**
- `truecanvas-mcp-proxy` (MCP allowlist, competing-tool blocking, token/icon tools, snapshot rollback, sketch mode) — deferred to [`openspec/backlog.md`](../../backlog.md) with Phase 0 Spike (d) evidence preserved from commit `b7b6260`.
- Tailwind v4 token bridge (`truecanvas-gravity.css`), CI staleness check, and multi-kit direct `@gravity-ui/*` `libraries` discovery — deferred to [`openspec/backlog.md`](../../backlog.md).
- Forking `truecanvas`.

## Decisions

### 1. Separate Companion Package (`packages/truecanvas`)
Publish `@pixelinfinito/gravity-ui-compliance-truecanvas` declaring `"truecanvas": "0.7.2"` and `@pixelinfinito/gravity-ui-compliance` as peer dependencies, registering the `watch` subcommand lazily into `gravity-ui-lint`.

### 2. Design-System Wrapper `libraries` & Dev-Only Provider (`truecanvas-setup`)
Configure `truecanvas.config.json#libraries` to point at `policy.designSystem.package` rather than direct `@gravity-ui/*` kits. Ship `<GravityCanvasProvider>` observing `document.documentElement[data-theme]` (Next.js root layout or Vite per-frame wrapper per ADR `0006`) alongside a policy-compliant starter `.canvas.tsx` and concise prototyping guide.

### 3. Production Build Isolation
Generate `routeDir` beforehand (simulating an active local Truecanvas session on disk) and verify via a production build audit (`next build` / `vite build`) that both the production route manifest and emitted bundles contain zero `truecanvas` runtime modules, generated `routeDir` routes/modules, `canvas/**/*.canvas.tsx` modules, or dev-only frame overlay code.

### 4. Pure-AST Live Feedback (`truecanvas-live-watch`)
Run the Phase 1 policy-driven pure-AST check inside `gravity-ui-lint watch` within `< 200 ms` per save on `canvas/**/*.canvas.tsx` and linked pages, printing concise rule IDs and design-system replacement exports.

### 5. Open Stack Verification (`uikit 7.51.0` + `React 19.3` + `Truecanvas 0.7.2`)
Phase 0 verified `uikit@8.3.0` on `React 19.1.0`; `uikit@7.51.0` declares React 19 peer compatibility (`^16.14.0 || ^17.0.0 || ^18.0.0 || ^19.0.0`) but is unverified inside Truecanvas `0.7.2`. Phase 1b executes a live rendering check of a wrapped component on that stack; if it fails, the failure is recorded and escalated as a consumer decision rather than automatically reimposing a `uikit` v8 requirement.

## Risks / Trade-offs

- [Unverified `uikit@7.51.0` + `React 19.3` rendering in Truecanvas `0.7.2` could hit runtime or bundler issues] -> Executed as the first verification task in Phase 1b; failures are escalated to the consumer without silently re-requiring `uikit` v8.
- [Without an MCP proxy, agents connecting to Truecanvas MCP directly can write non-compliant JSX before pre-commit] -> Phase 1 stop hooks, pre-commit hooks, CI, and `truecanvas-live-watch` catch violations immediately; MCP proxy revives from `openspec/backlog.md` if misses prove disruptive.
