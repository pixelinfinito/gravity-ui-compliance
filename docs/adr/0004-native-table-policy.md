# ADR 0004: Native HTML `<table>` Policy and `<input type="date|time">` Mapping

- **Status:** Proposed (Phase 0 verified against `@gravity-ui/uikit@7.51.1`, `@gravity-ui/uikit@8.3.0`, `@gravity-ui/table@2.0.0`, and `@gravity-ui/date-components@5.0.0`; awaiting stakeholder sign-off). Superseded in part by [ADR 0008](0008-policy-driven-engine.md).
- **Date:** 2026-11-28
- **Evidence:** [`spikes/phase-0/outputs/registry-gravity-v7.json`](../../spikes/phase-0/outputs/registry-gravity-v7.json), [`spikes/phase-0/outputs/registry-gravity-v8.json`](../../spikes/phase-0/outputs/registry-gravity-v8.json), [`spikes/phase-0/outputs/base-tools-verification.json`](../../spikes/phase-0/outputs/base-tools-verification.json)

## Context

Phase 1 `no-native-component` gates native HTML elements that have deterministic Gravity UI replacements (`<button>`, `<input>`, `<select>`, `<textarea>`, `<a>`, and potentially `<table>`). Two edge cases require explicit contracts before Phase 1 rule authoring:

1. **Native `<table>`:**
   - In `@gravity-ui/uikit@8.3.0`, `Table` was moved out of root exports into `@gravity-ui/uikit/legacy` with `@deprecated Legacy component. For new code use @gravity-ui/table`.
   - `@gravity-ui/table@2.0.0` wraps `@tanstack/react-table` and is designed for rich interactive data grids (sorting, selection, virtualization, sticky columns).
   - Requiring `@gravity-ui/table` for tiny static key-value summaries, email/print markup, or Markdown-rendered read-only tables creates high false-positive rates, whereas allowing raw `<table>` for interactive data tables causes design-system drift.
2. **Native `<input type="date" | "time" | "datetime-local">`:**
   - `@gravity-ui/uikit` `<TextInput>` does not replace calendar/date-time pickers; `@gravity-ui/date-components@5.0.0` provides `DatePicker`, `DateField`, `RangeDatePicker`, `RelativeDatePicker`, `RelativeDateField`, and `Calendar` (verified in v8 registry and Spike (a): 12 components).
   - Native `<input type="checkbox">` maps to `Checkbox`, `<input type="radio">` maps to `Radio` / `RadioGroup`, `<input type="number">` maps to `NumberInput` (v8) / `TextInput` (v7), and `<input type="text|email|password|search|url|tel">` maps to `TextInput`.

## Decision

1. **Native `<table>` Policy (Split Deterministic Gate vs. Advisory):**
   - **Default Phase 1 Gate (`no-native-component`):**
     - **Allow simple static semantic `<table>`** (read-only markup with no interactive table features: no sorting/click handlers on `<th>`, no checkboxes/inputs inside cells, no pagination/selection controls) **without failing the gate** when `tablePolicy: "interactive-only"` (the default).
     - **Flag interactive `<table>`** (detected deterministically when `<table>` contains interactive controls such as `onClick` on `<th>`/`<tr>`, `<input type="checkbox">` / `<Checkbox>` selection columns, or exceeds configured interactive heuristics) AND **always flag when `tablePolicy: "strict"`** is explicitly enabled by a repo.
     - Replacement suggestion is **version-aware from the extracted registry**:
       - If `@gravity-ui/table` is installed -> suggest `Table` from `@gravity-ui/table`.
       - Else if `uikit` is v8 -> suggest installing `@gravity-ui/table` (never suggest `@gravity-ui/uikit/legacy` `Table`!).
       - Else if `uikit` is v7 -> suggest `Table` from `@gravity-ui/uikit` (or migrating to `@gravity-ui/table`).
   - **Phase 3 Advisory (`wider-native-mapping`):** Emits a non-blocking advisory warning on any non-trivial static `<table>` (e.g., `>= 4` columns or `>= 5` rows) suggesting review against `@gravity-ui/table`.

2. **Native `<input>` Type-Aware Mapping (Phase 1 Gate):**
   - `<input type="checkbox">` -> `Checkbox` from `@gravity-ui/uikit`
   - `<input type="radio">` -> `Radio` / `RadioGroup` from `@gravity-ui/uikit`
   - `<input type="date" | "datetime-local" | "month" | "week">` -> `DatePicker` / `DateField` from `@gravity-ui/date-components` (if installed, else suggest installing `@gravity-ui/date-components`)
   - `<input type="time">` -> `DateField` from `@gravity-ui/date-components` (or `TextInput` if time-only without date-components)
   - `<input type="number">` -> `NumberInput` (when exported by installed `uikit`, e.g. v8) or `TextInput` (v7)
   - `<input type="hidden">` -> **Allowed** (non-visual form plumbing; zero UI surface)
   - `<input type="file">` -> **Allowed when visually hidden** (`className`/`style` sr-only or `hidden` attribute used with a Gravity `<Button>` trigger); flagged when rendered visibly
   - All other `<input>` (default / `text` / `search` / `email` / `password` / `url` / `tel`) -> `TextInput` from `@gravity-ui/uikit`

3. **Other Phase 1 Gated Native Elements (exact 6-element core set):**
   - `<button>` -> `Button` (`@gravity-ui/uikit`)
   - `<input>` -> type-aware mapping above
   - `<select>` -> `Select` (`@gravity-ui/uikit`)
   - `<textarea>` -> `TextArea` (`@gravity-ui/uikit`)
   - `<a>` -> `Link` (`@gravity-ui/uikit`) — exempt when wrapping a non-text block card or when inside Next.js `<Link passHref>` / router wrappers configured via `allowedLinkWrappers`
   - `<table>` -> governed by `tablePolicy` above (`"interactive-only"` default, `"strict"` opt-in, `"off"` opt-out)

## Rejected Alternatives

- **Unconditionally banning all `<table>` in Phase 1:** Rejected because `@gravity-ui/table` requires TanStack Table column definitions and data arrays, creating heavy friction and high false-positive rates for small static key-value or documentation tables.
- **Leaving `<table>` completely out of Phase 1:** Rejected because teams frequently hand-roll sortable/selectable data tables in raw HTML rather than adopting `@gravity-ui/table`.
- **Suggesting `<TextInput>` for `<input type="date">`:** Rejected because Gravity UI ships a dedicated `@gravity-ui/date-components` kit (`5.0.0`, v8 + React 19 compatible) for date and time inputs.

## Downstream Phase 1–3 Contracts

- **Phase 1 (`no-native-component`):** Implements the 6-element gate with `tablePolicy: "interactive-only" | "strict" | "off"` (default `"interactive-only"`), `<input type="hidden">` and hidden `<input type="file">` exemptions, and registry-driven `@gravity-ui/date-components` / `@gravity-ui/table` suggestions.
- **Phase 3 (`advisory-heuristics`):** Adds non-blocking warnings for `<h1>`–`<h6>` (`<Text variant="header-*">`), `<dialog>`, `<progress>`, `<hr>`, `<meter>`, and large static `<table>` elements.
