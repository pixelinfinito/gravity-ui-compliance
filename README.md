# Gravity UI Compliance

> Policy-driven design-system compliance gate for **[@gravity-ui/*](https://gravity-ui.com/)** projects—built for human developers and AI coding agents, with ESLint, Stylelint, a lazy lockfile-hashed package registry, CLI, GitHub Action, and a Truecanvas prototyping companion.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

---

## Overview

**Gravity UI Compliance** enforces design-system boundaries deterministically through a single versioned consumer policy file (`gravity-ui-compliance.policy.json`). The engine contains **zero consumer-specific names or hardcoded paths** and is designed around **wrapper mode** ([ADR 0008](./docs/adr/0008-policy-driven-engine.md)):

- **Single design-system boundary:** One design-system package wraps `@gravity-ui/*`; application code imports only from that wrapper package.
- **Fail-closed policy:** Unknown policy fields, unsupported selectors, and unanalysable inputs fail explicitly rather than passing silently.
- **Two-speed execution:** Pure-AST ESLint and Stylelint rules run fast for `--staged` pre-commit hooks, `--changed` agent stop hooks, and `< 200 ms` Truecanvas live watch; full `tsc --noEmit` type-checking and dependency/build audits run in CI.
- **Zero `postinstall` hooks:** Installed `@gravity-ui/*` kits and design-system exports are extracted lazily from local `node_modules` and cached by lockfile hash.

```mermaid
flowchart LR
    Policy["gravity-ui-compliance.policy.json"] --> Reg
    NM["Local node_modules\n(@gravity-ui/* + wrapper package)"] --> Reg["Lazy Lockfile-Hashed\nPackage Registry"]

    subgraph Core["@pixelinfinito/gravity-ui-compliance"]
        Reg --> Fast["Pure-AST Fast Path\n(ESLint + Stylelint)"]
        Reg --> CI["Full Gate & CI Checks\n(tsc --noEmit, dep pins,\nuntracked routeDir)"]
    end

    subgraph TC["@pixelinfinito/gravity-ui-compliance-truecanvas"]
        Watch["gravity-ui-lint watch\n(< 200ms live feedback + overlay)"]
        Audit["gravity-ui-lint audit-build\n(Next.js / Vite isolation audit)"]
    end

    Fast -.->|"reused by"| Watch
```

---

## Packages

| Package | Version | Node | Description | Exports |
| --- | --- | --- | --- | --- |
| [`@pixelinfinito/gravity-ui-compliance`](./packages/core/README.md) | `0.1.2` | `^20.9.0 \|\| >=21.1.0` | Core policy-driven compliance engine (ESLint, Stylelint, lazy registry, CLI) | `.`, `./eslint`, `./stylelint`, `./registry`, `gravity-ui-lint` |
| [`@pixelinfinito/gravity-ui-compliance-truecanvas`](./packages/truecanvas/README.md) | `0.1.2` | `>=22.0.0` | Slim Truecanvas (`0.7.2`) companion: live watch, attribute-synced Gravity provider, dev overlay, starter bundle, and production-build isolation audit | `.`, `./watch`, `./audit`, `./provider`, `./overlay`, `./starter`, `./cli`, `./version` |

Both packages are published to **npmjs** and **GitHub Packages** via OIDC Trusted Publishing (see [Releasing & Registry Installation](./docs/releasing.md)).

---

## Quick Start

### 1. Install

```sh
npm install --save-dev @pixelinfinito/gravity-ui-compliance
```

*(Optional)* For Truecanvas prototyping (requires Node.js `>=22` and React `>=19`):

```sh
npm install --save-dev @pixelinfinito/gravity-ui-compliance-truecanvas
npm install --save-dev --save-exact truecanvas@0.7.2
```

### 2. Add `gravity-ui-compliance.policy.json`

Create a policy file at your project root describing your design-system wrapper, exact Gravity UI allowlist, source globs, and restrictions:

```json
{
  "schemaVersion": 1,
  "designSystem": {
    "package": "@example/ui",
    "path": "packages/ui"
  },
  "gravityAllowlist": {
    "@gravity-ui/uikit": "7.51.1"
  },
  "sources": {
    "include": ["src/**/*.{ts,tsx,css}", "packages/ui/src/**/*.{ts,tsx}"]
  },
  "forbiddenIntrinsicElements": [
    { "selector": "button", "replacement": "Button" }
  ],
  "forbiddenIntrinsicProps": ["on*"],
  "forbiddenClassPrefixes": [".g-"],
  "forbiddenColorLiterals": ["hex", "rgb", "hsl"]
}
```

Additional supported policy fields include `noRestyle`, `allowedThemeRoots`, `restrictedEntryPoints`, `deniedLibraries`, `accessibilityException`, and `truecanvas` (`enabled`, `canvasGlobs`, `routeDir`). See [`packages/core/src/policy/types.ts`](./packages/core/src/policy/types.ts) for the full schema.

### 3. Run the CLI

```sh
npx gravity-ui-lint check             # Full policy scope (includes tsc --noEmit)
npx gravity-ui-lint check --staged    # Staged Git index snapshot (pre-commit)
npx gravity-ui-lint check --changed   # Modified & untracked files (agent stop hook)
npx gravity-ui-lint check --format json --no-typecheck
npx gravity-ui-lint sync-registry     # Force rebuild of the lockfile-hashed registry cache
```

Every failing run writes a compact **3-line summary footer** to `stderr` (violation count, primary location, and reproduction command) for tight hook and Truecanvas Git panel output.

### 4. Add the GitHub Action

This repository ships a composite GitHub Action ([`action.yml`](./action.yml)) that runs the CLI from your project's lockfile, posts a job summary table, annotates violations inline, and outputs `gate-violations`. Pin it to a reviewed commit SHA:

```yaml
permissions:
  contents: read

jobs:
  compliance:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - uses: pixelinfinito/gravity-ui-compliance@<full-commit-sha>
        with:
          working-directory: .
          policy: gravity-ui-compliance.policy.json
          typecheck: 'true'
          # Optional: audit a production build for leaked Truecanvas code
          # audit-build: 'true'
```

---

## Implemented Rules & Checks

### ESLint Rules (`@pixelinfinito/gravity-ui-compliance/eslint`)

Layered on top of `@gravity-ui/eslint-config`, `@gravity-ui/eslint-config/react`, and `@gravity-ui/eslint-config/a11y`:

| Rule | What It Enforces |
| --- | --- |
| `no-direct-gravity-import` | Blocks direct `@gravity-ui/*` imports outside `designSystem.path` and suggests the matching wrapper export (or adding it to the wrapper). |
| `restricted-entry-points` | Enforces per-app allow/deny rules on design-system entry points. |
| `no-forbidden-intrinsic-elements` | Flags policy-configured raw HTML elements/selectors (e.g. `button`, `input[type="date"]`) with suggest-only wrapper replacements. |
| `no-forbidden-intrinsic-props` | Flags forbidden interactive/intrinsic props (e.g. `on*`) on raw HTML elements outside the configured `accessibilityException` path. |
| `no-restyle` | Prevents restyling wrapped design-system components via forbidden props (such as `className` or `style`) when enabled in policy. |
| `valid-component-props` | Guards against invalid prop spreads and unsafe type escapes (`as any`, etc.). |
| `no-hardcoded-colors` | Flags policy-configured color literals (`hex`, `rgb`, `rgba`, `hsl`, `hsla`, `named`, `hwb`, `lab`, `lch`, `oklab`, `oklch`) in JSX/inline styles; suggest-only, never auto-fixed. |
| `no-unknown-tokens` | Validates CSS custom property references against the extracted Gravity/design-system token registry. |
| `no-raw-suppressions` | Unconditionally bans raw `eslint-disable*`, `@ts-ignore`, `@ts-expect-error`, and `@ts-nocheck` comments. |

### Stylelint Rules (`@pixelinfinito/gravity-ui-compliance/stylelint`)

Layered on top of `@gravity-ui/stylelint-config`:

| Rule | What It Enforces |
| --- | --- |
| `no-hardcoded-colors` | Flags policy-configured raw color literals in stylesheets with semantic Gravity token suggestions (never auto-fixed). |
| `no-unknown-tokens` | Validates CSS `var(--...)` references against extracted public tokens. |
| `no-unsafe-overrides` | Blocks selectors targeting `forbiddenClassPrefixes` and dynamically extracted internal Gravity kit class prefixes. |
| `no-raw-suppressions` | Unconditionally bans raw `stylelint-disable*` comments. |

### CLI & CI Checks

- **Dependency & version pin check:** Verifies installed `@gravity-ui/*` packages match `gravityAllowlist` exact versions and rejects `deniedLibraries`.
- **TypeScript check:** Runs `tsc --noEmit` (enabled by default on full checks; toggleable via `--typecheck` / `--no-typecheck`).
- **Truecanvas `routeDir` check:** Fails if the generated Truecanvas route directory is tracked by Git.
- **Truecanvas companion checks** (when `@pixelinfinito/gravity-ui-compliance-truecanvas` is installed):
  - `gravity-ui-lint watch --with-truecanvas` — `< 200 ms` live compliance watcher with optional dev overlay (`--overlay-port`, `--diagnostics-file`).
  - `gravity-ui-lint audit-build` — verifies production Next.js or Vite build outputs contain zero Truecanvas runtime or route artifacts.
  - Enforces the pinned `truecanvas@0.7.2` peer version.

---

## Truecanvas Prototyping & Hook Templates

- **Truecanvas setup guide:** See [`docs/truecanvas-prototyping.md`](./docs/truecanvas-prototyping.md) for configuring `truecanvas.config.json`, `<GravityCanvasProvider>` attribute-based theme syncing, the optional dev-only diagnostic overlay, and starter templates under [`templates/truecanvas/`](./templates/truecanvas/) (or programmatic generation via `createStarterBundleFromPolicy`).
- **Pre-commit & AI agent hooks:** Ready-to-use shell templates are provided in [`templates/pre-commit.sh`](./templates/pre-commit.sh) (`--staged`) and [`templates/agent-stop-hook.sh`](./templates/agent-stop-hook.sh) (`--changed`).

---

## Repository Structure

```text
.
├── action.yml                       # Composite GitHub Action for consumer CI
├── packages/
│   ├── core/                        # @pixelinfinito/gravity-ui-compliance
│   └── truecanvas/                  # @pixelinfinito/gravity-ui-compliance-truecanvas
├── templates/
│   ├── pre-commit.sh                # Staged pre-commit hook template
│   ├── agent-stop-hook.sh           # Changed-files agent stop hook template
│   └── truecanvas/                  # Starter canvas, config, and .gitignore snippet
├── docs/
│   ├── adr/                         # Architecture Decision Records (0001–0008)
│   ├── phase-0-findings.md          # Empirical v7/v8 & Truecanvas spike findings
│   ├── truecanvas-prototyping.md    # Truecanvas integration & build-audit guide
│   └── releasing.md                 # Publishing, Trusted Publisher & CI install guide
├── spikes/
│   ├── phase-0/                     # Reproducible v7/v8 & Truecanvas 0.7.2 spikes
│   └── phase-1b/                    # uikit 7.51.0 + React 19.3 & build-audit spikes
├── openspec/
│   ├── specs/                       # Synced main specifications
│   ├── changes/                     # Active changes (Phase 2 pilot feedback) & archive
│   └── backlog.md                   # Deferred capabilities with explicit revival triggers
└── .github/workflows/               # Release, consumer-action, and verification workflows
```

---

## Development

```sh
npm install
npm run build         # Build core and truecanvas packages
npm run typecheck     # Type-check both workspaces
npm test              # Build and run the full Vitest suite
npm run test:release  # Clean build + full test suite
```

---

## Roadmap & Documentation

- **Completed & archived:** Phase 0 (verification spikes & ADRs), Phase 1 (policy-driven gate core), and Phase 1b (slim Truecanvas companion) are implemented, tested, released (`v0.1.2`), and archived under [`openspec/changes/archive/`](./openspec/changes/archive/).
- **Next ([`phase-2-token-depth-and-rollout`](./openspec/changes/phase-2-token-depth-and-rollout/proposal.md)):** Evidence-driven **pilot feedback**—adding policy-driven rules only for concrete violations observed escaping during pilot adoption.
- **Deferred ([`openspec/backlog.md`](./openspec/backlog.md)):** Legacy baseline ceilings, time-limited waiver manifests, speculative token-depth/advisory rules, Tailwind token bridge, and Truecanvas MCP proxy remain documented with explicit revival triggers.
- **Architecture decisions:** [`docs/adr/0001`–`0008`](./docs/adr/0008-policy-driven-engine.md) · [Phase 0 Findings](./docs/phase-0-findings.md) · [Truecanvas Guide](./docs/truecanvas-prototyping.md) · [Releasing Guide](./docs/releasing.md)

---

## License

[MIT](./LICENSE)
