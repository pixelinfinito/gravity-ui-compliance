# Spec Delta

## Purpose

Provides lazy, lockfile-hashed extraction of CSS tokens, internal class prefixes, component exports, and polymorphic `<Button>` prop sets scoped strictly to the Gravity packages and design-system package named in the consumer policy.

## ADDED Requirements

### Requirement: Lazy lockfile-hashed registry generation without postinstall
The registry subsystem SHALL build package metadata lazily on the first compliance run or `gravity-ui-lint sync-registry` call, caching deterministic JSON under `node_modules/.cache/gravity-ui-compliance/` keyed by lockfile and policy hash without npm `postinstall` hooks.

#### Scenario: Running under --ignore-scripts and regenerating on lockfile change
- **WHEN** `gravity-ui-lint` runs twice under `--ignore-scripts` with an unchanged lockfile and once after the lockfile changes
- **THEN** the second run reuses the cached registry and the third run regenerates it deterministically

### Requirement: Policy-scoped Gravity and design-system export extraction
The registry subsystem SHALL extract exported component names from the Gravity packages listed in the policy's allowlist, extract the declared prop name set for polymorphic-generic `<Button>`, and extract public component exports from the policy's design-system package.

#### Scenario: Extracting exports for policy-named packages and the design-system wrapper
- **WHEN** the registry runs against a policy naming `@gravity-ui/uikit` and a local design-system package
- **THEN** it indexes the design-system package's public exports for rule suggestions and extracts `@gravity-ui/uikit` exports plus `<Button>` declared prop names without scanning unlisted packages

### Requirement: Policy-scoped CSS token and class-prefix extraction
The registry subsystem SHALL scan built stylesheets only for the Gravity packages declared in the policy allowlist to extract declared CSS custom properties, token prefixes, and internal class prefixes.

#### Scenario: Extracting tokens and class prefixes from policy-listed Gravity packages
- **WHEN** the registry extracts stylesheet metadata for a policy listing `@gravity-ui/uikit`
- **THEN** it emits the exact declared CSS variables and internal class prefixes (such as `.g-*`) for `no-unknown-tokens` and `no-unsafe-overrides`
