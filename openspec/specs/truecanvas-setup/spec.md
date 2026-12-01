# truecanvas-setup Specification

## Purpose

Defines the slim Truecanvas companion setup: exact pinned Truecanvas peer dependency, design-system `libraries` wiring, attribute-driven Gravity `<Provider>`, compliant starter canvas, prototyping docs, and production-build isolation.

## Requirements

### Requirement: Exact pinned Truecanvas peer dependency
`@pixelinfinito/gravity-ui-compliance-truecanvas` SHALL declare the exact supported Truecanvas version (`0.7.2`) as a peer dependency so unreviewed pre-1.0 Truecanvas updates cannot silently break companion integrations.

#### Scenario: Installing against an unsupported Truecanvas version
- **WHEN** a repository installs a Truecanvas version other than the pinned peer version alongside `@pixelinfinito/gravity-ui-compliance-truecanvas`
- **THEN** package manager peer validation and companion startup checks flag the version mismatch

### Requirement: Design-system package libraries configuration
Truecanvas prototyping setup SHALL configure `truecanvas.config.json#libraries` to point at the design-system package named in the consumer policy rather than listing direct `@gravity-ui/*` packages.

#### Scenario: Discovering wrapped components in Truecanvas catalog
- **WHEN** `truecanvas.config.json#libraries` references the policy's design-system package
- **THEN** Truecanvas `Catalog` discovers the design-system package's exported components without exposing direct `@gravity-ui/*` imports

### Requirement: Attribute-driven Gravity Provider theme wrapper
The companion package SHALL provide a `<GravityCanvasProvider>` theme-sync wrapper driven by `truecanvas.config.json` `darkMode: { strategy: "attribute", attribute: "data-theme", value: "dark", lightValue: "light" }`, updating Gravity `<ThemeProvider>` cleanly without manual `.g-root_theme_*` toggling.

#### Scenario: Toggling light and dark themes in a Truecanvas frame
- **WHEN** Truecanvas switches `data-theme` between `light` and `dark` on `document.documentElement`
- **THEN** `<GravityCanvasProvider>` updates Gravity's `<ThemeProvider>` and renders wrapped components in the active theme

### Requirement: Policy-compliant starter canvas bundle
The companion package SHALL ship a starter bundle containing a neutral `truecanvas.config.json` template, `.gitignore` entry for `routeDir`, a `"canvas"` script running Truecanvas with `watch`, and a starter `.canvas.tsx` that passes Phase 1 gate checks.

#### Scenario: Validating the starter canvas with the Phase 1 gate
- **WHEN** `gravity-ui-lint check` runs against the starter `.canvas.tsx` under a neutral wrapper-mode policy
- **THEN** the starter canvas passes with zero gate-tier violations

### Requirement: Zero Truecanvas code in production builds
The consumer's production build SHALL contain no Truecanvas runtime modules, generated `routeDir` files, `.canvas.tsx` files, or dev-only overlay helpers.

#### Scenario: Auditing production build artifacts
- **WHEN** a consumer generates Truecanvas's `routeDir` on disk and then runs its production build (`next build` or `vite build`)
- **THEN** build output verification inspects both the production route manifest and emitted bundles and confirms zero `truecanvas` modules, `routeDir` routes/bundles, `.canvas.tsx` modules, or dev overlays are emitted

### Requirement: Slim Truecanvas prototyping documentation
The companion package SHALL ship `docs/truecanvas-prototyping.md` documenting Node 22+ and React 19 requirements, `libraries` setup for a design-system package, `<GravityCanvasProvider>`, `watch`, production-build isolation, and Assets preview notes.

#### Scenario: Reviewing prototyping setup documentation
- **WHEN** a developer reads `docs/truecanvas-prototyping.md`
- **THEN** the guide covers wrapper-mode setup, `watch` feedback, why Phase 1 hooks/CI remain the enforcement gate, and Vite vs. Next.js Assets preview behavior
