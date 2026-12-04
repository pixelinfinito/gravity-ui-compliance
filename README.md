# Gravity UI Compliance

> Policy-driven design-system compliance gate for **[@gravity-ui/*](https://gravity-ui.com/)** projects—built for human developers and AI coding agents, with ESLint, Stylelint, a lazy lockfile-hashed package registry, CLI, GitHub Action, and a Truecanvas prototyping companion.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

---

## Overview

**Gravity UI Compliance** enforces design-system boundaries deterministically through a single versioned consumer policy file (`gravity-ui-compliance.policy.json`). The engine contains **zero consumer-specific names or hardcoded paths** and is designed around **wrapper mode** ([ADR 0008](./docs/adr/0008-policy-driven-engine.md)):

- **Single design-system boundary:** One design-system package wraps `@gravity-ui/*`; application code imports only from that wrapper package.
- **Strict policy validation:** Unknown policy fields, unsupported selectors, and malformed policy files fail closed on load rather than passing silently. (Individual static AST rules—such as `no-hardcoded-colors`—skip dynamically computed expressions they cannot statically evaluate.)
- **Two-speed execution:** Pure-AST ESLint and Stylelint rules run fast for `--staged` pre-commit hooks, `--changed` agent stop hooks, and `< 200 ms` Truecanvas live watch; full `tsc --noEmit` type-checking and dependency/build audits run in CI.
- **Zero `postinstall` hooks:** The lazy registry extracts allowlisted `@gravity-ui/*` metadata from local `node_modules` and wrapper exports from `policy.designSystem.path`; cache inputs include the lockfile, policy, installed-package state, and wrapper-source hashes, so wrapper or policy edits invalidate the cache even when the lockfile is unchanged.

```mermaid
flowchart LR
    Policy["gravity-ui-compliance.policy.json"] --> Reg
    NM["Local node_modules\n(allowlisted @gravity-ui/*)"] --> Reg["Lazy Cached\nPackage Registry"]
    DS["Workspace wrapper source\n(policy.designSystem.path)"] --> Reg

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

| Package | Version | Node | Description | Module Exports | CLI Bin |
| --- | --- | --- | --- | --- | --- |
| [`@pixelinfinito/gravity-ui-compliance`](./packages/core/README.md) | `0.1.6` | `^20.9.0 \|\| >=21.1.0` | Core policy-driven compliance engine (ESLint, Stylelint, lazy registry, CLI) | `.`, `./eslint`, `./stylelint`, `./registry`, `./package.json` | `gravity-ui-lint` |
| [`@pixelinfinito/gravity-ui-compliance-truecanvas`](./packages/truecanvas/README.md) | `0.1.6` | `>=22.0.0` | Slim Truecanvas (`0.7.2`) companion: live watch, attribute-synced Gravity provider, dev overlay, starter bundle, and production-build isolation audit | `.`, `./watch`, `./audit`, `./provider`, `./overlay`, `./starter`, `./cli`, `./version`, `./package.json` | — *(extends `gravity-ui-lint`)* |

Both packages are published to **npmjs** (via OIDC Trusted Publishing with provenance) and **GitHub Packages** (via `GITHUB_TOKEN`; see [Releasing & Registry Installation](./docs/releasing.md)).

---

## Quick Start

### 1. Install

```sh
npm install --save-dev @pixelinfinito/gravity-ui-compliance
```

**Default mode vs. `--boundary-only` (ESLint 10 / Stylelint 17+ / TypeScript):**

- `@gravity-ui/eslint-config` (ESLint 9) and `@gravity-ui/stylelint-config` (Stylelint 16) are **optional peer dependencies**, loaded only in default mode (`extendGravityConfig: true`). Install them alongside `@pixelinfinito/gravity-ui-compliance` if you want the full shared Gravity ESLint/Stylelint ruleset:
  ```sh
  npm install --save-dev @gravity-ui/eslint-config @gravity-ui/stylelint-config
  ```
- **ESLint 10 and Stylelint 17+ require `--boundary-only`** (CLI), `boundary-only: 'true'` (GitHub Action), or `extendGravityConfig: false` (programmatic API). In boundary-only mode, neither `@gravity-ui/eslint-config` nor `@gravity-ui/stylelint-config` needs to be installed, keeping ESLint 9 and Stylelint 16 out of your lockfile.
- **TypeScript** is supported on `>=5.0.0 <6.1.0` (aligned with `@typescript-eslint/parser` v8 and the JavaScript compiler API; TypeScript 7 is not yet supported).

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

Additional supported policy fields include `noRestyle`, `allowedThemeRoots`, `restrictedEntryPoints` (with optional `allowedApps`, `deniedApps`, `loading: "route"`, and `package`), `deniedLibraries`, `deniedImportSpecifiers`, `accessibilityException` (file or directory path, pairable with `designSystem.enforceIntrinsicProps`), and `truecanvas` (`enabled`, `canvasGlobs`, `routeDir`, and optional `acknowledgedExcludes` for partial wildcard intersections guarded by external checks). See [`packages/core/src/policy/types.ts`](./packages/core/src/policy/types.ts) for the full schema.

### 3. Run the CLI

```sh
npx gravity-ui-lint check                              # Full policy scope (includes tsc --noEmit)
npx gravity-ui-lint check --boundary-only              # Boundary rules only (required for ESLint 10 / Stylelint 17+)
npx gravity-ui-lint check --bundle-report stats.json   # Also verify `loading: "route"` entries are absent from initial chunks
npx gravity-ui-lint check --staged                     # Staged Git index snapshot (pre-commit)
npx gravity-ui-lint check --changed                    # Modified & untracked files (agent stop hook)
npx gravity-ui-lint check --format json --no-typecheck
npx gravity-ui-lint sync-registry                      # Force rebuild of the lockfile-hashed registry cache
```

`check`, `sync-registry`, `audit-build`, and invalid-argument errors write a compact **3-line summary footer** to `stderr` (violation count, primary location, and a command hint such as a reproduction command or `--help`) for tight hook and Truecanvas Git panel output. (`watch --with-truecanvas` may instead print a child-exit diagnostic and return the Truecanvas child process's exit code directly.)

### 4. Add the GitHub Action

This repository ships a composite GitHub Action ([`action.yml`](./action.yml)) that runs the CLI from your project's lockfile, posts a job summary table, annotates violations inline, and outputs `gate-violations`. Pin it to a reviewed commit SHA:

```yaml
on:
  push:
  pull_request:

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
      # Optional: if enabling `audit-build: 'true'` below, install
      # `@pixelinfinito/gravity-ui-compliance-truecanvas` and run your
      # production build step here first (for example: `- run: npm run build`).
      - uses: pixelinfinito/gravity-ui-compliance@<full-commit-sha>
        with:
          working-directory: .
          policy: gravity-ui-compliance.policy.json
          typecheck: 'true'
          # boundary-only: 'true'
          # bundle-report: dist/stats.json
          # audit-build: 'true'
```

---

## Implemented Rules & Checks

### ESLint Rules (`@pixelinfinito/gravity-ui-compliance/eslint`)

In default mode, layered on top of optional peer `@gravity-ui/eslint-config` (plus `/react` and `/a11y`); in `--boundary-only` mode (`extendGravityConfig: false`), runs standalone with `@typescript-eslint/parser`:

| Rule | What It Enforces |
| --- | --- |
| `no-denied-import-specifiers` | Blocks `deniedImportSpecifiers` (and subpaths below them) across `sources.include` minus `node_modules`—including `designSystem.path` and files in `sources.exclude`—and reports non-literal `import()` / `require()` (including ambient `declare` `require`) as unanalysable. |
| `no-direct-gravity-import` | Blocks direct `@gravity-ui/*` imports outside `designSystem.path` and suggests the matching wrapper export (or adding it to the wrapper). |
| `restricted-entry-points` | Enforces per-app allow/deny rules, `loading: "route"` dynamic-import-only loading (optionally verified in built output with `--bundle-report`), and entry-scoped `package` ownership across `sources.include` minus `node_modules` (independent of `sources.exclude`). |
| `no-forbidden-intrinsic-elements` | Flags policy-configured raw HTML elements/selectors (e.g. `button`, `input[type="date"]`) with suggest-only wrapper replacements. |
| `no-forbidden-intrinsic-props` | Flags forbidden interactive/intrinsic props (e.g. `on*`) on raw HTML elements outside `designSystem.path`, and inside `designSystem.path` (within `sources.include` minus `node_modules`, even when `sources.exclude` lists `designSystem.path`) when `designSystem.enforceIntrinsicProps` is `true`; inside `accessibilityException.path` (file or directory), omitting `allowedIntrinsicProps` or setting it to `[]` exempts all forbidden intrinsic props, while a non-empty list exempts only matching props. |
| `no-restyle` | Prevents restyling wrapped design-system components via forbidden props (such as `className` or `style`) in JSX, `React.createElement`, and `React.cloneElement`, and blocks intrinsic `<style>` elements outside `designSystem.path` when enabled in policy. |
| `valid-component-props` | Checks named JSX props and statically known inline spread keys against extracted component prop contracts, and flags explicit `as any` casts on named prop values and spreads (when `tsc --noEmit` runs, it checks assignability for opaque `{...props}` spreads, though TypeScript may still accept extra keys). |
| `no-hardcoded-colors` | Flags policy-configured color literals (`hex`, `rgb`, `rgba`, `hsl`, `hsla`, `named`, `hwb`, `lab`, `lch`, `oklab`, `oklch`, `color`) in static JSX/inline styles; suggest-only, never auto-fixed. |
| `no-unknown-tokens` | Rejects `--_` private CSS variable references and checks static inline-style `var(--...)` references matching owned prefixes against CSS variables extracted from allowlisted `@gravity-ui/*` packages (unrelated app-local prefixes are left alone). |
| `no-unsafe-overrides` | Blocks static `className` values matching `forbiddenClassPrefixes` / extracted Gravity internal class prefixes (while allowing `allowedThemeRoots`), and rejects inline `style` custom-property declarations matching `forbiddenCustomPropertyPrefixes` (plus unanalysable computed style keys) outside `designSystem.path`. |
| `no-raw-suppressions` | Unconditionally bans raw `eslint-disable*`, `@ts-ignore`, `@ts-expect-error`, and `@ts-nocheck` comments. |

### Stylelint Rules (`@pixelinfinito/gravity-ui-compliance/stylelint`)

In default mode, layered on top of optional peer `@gravity-ui/stylelint-config`; in `--boundary-only` mode (`extendGravityConfig: false`), runs standalone with `postcss-scss`:

| Rule | What It Enforces |
| --- | --- |
| `no-hardcoded-colors` | Flags policy-configured raw color literals in stylesheets with semantic Gravity token suggestions (never auto-fixed). |
| `no-unknown-tokens` | Rejects `var(--_...)` private variable references and validates owned-prefix `var(--...)` references against declared CSS variables from allowlisted `@gravity-ui/*` packages (other app-local prefixes are left alone). |
| `no-unsafe-overrides` | Blocks selectors targeting `forbiddenClassPrefixes` and dynamically extracted internal Gravity kit class prefixes, and outside `designSystem.path` rejects CSS custom-property declarations matching `forbiddenCustomPropertyPrefixes` and selectors containing `forbiddenCssTypeSelectors`. |
| `no-raw-suppressions` | Unconditionally bans raw `stylelint-disable*` comments. |

### CLI & CI Checks

- **Dependency & version pin check:** Verifies manifest and installed `@gravity-ui/*` packages match `gravityAllowlist` exact versions (including pnpm `catalog:` / `catalog:<name>` references resolved from `pnpm-workspace.yaml`) and rejects `deniedLibraries`.
- **TypeScript check:** Runs `tsc --noEmit` against `tsconfig.json` in the working directory when present (enabled by default on full checks; skipped if `tsconfig.json` is absent; toggleable via `--typecheck` / `--no-typecheck`).
- **Truecanvas `routeDir` check:** When `policy.truecanvas.enabled` is `true`, fails if any Git-indexed files exist under the configured `routeDir` (installing the companion alone does not enable this check).
- **Truecanvas companion commands** (when `@pixelinfinito/gravity-ui-compliance-truecanvas` is installed):
  - `gravity-ui-lint watch --with-truecanvas` — verifies the resolved `truecanvas@0.7.2` version on startup and runs the `< 200 ms` live compliance watcher with optional dev overlay (`--overlay-port`, `--diagnostics-file`).
  - `gravity-ui-lint audit-build` — scans Next.js or Vite build manifests, output paths, and bundle text for known Truecanvas route and runtime markers.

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

- **Completed & archived:** Phase 0 (verification spikes & ADRs), Phase 1 (policy-driven gate core), and Phase 1b (slim Truecanvas companion) are implemented, tested, released (`v0.1.6`), and archived under [`openspec/changes/archive/`](./openspec/changes/archive/).
- **Next ([`phase-2-token-depth-and-rollout`](./openspec/changes/phase-2-token-depth-and-rollout/proposal.md)):** Evidence-driven **pilot feedback**—adding policy-driven rules only for concrete violations observed escaping during pilot adoption.
- **Deferred ([`openspec/backlog.md`](./openspec/backlog.md)):** Legacy baseline ceilings, time-limited waiver manifests, speculative token-depth/advisory rules, Tailwind token bridge, and Truecanvas MCP proxy remain documented with explicit revival triggers.
- **Architecture decisions:** [`docs/adr/0001`–`0008`](./docs/adr/) · [Phase 0 Findings](./docs/phase-0-findings.md) · [Truecanvas Guide](./docs/truecanvas-prototyping.md) · [Releasing Guide](./docs/releasing.md)

---

## License

[MIT](./LICENSE)
