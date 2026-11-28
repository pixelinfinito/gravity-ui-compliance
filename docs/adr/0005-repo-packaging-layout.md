# ADR 0005: Repository & Package Layout (Core vs. Truecanvas Companion)

- **Status:** Proposed (Phase 0 verified; awaiting stakeholder sign-off on publishing registry — see `docs/phase-0-findings.md` §6)
- **Date:** 2026-11-28
- **Evidence:** Live `truecanvas@0.7.2` peer/dependency analysis (`Node >=22`, `React >=19`, `typescript ^6.0.3`) vs. core Gravity UI v7/v8 compatibility (`Node >=20`, `React 18/19`, `uikit 7/8`).

## Context

Core Gravity UI compliance (ESLint plugin, Stylelint plugin, lazy registry extractor, baseline/waiver engine, `gravity-ui-lint` CLI) must run on every repository—including legacy repos on `@gravity-ui/uikit@7.x`, React 18, and Node 20. By contrast, `truecanvas@0.7.2` is pre-1.0 (`0.7.x`), requires Node `>=22` and React `>=19`, depends on `typescript ^6.0.3`, `playwright-core`, and `@modelcontextprotocol/sdk`, and may churn across `0.7.x` -> `0.8.x` releases.

Coupling both into a single npm package would force heavy, Node-22-only, pre-1.0 dependencies onto every Gravity UI repository and tie core SemVer stability to Truecanvas upstream releases.

## Decision

Structure this repository as a **two-package npm/pnpm workspace monorepo** under `packages/`:

```text
gravity-ui-compliance/
├── package.json                          # Workspace root (scripts, shared dev tooling)
├── packages/
│   ├── core/                             # Published as @pixelinfinito/gravity-ui-compliance
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── registry/                 # Subpath export: /registry
│   │   │   ├── eslint/                   # Subpath export: /eslint
│   │   │   ├── stylelint/                # Subpath export: /stylelint
│   │   │   ├── governance/               # Waivers, baseline ceiling, dep-diff
│   │   │   └── cli/                      # Bin: gravity-ui-lint
│   │   └── test/                         # Multi-kit v7/v8 fixtures + bypass tests
│   └── truecanvas/                       # Published as @pixelinfinito/gravity-ui-compliance-truecanvas
│       ├── package.json                  # peerDep: truecanvas@0.7.2 (exact pin), @pixelinfinito/gravity-ui-compliance
│       ├── src/
│       │   ├── mcp-proxy/                # Fail-closed local MCP proxy + 3-way snapshot rollback
│       │   ├── token-bridge/             # truecanvas-gravity.css generator + multi-kit libraries sync
│       │   ├── provider/                 # GravityCanvasProvider & theme sync helpers
│       │   └── watch/                    # <200ms live file watcher + optional dev banner
│       └── test/
├── templates/                            # Reusable CI workflows, CODEOWNERS, Husky/Lefthook, AGENTS.md, Truecanvas starter
├── docs/
│   ├── adr/                              # Architecture Decision Records (0001–0007+)
│   ├── phase-0-findings.md
│   └── rules/                            # Rule reference docs (Phase 1–3)
└── spikes/
    └── phase-0/                          # Isolated Phase 0 verification harnesses & machine-readable outputs
```

### Key Packaging Contracts
1. **`@pixelinfinito/gravity-ui-compliance` (`packages/core`):**
   - Modular ESM exports: `.`, `./eslint`, `./stylelint`, `./registry`, `./package.json`.
   - CLI binary: `gravity-ui-lint` (discovers `@pixelinfinito/gravity-ui-compliance-truecanvas` lazily when Truecanvas subcommands like `truecanvas-mcp`, `sync-registry --truecanvas`, or `watch` are invoked).
   - Zero dependency on `truecanvas`, `playwright-core`, or `@modelcontextprotocol/sdk`.
   - Strict SemVer: new rules ship as warnings in minor versions; promotions to error require a major bump.
2. **`@pixelinfinito/gravity-ui-compliance-truecanvas` (`packages/truecanvas`):**
   - Independently versioned companion package (`0.x` while `truecanvas` is `<1.0.0`).
   - Pins exact tested `truecanvas` version (`"truecanvas": "0.7.2"`) in `peerDependencies` and ships the canonical tool snapshot (`truecanvas-0.7.2-tools.json`) for CI drift checks.
   - Depends on `@pixelinfinito/gravity-ui-compliance` for pure-AST fast-path validation and registry extraction (no duplicated rule logic).
3. **Adopting Repository Footprint:**
   - Core repos: 7-file footprint (ESLint config, Stylelint config, `gravity-ui-compliance.config.*`, `gravity-ui-baseline.json`, `gravity-ui-exceptions.json`, CI workflow call, `CODEOWNERS` lines).
   - Truecanvas prototyping repos: core footprint + `truecanvas.config.json`, committed `truecanvas-gravity.css`, `.mcp.json` wired to `gravity-ui-lint truecanvas-mcp`, and gitignored `routeDir`.

## Rejected Alternatives

- **Single monolithic package:** Rejected due to `Node >=22` / `React >=19` / `playwright-core` / `typescript ^6.0.3` bleed into v7/React 18 production repos and SemVer lockstep with pre-1.0 Truecanvas.
- **Separate Git repositories:** Rejected because the MCP proxy directly reuses core's registry extractor and pure-AST lint evaluators; keeping both packages in one workspace ensures atomic cross-package testing without publishing lag.

## Downstream Phase 1–3 Contracts

- **Phase 1 (`phase-1-mvp-compliance-gate`):** Bootstraps the workspace root and `packages/core` (`@pixelinfinito/gravity-ui-compliance`) plus `templates/` and core `docs/`.
- **Phase 1b (`phase-1b-truecanvas-prototyping`):** Adds `packages/truecanvas` (`@pixelinfinito/gravity-ui-compliance-truecanvas`) and Truecanvas templates without modifying core's dependency footprint.
- **Phase 2–3:** Extends `packages/core` in place (`init` scaffolder, monorepo `--workspace`, extended token rules, advisory tier).
