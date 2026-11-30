# package-registry Specification

## Purpose

Provides lazy, lockfile-hashed extraction of CSS tokens, internal class prefixes, component exports, and polymorphic `<Button>` prop sets scoped strictly to the Gravity packages and design-system package named in the consumer policy.

## Requirements

### Requirement: Lazy lockfile-hashed registry generation without postinstall
The registry subsystem SHALL build package metadata lazily on the first compliance run or `gravity-ui-lint sync-registry` call, caching deterministic JSON under `node_modules/.cache/gravity-ui-compliance/` keyed by lockfile, policy, and design-system public-export input hashes (or refreshing workspace exports independently) without npm `postinstall` hooks.

#### Scenario: Running under --ignore-scripts and regenerating on lockfile or design-system export changes
- **WHEN** `gravity-ui-lint` runs twice under `--ignore-scripts` with unchanged inputs, once after renaming a local design-system export without modifying lockfile or policy, and once after changing the lockfile
- **THEN** the second run reuses the cached registry while both the design-system export edit and the lockfile change invalidate and refresh the registry deterministically

### Requirement: Policy-scoped Gravity and design-system export extraction
The registry subsystem SHALL extract exported component names from the Gravity packages listed in the policy's allowlist, extract the declared prop name set for polymorphic-generic Gravity `<Button>`, and extract public exports and wrapper prop contracts (distinguishing transparent re-exports from custom wrappers) from the policy's design-system package.

#### Scenario: Extracting exports and prop contracts for policy-named packages and the design-system wrapper
- **WHEN** the registry runs against a policy naming `@gravity-ui/uikit` and a local design-system package exporting both a transparent re-export and a custom wrapper `<Button>`
- **THEN** it indexes design-system export names and wrapper prop contracts alongside `@gravity-ui/uikit` exports and Gravity `<Button>` declared props without scanning unlisted packages

### Requirement: Policy-scoped CSS token and class-prefix extraction
The registry subsystem SHALL scan built stylesheets only for the Gravity packages declared in the policy allowlist to extract declared CSS custom properties, token prefixes, and internal class prefixes.

#### Scenario: Extracting tokens and class prefixes from policy-listed Gravity packages
- **WHEN** the registry extracts stylesheet metadata for a policy listing `@gravity-ui/uikit`
- **THEN** it emits the exact declared CSS variables and internal class prefixes (such as `.g-*`) for `no-unknown-tokens` and `no-unsafe-overrides`
