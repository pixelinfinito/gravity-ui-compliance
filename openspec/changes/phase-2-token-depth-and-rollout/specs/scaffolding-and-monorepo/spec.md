# Spec Delta

## Purpose

Enables self-serve multi-repo onboarding via the `gravity-ui-lint init` scaffolder and accurate per-workspace compliance checks across heterogeneous monorepos with distinct Gravity UI versions or lockfiles.

## ADDED Requirements

### Requirement: Self-serve repository scaffolder command
`gravity-ui-lint init` SHALL scaffold an adopting repository's standard 7-file core footprint (`eslint.config.js`, `.stylelintrc`, `.github/workflows/gravity-ui-compliance.yml`, `CODEOWNERS`, `gravity-ui-baseline.json`, `AGENTS.md` snippet merge, and selected agent hook configs) and, when Truecanvas prototyping is enabled, additionally scaffold `truecanvas.config.json`, agent MCP configs, `.gitignore` `routeDir` entry, and `truecanvas-gravity.css`.

#### Scenario: Scaffolding a new adopting repository cleanly
- **WHEN** a developer runs `gravity-ui-lint init` with target approver team, styling options, and agent clients
- **THEN** the CLI creates or merges the required configuration files without overwriting unrelated existing `AGENTS.md` content and verifies the resulting repo passes an initial lint check

### Requirement: Per-workspace registry resolution and CLI scoping for monorepos
The registry subsystem and `gravity-ui-lint` CLI SHALL support `--workspace <path>` and automatic workspace discovery so monorepos whose packages install different `@gravity-ui/uikit` majors (e.g., v7 in one app and v8 in another) resolve and cache an independent registry per workspace rather than assuming a single root version.

#### Scenario: Monorepo running uikit v7 in workspace A and uikit v8 in workspace B
- **WHEN** `gravity-ui-lint check` runs across a monorepo with `apps/legacy-admin` on `uikit` v7 and `apps/portal` on `uikit` v8
- **THEN** each workspace uses its own resolved registry so `<table>` suggests `Table` in `apps/legacy-admin` and `@gravity-ui/table` in `apps/portal`
