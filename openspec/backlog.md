# OpenSpec Deferred Requirements Backlog

This backlog records every requirement removed or deferred when re-scoping the Gravity UI Compliance Engine to a generic, policy-driven dev tool ([ADR 0008](../docs/adr/0008-policy-driven-engine.md)). No requirement is dropped silently: each entry names its original change, capability, and the concrete trigger that revives it.

---

## From `phase-1-mvp-compliance-gate`

### Capability: `baseline-ceiling` (all 3 requirements)

| Requirement | Revival Trigger |
| --- | --- |
| **Line-shift-resilient committed baseline format** (`gravity-ui-baseline.json` keyed by `(file, rule, fingerprint/count)`) | An adopting consumer brings a legacy codebase that cannot reach zero violations on day one. |
| **Baseline initialization and update commands** (`gravity-ui-lint baseline init` and `baseline update`) | Same as above: a legacy consumer requires grandfathering existing violations. |
| **Frictionless monotonic reduction and guarded baseline increases** (auto-allow shrinkage, block unauthorized additions/increases in CI) | Same as above: once a committed baseline file is introduced for a legacy consumer. |

### Capability: `exception-governance` (5 of 6 requirements; raw disable ban moved into `gate-lint-rules`)

| Requirement | Revival Trigger |
| --- | --- |
| **Structured time-limited waiver format with required metadata** (reason, `YYYY-MM-DD` expiry, `@owner` in manifest or structured comments) | A greenfield consumer hits a legitimate compliance exception that cannot be resolved by extending its design-system package, or a second consumer requires time-limited waivers. |
| **Base-branch set-diff human approval for new or swapped exceptions** (prevent 1-for-1 waiver swap-outs without reviewer approval) | Triggered alongside structured waivers once waivers are enabled. |
| **Config protection without blocking routine dependency updates** (`CODEOWNERS` template protecting compliance/agent configs while excluding `package.json`) | A second consumer repository onboards or a consumer requests standardized `CODEOWNERS` governance templates. |
| **Deterministic PR expiry checks and scheduled repo-wide expiry alerts** (`--as-of <date>` touched-file expiry checks + scheduled issue alerts) | Triggered alongside structured waivers once time-limited exceptions exist. |
| **Structured exception reporting** (`gravity-ui-lint exceptions report` + active exception inventory in JSON report) | Triggered alongside structured waivers once active exceptions are tracked. |

### Capability: `package-registry` (2 full requirements + icon metadata ingestion scope)

| Requirement | Revival Trigger |
| --- | --- |
| **UI-kit classification and non-UI package exclusion** (auto-classifying all installed `@gravity-ui/*` packages into UI vs. non-UI with include/ignore overrides) | A consumer drops an explicit package allowlist and adopts broad auto-discovery across mixed UI and backend `@gravity-ui/*` packages. |
| **Version-aware and kit-aware native-element replacement mapping** (ADR `0004` built-in v7/v8 `table` and `input[type="date|time"]` → `@gravity-ui/date-components` mapping table) | A direct-import consumer (non-wrapper mode) onboards without a design-system package and requests built-in `@gravity-ui/*` replacement suggestions. |
| **Structured `@gravity-ui/icons/metadata.json` icon index ingestion** (extracting icon names, keywords, and categories into the registry) | Revived alongside `search_gravity_icons` when `truecanvas-mcp-proxy` is activated, or when a consumer requires structured icon-catalog lookups in the registry. |

### Capability: `gate-lint-rules` (Tailwind-specific and `components.json` scopes removed)

| Requirement / Scope | Revival Trigger |
| --- | --- |
| **Tailwind default palette and arbitrary color utility checks** (`bg-white`, `text-neutral-700`, `bg-[#...]`, mapped Gravity token class exemptions) | A consumer enables Tailwind CSS alongside Gravity UI. |
| **shadcn/ui `components.json` artifact rejection** (failing CI/pre-commit when `components.json` is added alongside competing UI scaffolding) | A consumer guards against shadcn/ui scaffolding or revives `truecanvas-mcp-proxy` (`add_shadcn_components` blocking). |

### Capability: `cli-and-distribution` (2 full requirements + multi-repo templates & full-CI latency SLA)

| Requirement | Revival Trigger |
| --- | --- |
| **Reusable multi-repo CI workflows and templates** (parameterized `workflow_call` GitHub Actions workflow, scheduled expiry workflow, Husky/Lefthook multi-repo variants, `CODEOWNERS` template, multi-client agent bundle) | A second consumer repository onboards and needs shared cross-repo workflow distribution. |
| **Strict SemVer rollout guarantees** (minor-release warn-only staging, major-release error promotion, `< 2%` pilot FP multi-repo rollout gate) | External or multi-team publishing where automated dependency updates (Renovate/Dependabot) must not break on minor bumps. |
| **Full-CI repo-wide runtime target (`< 2 min` SLA)** (formal repo-wide CI latency guarantee beyond Phase 1's `< 10 s` changed-file fast path) | A large multi-package or legacy consumer codebase requires a formal repo-wide CI runtime SLA. |
| **Core self-serve documentation set** (`docs/rules/<rule>.md` per rule, `docs/configuration.md`, `docs/exceptions-and-baseline.md`, `docs/agent-setup.md`, `docs/upgrading.md`, `CHANGELOG.md`, `docs/contributing.md`) | A second consumer team needs to self-serve onboard without direct pairing. |

---

## From `phase-1b-truecanvas-prototyping`

### Capability: `truecanvas-mcp-proxy` (6 of 7 requirements; exact pinned Truecanvas peer moved into `truecanvas-setup`)

**Revival trigger:** Agents editing Truecanvas canvases over MCP repeatedly produce compliance violations that pre-commit hooks, agent stop hooks, and `truecanvas-live-watch` fail to steer efficiently in practice.

**Preserved Phase 0 evidence to reuse on revival:**
- Live rollback spike script: [`spikes/phase-0/scripts/spike-d-e-live.mjs`](../spikes/phase-0/scripts/spike-d-e-live.mjs)
- Live rollback output: [`spikes/phase-0/outputs/spike-d-rollback.json`](../spikes/phase-0/outputs/spike-d-rollback.json)
- Canonical `truecanvas@0.7.2` MCP tool snapshot (49 tools): [`spikes/phase-0/truecanvas-0.7.2-tools.json`](../spikes/phase-0/truecanvas-0.7.2-tools.json)
- Verified at commit `b7b6260` on `t3/phase-zero-implementation` (`POST /api/command` real editor-API human edits; `undo` destroys human edits; non-overlapping 3-way merge succeeds; adjacent-line and same-node overlap conflicts fail closed without conflict markers).
- **Remaining verification check on revival:** Re-run the same adjacent-line and same-node conflict cases driven through the **Truecanvas browser UI** (DOM click/type gestures in Chromium) rather than `POST /api/command` to verify client-side editor state resynchronization after a fail-closed rollback.

| Requirement | Revival Trigger |
| --- | --- |
| **Fail-closed pinned MCP tool allowlist and CI drift detection** | MCP proxy revived due to demonstrated agent compliance misses in Truecanvas. |
| **Blocking competing-library Truecanvas MCP tools** (`install_library`, `add_shadcn_components`) | MCP proxy revived (until then, Phase 1 hooks/CI block unapproved `@gravity-ui/*` packages via the exact allowlist and block non-Gravity packages only when explicitly configured in optional `policy.deniedLibraries`; `components.json` rejection is deferred under `gate-lint-rules` above). |
| **Gravity design token interception and icon search tool** (`get_design_tokens`, `search_gravity_icons`) | MCP proxy revived. |
| **Post-call pure-AST validation across all mutating tools including `redo`** (`< 200 ms` per call) | MCP proxy revived. |
| **Snapshot-based file rollback preserving concurrent human edits** (hash-guarded 3-way merge with fail-closed conflict handling) | MCP proxy revived (reuse Spike (d) evidence from `b7b6260` + execute browser-UI conflict check above). |
| **Strict default mode and optional sketch mode** (`--mode strict\|warn`, guarding `apply_to_page`) | MCP proxy revived. |

### Capability: `truecanvas-token-bridge` (3 of 6 requirements; remaining 3 renamed to `truecanvas-setup`)

| Requirement | Revival Trigger |
| --- | --- |
| **Generated Tailwind v4 Gravity token bridge within 40-file CSS scan reach** (`truecanvas-gravity.css` with `@theme` `--color-*: initial;` and resolved `:root` / `[data-theme="dark"]` swatches) | A consumer enables Tailwind v4 alongside Gravity UI in Truecanvas prototyping. |
| **CI token bridge staleness check** (lockfile-hash freshness check on committed `truecanvas-gravity.css`) | Triggered alongside the Tailwind v4 token bridge once enabled. |
| **Automatic multi-kit `libraries` discovery and v7-only compatibility warnings** (`sync-registry --truecanvas` across all installed `@gravity-ui/*` kits) | A direct-import consumer (non-wrapper mode) prototypes with multiple `@gravity-ui/*` kits directly in `truecanvas.config.json#libraries`. |

---

## From `phase-2-token-depth-and-rollout`

### Capability: `token-and-api-depth-rules` (all 7 requirements)

| Requirement | Revival Trigger |
| --- | --- |
| **Private and internal Gravity CSS token enforcement across kits** (`no-private-tokens` for `--g-color-private-*`, `--_*`, non-public component vars) | Observed private/internal Gravity token leaks getting past Phase 1 during the pilot journey, or a second consumer requests token-depth enforcement. |
| **Hardcoded typography enforcement across stylesheets and Tailwind** (`no-hardcoded-typography`) | Observed hardcoded font-size/line-height/font-family drift getting past Phase 1 during the pilot journey. |
| **Hardcoded border-radius token enforcement** (`no-hardcoded-border-radius`) | Observed hardcoded border-radius drift getting past Phase 1 during the pilot journey. |
| **Deprecated API and private kit subpath gating** (`@typescript-eslint/no-deprecated` + private `./_/*` subpath ban) | Observed deprecated Gravity API or private subpath usage in a consumer (or upgrade to a newer Gravity major). |
| **Multi-kit legacy subpath advisory checks and re-baseline flow** (`uikit/legacy`, `dynamic-forms/deprecated`, `charts/migration/v1`, `chartkit` → `charts`) | A consumer upgrades across Gravity UI majors or installs companion kits with legacy/migration subpaths. |
| **Advisory-first hardcoded spacing enforcement** (`no-hardcoded-spacing`) | Observed hardcoded spacing drift getting past Phase 1 during the pilot journey. |
| **Strictly mechanical semantics-preserving auto-fixes** (same-API symbol renames / subpath moves only) | Repeated mechanical migrations across a consumer codebase justify maintaining autofixers. |

### Capability: `scaffolding-and-monorepo` (all 2 requirements)

| Requirement | Revival Trigger |
| --- | --- |
| **Self-serve repository scaffolder command** (`gravity-ui-lint init`) | A second consumer repository onboards and benefits from automated setup scaffolding. |
| **Per-workspace registry resolution and CLI scoping for monorepos** (`--workspace <path>` for mixed `uikit` versions/lockfiles) | A consumer runs heterogeneous Gravity UI major versions across workspaces within one monorepo. |

---

## From `phase-3-advisory-tier` (entire change parked and removed)

### Capability: `advisory-heuristics` (all 5 requirements)

| Requirement | Revival Trigger |
| --- | --- |
| **Non-blocking heuristic tier guarantee** (`tier: "advisory"` warning-only wall) | A consumer requests non-blocking heuristic code-review checks after Phase 1 + Phase 2 pilot feedback stabilizes. |
| **Ecosystem-wide suspected component reimplementation heuristic** (`no-component-reimplementation`) | Observed hand-rolled local duplicates of Gravity/design-system primitives getting past deterministic Phase 1 rules. |
| **Gravity component composition and stylesheet order heuristic** (`valid-component-composition`) | Observed invalid Gravity composition or stylesheet import-order bugs in production or pilot PRs. |
| **Wider advisory native-element mapping including raw headings** (`h1`–`h6`, `dialog`, `progress`, `hr`, `meter`) | A consumer asks for advisory coverage of secondary HTML elements beyond its policy's forbidden intrinsic elements. |
| **PR-annotated advisory reporting and resolution telemetry** (30-PR resolution-rate tracking, target `>= 50%`) | Triggered alongside advisory-tier activation to measure heuristic signal quality. |
