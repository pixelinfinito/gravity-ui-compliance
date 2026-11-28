# Spec Delta

## Purpose

Provides the Gravity-to-Truecanvas CSS token bridge, CI staleness verification, attribute-driven Gravity `<Provider>` integration, Truecanvas starter bundle, and prototyping documentation.

## ADDED Requirements

### Requirement: Generated Tailwind v4 Gravity token bridge within 40-file CSS scan reach
`gravity-ui-lint sync-registry --truecanvas` SHALL generate a committed, CODEOWNERS-protected `truecanvas-gravity.css` placed within Truecanvas's 40-file CSS scan reach containing a Tailwind v4 `@theme` block with `--color-*: initial;` plus `:root` and `[data-theme="dark"]` blocks using resolved literal values per theme for colors, radius, shadow, text sizes, and fonts.

#### Scenario: Rendering non-blank Gravity swatches and suppressing Tailwind defaults
- **WHEN** a prototyping repo runs `gravity-ui-lint sync-registry --truecanvas` and opens Truecanvas
- **THEN** `truecanvas-gravity.css` suppresses Tailwind's default palette, renders resolved Gravity color/radius/shadow/text-size/font swatches in light and dark modes, and avoids blank `var(--g-color-*)` swatches

### Requirement: CI token bridge staleness check
CI SHALL verify that the committed `truecanvas-gravity.css` matches the repository's current lockfile hash and generated bridge output, failing the build if the bridge is stale.

#### Scenario: Upgrading uikit without regenerating the token bridge
- **WHEN** a pull request upgrades `@gravity-ui/uikit` in the lockfile without re-running `gravity-ui-lint sync-registry --truecanvas`
- **THEN** the stale-bridge CI check fails and instructs the author to regenerate `truecanvas-gravity.css`

### Requirement: Attribute-driven Gravity Provider theme wrapper
The companion package SHALL implement the Gravity `<Provider>` integration selected in Phase 0 ADR `0006` (Next.js root-layout theme-sync helper, per-frame `<GravityCanvasProvider>` paired with a gate-tier root-child rule, or upstream wrapper hook) wired to `truecanvas.config.json` `darkMode: { strategy: "attribute", attribute: "data-theme", value: "dark", lightValue: "light" }`, mapping `data-theme` to `<Provider theme={...}>` without manually toggling `.g-root_theme_*` classes.

#### Scenario: Toggling dark mode inside Truecanvas frames
- **WHEN** a designer toggles light and dark mode in Truecanvas
- **THEN** the `data-theme` attribute change updates Gravity's `<Provider theme={...}>` cleanly and renders Gravity UI v8 components with accurate light/dark styling

### Requirement: Automatic multi-kit libraries discovery and v7-only compatibility warnings
`gravity-ui-lint sync-registry --truecanvas` SHALL enumerate all installed UI `@gravity-ui/*` kits (and Phase 0-verified React subpath specifiers) to keep `truecanvas.config.json` `libraries` complete, and SHALL emit an explicit compatibility warning when an installed kit pins `@gravity-ui/uikit ^7` or `react <=18` (such as `markdown-editor`, `chartkit`, `blog-constructor`, `timeline`, or `graph`).

#### Scenario: Detecting companion UI kits and flagging v7-only kit conflicts
- **WHEN** `gravity-ui-lint sync-registry --truecanvas` runs in a prototyping repo installing `@gravity-ui/uikit` v8, `@gravity-ui/components`, `@gravity-ui/date-components`, and `@gravity-ui/markdown-editor`
- **THEN** it includes the v8 UI kits in the recommended `libraries` list and warns that `@gravity-ui/markdown-editor` declares a `uikit ^7` peer conflict with Truecanvas's React 19 / `uikit` v8 stack

### Requirement: Truecanvas starter bundle
The package SHALL ship a Truecanvas starter bundle containing `truecanvas.config.json` (pinned version, `libraries` listing `@gravity-ui/uikit` and companion packages, attribute `darkMode`), agent MCP configs wired to `gravity-ui-lint truecanvas-mcp`, a `.gitignore` entry for `routeDir`, a `"canvas"` script running Truecanvas alongside `watch`, and a Gravity-compliant starter `.canvas.tsx`.

#### Scenario: Onboarding a prototyping repo without bypassing the proxy
- **WHEN** a team applies the Truecanvas starter bundle
- **THEN** committed `.mcp.json` and editor MCP configs route through `gravity-ui-lint truecanvas-mcp`, generated `routeDir` is gitignored, and the starter frame passes gate-tier lint with zero violations

### Requirement: Truecanvas prototyping documentation
The package SHALL ship `docs/truecanvas-prototyping.md` documenting Node 22 / React 19 / `uikit` v8 setup, why the MCP proxy is feedback-only rather than a gate, why teams MUST NOT run `npx truecanvas connect`, the Tailwind-in-production trade-off, light/dark-only picker limits, and Assets preview troubleshooting.

#### Scenario: Documenting prototyping constraints and non-gate boundaries
- **WHEN** a developer reads `docs/truecanvas-prototyping.md`
- **THEN** the guide covers strict vs. sketch modes, `watch`, token bridge limitations, and why pre-commit hooks, agent stop hooks, and CI remain the enforcement gate
