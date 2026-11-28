# Spec Delta

## Purpose

Defines the fail-closed `gravity-ui-lint truecanvas-mcp` proxy server that steers coding agents toward Gravity UI during Truecanvas prototyping with fast post-call validation and safe snapshot rollback while preserving pre-commit and CI as the true gate.

## ADDED Requirements

### Requirement: Fail-closed pinned MCP tool allowlist and CI drift detection
The MCP proxy SHALL forward only tools present in its pinned allowlist for the supported Truecanvas version, immediately rejecting any unclassified or newly added tool until classified, and CI SHALL verify Truecanvas's live exposed tool list matches the pinned snapshot.

#### Scenario: Unknown tool exposed after a Truecanvas upgrade
- **WHEN** an agent invokes an MCP tool name absent from the proxy's pinned allowlist
- **THEN** the proxy rejects the call with `isError: true` and does not forward it to Truecanvas

#### Scenario: CI detects MCP tool list drift
- **WHEN** a Truecanvas dependency update adds or renames an exposed MCP tool without updating the allowlist snapshot
- **THEN** the CI tool-list snapshot check fails the build

### Requirement: Blocking competing-library Truecanvas MCP tools
The MCP proxy SHALL immediately reject `install_library` and `add_shadcn_components` calls with actionable error messages instructing the agent to use `@gravity-ui/uikit` and `@gravity-ui/icons`.

#### Scenario: Agent attempts to install Lucide or shadcn components via MCP
- **WHEN** an agent calls `install_library` or `add_shadcn_components` through `gravity-ui-lint truecanvas-mcp`
- **THEN** the proxy returns `isError: true` without forwarding the call and directs the agent to `@gravity-ui/uikit` and `@gravity-ui/icons`

### Requirement: Gravity design token interception and icon search tool
The MCP proxy SHALL intercept `get_design_tokens` to return the installed Gravity semantic token registry and SHALL expose a `search_gravity_icons` tool backed by `@gravity-ui/icons/metadata.json` (falling back to exported symbol names when metadata is absent).

#### Scenario: Agent queries tokens and searches Gravity icons by keyword
- **WHEN** an agent calls `get_design_tokens` or `search_gravity_icons` through the proxy
- **THEN** the proxy returns installed Gravity semantic tokens and keyword-matched `@gravity-ui/icons` symbol names without falling back to Tailwind default palette suggestions

### Requirement: Post-call pure-AST validation across all mutating tools including redo
After every mutating Truecanvas tool call (`insert_jsx`, `replace_node`, `set_props`, `set_text`, `set_class_name`, `move_node`, `duplicate_nodes`, `wrap_nodes`, `create_frame`, `update_frame`, `create_variants_frame`, `create_canvas`, `import_page`, `explore_copy`, `apply_to_page`, `create_component`, `insert_icon`, `add_background`, `apply_preset`, and `redo`), the proxy SHALL run the gate-tier pure-AST check in under 200 ms on every file the call touched.

#### Scenario: Catching violations across insert, class edit, wrap, duplicate, and redo
- **WHEN** an agent triggers a violation via `insert_jsx` (`<button>`), `set_class_name` (`bg-neutral-900` or `bg-[#...]`), `wrap_nodes`, `duplicate_nodes`, or `redo`
- **THEN** the proxy detects the gate-tier violation on the touched file within 200 ms and includes structured Gravity replacement metadata

### Requirement: Snapshot-based file rollback preserving concurrent human edits
Before forwarding any mutating tool call, the proxy SHALL snapshot the files that the call will touch and, on violation in strict mode, restore the snapshots rather than calling Truecanvas `undo`, so any human edit made outside the rejected call survives.

#### Scenario: Human edits another file or region concurrently with a violating agent call
- **WHEN** an agent submits a violating edit in strict mode while a designer makes an intervening visual edit
- **THEN** snapshot restoration reverts only the violating agent change and preserves the human edit

### Requirement: Strict default mode and optional sketch mode
In strict mode (default), the proxy SHALL roll back violating edits and return `isError: true` with structured Gravity replacements; in optional sketch mode (`--mode warn`), it SHALL append violations to canvas tool responses, allow `share_canvas`, and still reject and roll back any violating `apply_to_page` call.

#### Scenario: Sketch mode allows rapid canvas exploration while guarding production pages
- **WHEN** the proxy runs with `--mode warn` and an agent writes a violating element on `canvas/demo.canvas.tsx`, calls `share_canvas`, and later invokes `apply_to_page`
- **THEN** the canvas edit succeeds with violations appended, `share_canvas` is allowed, and `apply_to_page` is rejected and rolled back

### Requirement: Exact pinned Truecanvas peer dependency
`@pixelinfinito/gravity-ui-compliance-truecanvas` SHALL declare the exact supported Truecanvas version as a peer dependency so unreviewed pre-1.0 Truecanvas changes cannot silently break proxy guarantees.

#### Scenario: Installing companion package against a mismatched Truecanvas version
- **WHEN** a repository installs an unsupported Truecanvas version alongside `@pixelinfinito/gravity-ui-compliance-truecanvas`
- **THEN** package manager peer validation and proxy startup checks flag the version mismatch
