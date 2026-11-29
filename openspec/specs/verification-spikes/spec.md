# verification-spikes Specification

## Purpose

Defines reproducible Track A (Core Gravity multi-kit) and Track B (Truecanvas) Phase 0 verification spikes that test package internals and tool assumptions across the `@gravity-ui/*` ecosystem without building production rules.

## Requirements

### Requirement: Multi-kit lazy registry extraction spike across real v7 and v8 packages
The Phase 0 Track A harness SHALL extract a prototype registry from real installed `@gravity-ui/uikit` v7 (`7.51.1`) and v8 (`8.3.0`) sandboxes plus diverse UI kits (`navigation`, `table`, `components`, `date-components`, `normalized-list`, `charts`, `aikit`, `page-constructor`, `illustrations`, `dynamic-forms`, `icons`) and non-UI `@gravity-ui/*` packages without `postinstall` hooks.

#### Scenario: Extracting from missing-exports, subpath-export, and icon-metadata kits while ignoring non-UI packages
- **WHEN** the registry probe runs against installed kits including missing-`exports` packages (`@gravity-ui/navigation`, `@gravity-ui/illustrations`), subpath-export kits (`@gravity-ui/normalized-list/uikit`, `@gravity-ui/aikit/atoms`), `@gravity-ui/icons/metadata.json`, and non-UI packages (`@gravity-ui/eslint-config`, `@gravity-ui/uikit-themer`)
- **THEN** it classifies only UI kits, extracts exported components, kit-specific CSS variables and internal class prefixes (including `.g-*`, `.gn-*`, `.g-aikit-*`, `.pc-*`), and icon metadata while excluding non-UI packages

#### Scenario: Cache invalidation by lockfile hash without postinstall
- **WHEN** the registry extraction probe runs twice under an unchanged lockfile and once after lockfile content changes with `npm --ignore-scripts`
- **THEN** the second run reuses the cached artifact under `node_modules/.cache/gravity-ui-compliance/` and the third run regenerates it deterministically

### Requirement: Multi-kit v7-only peer compatibility verification
The Phase 0 Track A harness SHALL inspect peer dependency compatibility across all 23 published `@gravity-ui/*` UI kits and record which kits remain pinned to `@gravity-ui/uikit ^7` or `react <=18` (such as `markdown-editor`, `chartkit`, `blog-constructor`, `timeline`, and `graph`) alongside their impact on React 19 / Truecanvas adoption.

#### Scenario: Auditing v8 and React 19 peer conflicts across the 23 UI kits
- **WHEN** the compatibility probe evaluates peer dependency ranges for the full `@gravity-ui/*` UI kit matrix against `uikit@8.3.0` and `react@19`
- **THEN** it emits a machine-readable compatibility table separating v8/React 19-ready kits from v7-only or React 18-capped kits

### Requirement: CSS custom property classification verification
The Phase 0 Track A harness SHALL classify CSS custom properties extracted from installed `@gravity-ui/*` UI kits into public semantic tokens, private palette tokens (`--g-color-private-*`), internal calculation variables (`--_*`), and kit/component-level variables (`--g-button-*`, `--g-aikit-*`, `--pc-*`, etc.) cross-referenced against `@gravity-ui/uikit-themer`.

#### Scenario: Separating public semantic tokens from private and kit-specific component variables
- **WHEN** the token classification probe compares extracted CSS variables from `uikit` and companion UI kits against `@gravity-ui/uikit-themer` exports and package stylesheets
- **THEN** it outputs a classification report separating documented public tokens from private and internal variables and flagging ambiguous component-level variables for ADR sign-off

### Requirement: Reused base-tool and fixture compilation verification
The Phase 0 Track A harness SHALL verify that real v7 and v8 fixture sandboxes compile and lint cleanly with `tsc --noEmit`, `@gravity-ui/eslint-config` (`4.3.2` including `/a11y`), `@gravity-ui/stylelint-config` (`5.0.0`), and `@typescript-eslint/no-deprecated`, recording `/legacy` and non-`uikit` deprecated/internal subpath behavior (`dynamic-forms/deprecated`, `charts/migration/v1`, `markdown-editor/_/*`) plus TypeScript `6.0.x` peer compatibility.

#### Scenario: Detecting deprecated symbols and verifying v7 and v8 legacy subpaths
- **WHEN** the base-tool probe executes `tsc --noEmit`, ESLint with `@typescript-eslint/no-deprecated`, and Stylelint across the v7 and v8 fixture sandboxes
- **THEN** undeclared component props fail `tsc`, `@deprecated` JSDoc symbols fail `@typescript-eslint/no-deprecated`, `/legacy` and companion deprecated/private subpaths are recorded, and any TypeScript version conflict is reported

### Requirement: Truecanvas multi-kit catalog libraries discovery spike
The Phase 0 Track B harness SHALL verify on pinned `truecanvas@0.7.2` whether the undocumented `libraries` configuration key reaches Truecanvas `Catalog` for `@gravity-ui/uikit` v8, companion root kits (`navigation`, `components`, `date-components`, `aikit`), and subpath specifiers (`@gravity-ui/normalized-list/uikit`, `@gravity-ui/aikit/atoms`).

#### Scenario: Scanning multiple Gravity UI kits and subpath specifiers via libraries config
- **WHEN** Spike (a) configures `truecanvas.config.json` with `libraries` listing `@gravity-ui/uikit`, `@gravity-ui/navigation`, `@gravity-ui/components`, `@gravity-ui/date-components`, and a subpath specifier
- **THEN** the spike records binary pass/fail results per package and subpath, the exact discovered component list, and whether union props (`view`, `size`) populate inspector controls

### Requirement: Truecanvas token bridge scan reach and swatch rendering spike
The Phase 0 Track B harness SHALL verify on pinned `truecanvas@0.7.2` whether a generated `truecanvas-gravity.css` file containing resolved per-theme literal values is discovered within Truecanvas's 40-file CSS scan limit and renders non-blank swatches and picker options in both light and dark themes.

#### Scenario: Token bridge placement and theme swatches
- **WHEN** Spike (b) places `truecanvas-gravity.css` with `@theme` (`--color-*: initial;`), `:root`, and `[data-theme="dark"]` resolved values into a test app
- **THEN** the spike records whether `get_design_tokens` returns only mapped Gravity tokens (suppressing default Tailwind palette fallback) and whether color, radius, shadow, text-size, and font pickers render resolved values in light and dark modes

### Requirement: Truecanvas Gravity Provider and Assets preview spike
The Phase 0 Track B harness SHALL evaluate the three candidate Gravity `<Provider>` integration paths—(a) Next.js root layout wrapper, (b) per-frame `<GravityCanvasProvider>` root-child wrapper, and (c) upstream frame-wrapper PR—on pinned `truecanvas@0.7.2` for both canvas frames and Assets panel previews.

#### Scenario: Evaluating provider paths across frames and Assets previews
- **WHEN** Spike (c) renders Gravity UI v8 components in canvas frames and the Assets preview panel with `data-theme` attribute dark mode
- **THEN** the spike records which paths style frames correctly, whether Assets previews render styled or unstyled, and whether a fork-free path exists

### Requirement: Truecanvas rollback safety spike
The Phase 0 Track B harness SHALL verify on pinned `truecanvas@0.7.2` whether Truecanvas `undo` can revert an intervening human edit after an agent MCP call and whether snapshot-based file restoration preserves concurrent human edits while the Truecanvas editor is open.

#### Scenario: Concurrent human edit during agent rollback
- **WHEN** Spike (d) simulates an agent MCP edit followed by a human file edit and then tests both Truecanvas `undo` and snapshot-based rollback
- **THEN** the spike records whether `undo` destroys the human edit and whether snapshot restoration cleanly reverts only the agent-touched file state without corrupting the live editor session

### Requirement: Truecanvas Gap 1 and Gap 2 regression verification
The Phase 0 Track B harness SHALL re-verify on pinned `truecanvas@0.7.2` the exact MCP tool inventory (including `install_library` and `add_shadcn_components`), Basics panel raw HTML templates, `STARTER_CANVAS` inline styles, and generated `routeDir` header behavior.

#### Scenario: Capturing pinned MCP tool snapshot and gap status
- **WHEN** Spike (e) inspects `truecanvas@0.7.2` MCP tools, Basics panel insertions, and scaffolded files
- **THEN** it saves a canonical JSON snapshot of exposed MCP tool names and records whether Gaps 1 through 5 changed between `0.7.0` and `0.7.2`
