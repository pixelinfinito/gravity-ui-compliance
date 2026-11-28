# Design

## Context

See `proposal.md` for motivation. This repository is greenfield (empty git workspace). Live npm registry inspection of all 66 published `@gravity-ui/*` packages and `gravity-ui/skills` surfaced concrete ecosystem facts that shape the Phase 0 spikes before any production rule is authored:

1. **23 visual/UI kits vs. 43 non-UI packages**: `@gravity-ui/*` includes 23 UI/visual kits (`uikit`, `components`, `navigation`, `table`, `date-components`, `icons`, `illustrations`, `charts`, `chartkit`, `yagr`, `dashkit`, `aikit`, `markdown-editor`, `page-constructor`, `blog-constructor`, `dynamic-forms`, `dialog-fields`, `graph`, `timeline`, `normalized-list`, `onboarding`, `querieskit`, `react-data-table`) alongside 43 backend/build/i18n/lint packages (`nodekit`, `expresskit`, `postgreskit`, `eslint-config`, `uikit-themer`, etc.).
2. **Diverse packaging layouts**: Four UI kits omit `package.json#exports` (`navigation`, `illustrations`, `onboarding`, `react-data-table`); several expose React UI on subpaths (`graph/react`, `timeline/react`, `timeline/react/uikit`, `yagr/react`, `normalized-list/uikit`, `aikit/atoms`, `markdown-editor/view`, `querieskit/pages/*`); `@gravity-ui/icons` ships `./metadata.json`; non-`uikit` deprecated/internal subpaths exist (`dynamic-forms/deprecated`, `charts/migration/v1`, `markdown-editor/_/*`).
3. **v7 vs. v8/React 19 split**: While 13 core/modern UI kits target `uikit ^8` and React 18/19, `markdown-editor@15.50.0`, `chartkit@8.14.1`, `blog-constructor@11.3.0`, and `timeline@1.32.2` still declare `uikit ^7` peers, and `graph@1.13.1` caps React at `^17 || ^18`. Both `uikit@7.51.1` and `uikit@8.3.0` export `./legacy`.
4. **Truecanvas `0.7.2` interop**: `truecanvas@0.7.2` (two patch releases past `0.7.0`) requires Node `>=22` and React `>=19` and depends on `typescript ^6.0.3`, right beside `@gravity-ui/eslint-config@4.3.2`'s TypeScript peer bound (`>=4.8.4 <6.1.0`).

## Goals / Non-Goals

**Goals:**
- Keep Phase 0 strictly bounded to reproducible verification probes, sandboxed fixture compilation/base-tool checks, and recorded findings/ADRs (Option 1 boundary).
- Separate Track A (Core Gravity multi-kit) and Track B (Truecanvas) harnesses so Track A finishes cleanly even if Track B uncovers blockers or awaits stakeholder decisions.
- Produce concrete, machine-readable outputs (multi-kit prototype registry JSON, 23-kit compatibility matrix JSON, token classification JSON, pinned Truecanvas MCP tool snapshot JSON, and ADR markdown files) that directly feed Phases 1 through 3.

**Non-Goals:**
- Implementing production ESLint rules, Stylelint rules, CLI commands, baseline engines, or the MCP proxy server (deferred to Phases 1 and 1b).
- Running pilot-repository false-positive triage (requires Phase 1 rules + pilot repo selection).
- Modifying or forking `truecanvas`.

## Decisions

### 1. Isolated multi-kit spike sandboxes under `spikes/phase-0/`
Place Track A (`spikes/phase-0/gravity-v7/`, `spikes/phase-0/gravity-v8/`) and Track B (`spikes/phase-0/truecanvas-next/`, `spikes/phase-0/truecanvas-vite/`) in isolated sub-sandboxes with their own lockfiles. Populate `gravity-v8` with a diverse representative subset covering every packaging pattern (standard exports, missing `exports`, subpath exports, `@gravity-ui/icons/metadata.json`, kit-specific CSS prefixes, and non-UI `@gravity-ui/*` packages), and populate `gravity-v7` with `uikit@7.51.1`, `navigation@7.1.4`, `markdown-editor`, and `chartkit` to validate v7-only kits.
- *Rationale*: v7 and v8/React 19 trees have incompatible peers; representative multi-kit sandboxes test every structural variant without bloating installs with all 66 packages.

### 2. UI-package classifier + multi-strategy registry extractor probe
Prototype the lazy registry extractor to (a) classify installed `@gravity-ui/*` packages as UI vs. non-UI using React/UIKit peer dependencies and shipped CSS/component heuristics (with explicit ignore list for backend/tooling packages), (b) inspect root + subpath exports from `package.json#exports` while skipping internal `./_/*` paths, (c) fall back to `types`/`typings`/`main` and built CSS scans when `exports` is absent, and (d) ingest `@gravity-ui/icons/metadata.json` directly.
- *Rationale*: Prevents backend/config packages from polluting the registry and ensures all 23 visual/UI kits work without hardcoded per-package paths.

### 3. Explicit ADR set under `docs/adr/` + `docs/phase-0-findings.md`
Record every Phase 0 verdict in `docs/phase-0-findings.md` plus seven numbered ADRs:
- `0001-registry-extraction-contract.md` (UI classifier, `exports` + subpath + fallback, `icons/metadata.json`)
- `0002-css-variable-classification.md` (public vs. private vs. component/kit vars across kits)
- `0003-waiver-ux.md` (inline comments vs. manifest)
- `0004-native-table-policy.md` (simple `<table>` policy & `<input type="date|time">` -> `date-components`)
- `0005-repo-packaging-layout.md` (workspace layout for core + truecanvas packages)
- `0006-truecanvas-go-nogo-and-provider.md` (Spikes a–e verdict, provider path, multi-kit `libraries`)
- `0007-multi-kit-ecosystem-and-compat.md` (23-kit compatibility matrix, v7-only kit guidance, non-`uikit` deprecated/private subpaths)

### 4. Dual-framework Truecanvas provider spike (Next.js 15+ and Vite 5+)
Test Spike (c) on both Next.js and Vite, explicitly verifying Assets panel preview styling and multi-kit `libraries` catalog discovery in both.

## Risks / Trade-offs

- [TS 6.0.x in `truecanvas@0.7.2` conflicts with `@gravity-ui/eslint-config@4.3.2` `<6.1.0` or `@typescript-eslint@8.57`] → Measure explicitly in Track A/B interop probe and record peer/override requirements in ADR.
- [Repos needing `markdown-editor`, `chartkit`, `blog-constructor`, `timeline`, or `graph` cannot upgrade to React 19 + `uikit` v8 for Truecanvas] → Audit and document exact peer blockers in ADR `0007` so prototyping adoption is scoped realistically.
- [Kit CSS files use non-`--g-` / non-`.g-` prefixes (`--pc-*`, `.pc-*`, `.gn-*`, `.dk-*`, `.g-aikit-*`)] → Extract variable and class prefixes per installed UI kit dynamically during Spike 1.2/1.3 rather than hardcoding a static list.
- [Truecanvas `0.7.1`/`0.7.2` changed internal `tokens.ts`, `catalog.ts`, or `host.tsx` compared to `0.7.0`] → Spike (e) diffs actual installed `node_modules/truecanvas` behavior and snapshots live MCP tools.

## Open Questions

The following stakeholder inputs are tracked for closure by Phase 0 exit (not blocking spike execution):
- Pilot repository identity and design-system CODEOWNERS team handle.
- Exact list of active `@gravity-ui/*` UI kits, v7/v8 split, styling approaches, and monorepo usage across target repos.
- Publishing registry (`npm`, GitHub Packages, or private registry).
- Team acceptance of Node 22 + React 19 + `uikit` v8 and Tailwind v4 alongside Gravity UI in production code for Truecanvas prototyping repos, plus default MCP mode (`strict` recommended vs. `sketch`) and Truecanvas upgrade owner.
