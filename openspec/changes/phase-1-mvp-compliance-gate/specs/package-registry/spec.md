# Spec Delta

## Purpose

Provides lazy, deterministic extraction of installed `@gravity-ui/*` visual/UI kit exports, CSS custom properties, icon metadata, per-kit internal class prefixes, and native-element mappings cached by lockfile hash.

## ADDED Requirements

### Requirement: Lazy lockfile-hashed registry generation without postinstall
The registry subsystem SHALL generate package metadata lazily on the first compliance run or explicit `gravity-ui-lint sync-registry` invocation and cache it under `node_modules/.cache/gravity-ui-compliance/` keyed by lockfile hash, without relying on npm `postinstall` hooks.

#### Scenario: Running under --ignore-scripts or pnpm v10 defaults
- **WHEN** a repository installs `@pixelinfinito/gravity-ui-compliance` with lifecycle scripts disabled and runs `gravity-ui-lint`
- **THEN** the registry builds on demand from `node_modules/@gravity-ui/*`, caches the result by lockfile hash, and reuses the cache on subsequent runs while the lockfile is unchanged

#### Scenario: Regenerating after dependency updates
- **WHEN** the repository lockfile changes after upgrading a `@gravity-ui/*` package
- **THEN** the next compliance run detects the hash mismatch and regenerates the cached registry deterministically

### Requirement: UI-kit classification and non-UI package exclusion
The registry subsystem SHALL classify installed `@gravity-ui/*` packages so only visual/UI component, icon, and illustration kits are indexed, excluding backend, i18n, build, and lint tooling packages (such as `nodekit`, `expresskit`, `postgreskit`, `eslint-config`, `stylelint-config`, `i18n-*`, and `uikit-themer`), while supporting explicit per-repo include/ignore overrides.

#### Scenario: Ignoring backend and lint tooling packages in node_modules
- **WHEN** a repository installs `@gravity-ui/uikit`, `@gravity-ui/eslint-config`, `@gravity-ui/nodekit`, and `@gravity-ui/uikit-themer`
- **THEN** the registry indexes `@gravity-ui/uikit` components and tokens and excludes `@gravity-ui/eslint-config`, `@gravity-ui/nodekit`, and `@gravity-ui/uikit-themer` from component exports

### Requirement: Multi-kit root, subpath, and icon metadata extraction
The registry subsystem SHALL inspect every installed UI `@gravity-ui/*` kit across root and public React subpath exports (`./react`, `./uikit`, `./atoms`, `./view`, `./pages/*`, skipping internal `./_/*`), fall back to `types`/`main` scanning when `package.json#exports` is absent (`navigation`, `illustrations`, `onboarding`, `react-data-table`), extract declared prop name sets for polymorphic-generic components (including `@gravity-ui/uikit` `Button`) whose generic prop signatures bypass TypeScript excess-property checks, and ingest `@gravity-ui/icons/metadata.json` when present.

#### Scenario: Extracting from missing-exports, subpath-export, and polymorphic-prop UI kits
- **WHEN** the registry runs in a repository installing `@gravity-ui/uikit`, `@gravity-ui/navigation`, `@gravity-ui/illustrations`, `@gravity-ui/normalized-list`, `@gravity-ui/aikit`, and `@gravity-ui/icons`
- **THEN** it extracts root and subpath React component names, declared prop names for polymorphic-generic components such as `Button`, and structured icon metadata from `@gravity-ui/icons/metadata.json` without hardcoding package paths

### Requirement: Per-kit CSS token and internal class-prefix extraction
The registry subsystem SHALL scan built stylesheets of every installed UI `@gravity-ui/*` kit to extract declared CSS custom properties, CSS variable prefixes, and internal BEM class prefixes (including `.g-*`, `.gn-*`, `.pc-*`, `.bc-*`, `.dk-*`, `.g-aikit-*`, `.g-md-*`, `.g-date-*`, and `--pc-*`).

#### Scenario: Discovering non-uikit CSS variable and class prefixes
- **WHEN** a repository installs `@gravity-ui/navigation`, `@gravity-ui/aikit`, and `@gravity-ui/page-constructor`
- **THEN** the registry records each kit's CSS custom properties and internal class prefixes (`.gn-*`, `.g-aikit-*`, `.pc-*`) dynamically for token and override rules

### Requirement: Version-aware and kit-aware native-element replacement mapping
The registry subsystem SHALL expose a short, hand-maintained native-element mapping aware of `@gravity-ui/uikit` v7 versus v8 and companion UI kits: mapping `table` to `Table` on v7 and `@gravity-ui/table` on v8, and resolving polymorphic `<input type>` targets including `date`, `time`, `datetime-local`, and `month` to `@gravity-ui/date-components` (`DatePicker` / `DateField`).

#### Scenario: Resolving table and date-input replacements across uikit majors and companion kits
- **WHEN** the registry is queried for `table` and `input[type="date"]` in a v8 repository versus a v7 repository
- **THEN** `table` resolves to `@gravity-ui/table` on v8 and `Table` on v7, and `input[type="date"]` resolves to `DatePicker` / `DateField` from `@gravity-ui/date-components`
