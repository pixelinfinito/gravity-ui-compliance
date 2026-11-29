# ADR 0001: Multi-Kit Lazy Registry Extraction & UI-Package Classifier Contract

- **Status:** Proposed (Phase 0 verified; awaiting stakeholder sign-off)
- **Date:** 2026-11-28
- **Evidence:** [`spikes/phase-0/scripts/probe-registry.mjs`](../../spikes/phase-0/scripts/probe-registry.mjs), [`spikes/phase-0/outputs/registry-gravity-v7.json`](../../spikes/phase-0/outputs/registry-gravity-v7.json), [`spikes/phase-0/outputs/registry-gravity-v8.json`](../../spikes/phase-0/outputs/registry-gravity-v8.json)

## Context

The `@gravity-ui/*` npm scope contains 66 published packages: 23 visual/UI kits and 43 backend, build, i18n, and lint/tooling packages (`nodekit`, `expresskit`, `postgreskit`, `eslint-config`, `stylelint-config`, `uikit-themer`, `i18n`, `date-utils`, etc.). Live verification across real v7 (`@gravity-ui/uikit@7.51.1`) and v8 (`@gravity-ui/uikit@8.3.0`) multi-kit sandboxes also surfaced five distinct packaging patterns across UI kits:

1. **Standard `package.json#exports` root + subpaths** (`uikit`, `components`, `table`, `date-components`, `charts`, `chartkit`, `aikit`, `page-constructor`, `dynamic-forms`, `markdown-editor`, `normalized-list`, `yagr`).
2. **Missing `package.json#exports`** (`navigation`, `illustrations`, `onboarding`, `react-data-table`), including `@gravity-ui/illustrations@3.0.0`, which omits `exports`, `main`, AND `types` and ships root `index.d.ts` + `.scss` stylesheets (`styles/styles.scss`, `styles/theme.scss`).
3. **Subpath React/UI entrypoints** (`@gravity-ui/normalized-list/uikit`, `@gravity-ui/aikit/atoms`, `@gravity-ui/yagr/react`, `@gravity-ui/markdown-editor/view`, `@gravity-ui/chartkit/*`). Note that `@gravity-ui/yagr@5.3.1` declares no `react` peer dependency at root and exposes React integration exclusively via `./react`.
4. **Metadata-driven icon catalog** (`@gravity-ui/icons@2.24.0` ships `./metadata.json` with 816 icons including `name`, `svgName`, `componentName`, `style`, and `categories`).
5. **CSS Modules hashed class names** (`@gravity-ui/navigation@7.1.4` and `8.0.4` emit `.Settings-module__gn-settings___RP-Ow`, where logical BEM prefixes `.gn-*` are wrapped inside `*-module__<logical>___<hash>`).

Hardcoding static component/token lists breaks across v7/v8 upgrades, while `postinstall` hooks break under `--ignore-scripts` and strict supply-chain CI policies.

## Decision

Adopt a **lazy, lockfile-hashed, zero-`postinstall` registry extractor** in `@pixelinfinito/gravity-ui-compliance/registry` with four deterministic stages:

1. **UI-Package Classifier (`classifyGravityPackage`)**
   - Scans installed `node_modules/@gravity-ui/*` packages (tracking `directDependency` vs. transitive).
   - Applies an explicit non-UI blocklist first (`eslint-config`, `stylelint-config`, `uikit-themer`, `i18n`, `date-utils`, `axios-wrapper`, `nodekit`, `expresskit`, `postgreskit`, `babel-preset`, `tsconfig`, `prettier-config`, `app-builder`, `gulp-utils`, `data-source`, etc.).
   - Classifies a package as a **UI kit** if any of the following hold:
     - Core visual kit (`@gravity-ui/uikit`, `@gravity-ui/icons`, `@gravity-ui/illustrations`), OR
     - Declares `@gravity-ui/uikit`, `react`, or `react-dom` in `peerDependencies` or `dependencies`, OR
     - Declares a React/UIKit subpath export (`./react`, `./react/*`, `./uikit`), OR
     - Ships `.css`/`.scss` files alongside UI/component/chart keywords.
   - All other `@gravity-ui/*` packages are recorded under `excludedPackages` with their reason and excluded from component/CSS compliance rules.

2. **Multi-Strategy Component & Subpath Extractor**
   - **Exports-map strategy:** Iterate sorted `package.json#exports` keys; separate `internalSubpaths` (`./_/*`), `deprecatedSubpaths` (`./legacy`, `./deprecated`, `./migration/*`), `styleSubpaths` (`.css`/`.scss`/`./styles/*`), and public component subpaths. Parse `.d.ts` declarations and `export *` / named re-exports recursively (bounded depth) to emit sorted PascalCase component lists and `@deprecated` JSDoc symbols.
   - **Missing-`exports` fallback:** Resolve `types` -> `typings` -> `module` -> `main` -> root `index.d.ts` (handles `navigation` directory `main: "build/cjs"` and `illustrations` zero-field root `index.d.ts`).
   - **Icon metadata fast path:** Read `@gravity-ui/icons/metadata.json` directly (816 icons in `< 5 ms`) instead of scanning 816 `.d.ts` files, falling back to export-name scanning only if `metadata.json` is absent.
   - **Declared prop-set extraction for polymorphic-generic components:** For components whose `.d.ts` signature uses a generic props parameter that suppresses TypeScript excess-property checks (specifically `@gravity-ui/uikit` `Button` in v7 and v8), extract the component's declared prop name set (`view`, `size`, `pin`, `width`, `selected`, `disabled`, `loading`, `href`, `target`, `component`, `extraProps`, `qa`, etc.) so Phase 1 `valid-component-props` can reject undeclared JSX attributes at lint time.

3. **Per-Kit CSS Variable & Internal Class-Prefix Extractor**
   - Scan shipped `.css` files (falling back to `.scss` when a kit ships only SCSS, as verified on `@gravity-ui/illustrations@3.0.0`).
   - Extract declared custom properties (`--*`), referenced custom properties (`var(--*)`), and class selectors.
   - Unwrap CSS Module hashed identifiers (`^[A-Za-z0-9_-]+-module__([a-zA-Z][a-zA-Z0-9_-]*?)___[A-Za-z0-9_-]+$`) so `.gn-*` in `@gravity-ui/navigation` is extracted alongside `.g-*`, `.gc-*`, `.gt-*`, `.g-aikit-*`, `.g-md-*`, `.g-nl-*`, `.g-date-*`, `.pc-*`, `.df-*`, `.gcharts-*`, `.chartkit-*`, and `.yagr-*`.

4. **Lockfile-Hash Caching (No `postinstall`)**
   - Compute `cacheKey = sha256(extractorVersion + ":" + lockfileName + ":" + sha256(lockfileBytes)).slice(0, 16)` using the nearest `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, or fallback `package.json`.
   - Store deterministic sorted JSON at `<workspace>/node_modules/.cache/gravity-ui-compliance/registry-<cacheKey>.json`.
   - Extract lazily on first lint/CLI invocation; verified 100% cache hit on repeat run, immediate invalidation on lockfile change, and byte-identical determinism across runs under `npm install --ignore-scripts`.

## Rejected Alternatives

- **`postinstall` generation hook:** Rejected because enterprise/CI environments frequently run `npm ci --ignore-scripts` and pnpm v10 blocks lifecycle scripts by default.
- **Static hardcoded component/token snapshot shipped in the linter:** Rejected because `uikit` v7 (`7.51.1`: 101 components, 681 vars) vs. v8 (`8.3.0`: 104 components, 708 vars) and companion kits diverge continuously.
- **Running full `tsc` TypeChecker on every lint startup:** Rejected for registry extraction latency; `.d.ts` AST/regex traversal + `metadata.json` + lockfile cache runs in milliseconds while full type-checking remains `tsc --noEmit`'s job.

## Downstream Phase 1–3 Contracts

- **Phase 1 (`package-registry`, `gate-lint-rules`):**
  - Export `loadRegistry(workspaceRoot, options?)` from `@pixelinfinito/gravity-ui-compliance/registry` returning the `schemaVersion: "1.0.0"` JSON structure verified in `registry-gravity-v7.json` / `registry-gravity-v8.json`.
  - Feed `uiKits[*].css.internalClassPrefixes` dynamically into `no-unsafe-overrides` (blocking overrides of `.g-*`, `.gn-*`, `.gc-*`, `.gt-*`, `.g-aikit-*`, `.pc-*`, etc. per installed kit).
  - Feed `uiKits[*].css.declaredCssVariables` into `no-unknown-tokens`.
  - Feed extracted declared prop sets for polymorphic-generic components (such as `Button`) into the Phase 1 `valid-component-props` ESLint rule (ADR `0007`).
- **Phase 1b (`truecanvas-token-bridge`, `truecanvas-mcp-proxy`):**
  - Use `uiKits['@gravity-ui/icons'].iconsMetadata` to power `search_gravity_icons`.
  - Use `classifyGravityPackage` + ADR `0007` compatibility metadata to auto-populate `truecanvas.config.json#libraries`.
- **Phase 2 (`scaffolding-and-monorepo`, `token-and-api-depth-rules`):**
  - Resolve nearest workspace `node_modules` and lockfile per `--workspace <path>` for heterogeneous monorepos.
  - Feed `deprecatedSubpaths` and `internalSubpaths` into `no-deprecated-api`.
- **Phase 3 (`advisory-heuristics`):**
  - Cross-reference installed `uiKits` against the 23-kit Gravity ecosystem catalog in `no-component-reimplementation`.
