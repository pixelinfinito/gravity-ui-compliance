# ADR 0002: CSS Custom Property Classification Across Gravity UI Kits

- **Status:** Proposed (Phase 0 verified; awaiting stakeholder sign-off)
- **Date:** 2026-11-28
- **Evidence:** [`spikes/phase-0/scripts/probe-css-vars.mjs`](../../spikes/phase-0/scripts/probe-css-vars.mjs), [`spikes/phase-0/outputs/css-vars-gravity-v7.json`](../../spikes/phase-0/outputs/css-vars-gravity-v7.json), [`spikes/phase-0/outputs/css-vars-gravity-v8.json`](../../spikes/phase-0/outputs/css-vars-gravity-v8.json)

## Context

Across the v8 multi-kit sandbox (`12` UI kits), extracted stylesheets declare **1,055 unique CSS custom properties** (and **866** in the v7 sandbox). Cross-referencing extracted properties against `@gravity-ui/uikit-themer@2.1.0` (`generateCSS({ theme: DEFAULT_THEME, ignoreDefaultValues: false, libraries: ['illustrations'] })`, which emits 518 variables, plus its exported `is*CssVariable` predicates) yields a clean, zero-unclassified partition:

| Bucket | v7 Sandbox Count | v8 Sandbox Count | Examples |
| --- | ---: | ---: | --- |
| **Public semantic tokens** | 228 | 259 | `--g-color-base-*`, `--g-color-text-*`, `--g-color-line-*`, `--g-color-sfx-*`, `--g-color-infographics-*`, `--g-text-*`, `--g-spacing-*`, `--g-border-radius-*`, `--g-font-*`, `--g-scrollbar-*`, `--gil-*` (illustrations) |
| **Private palette tokens** | 295 | 304 | `--g-color-private-brand-*`, `--g-color-private-black-*`, `--g-color-private-cool-grey-*`, etc. |
| **Internal calculation vars** | 166 | 186 | `--_*` (`--_g-button-*`, `--_height`, etc.) |
| **UIKit component-level vars** | 33 | 32 | `--g-button-*` (8), `--g-modal-*` (6), `--g-avatar-*` (5), `--g-flow-*` (3), `--g-list-*` (3), `--g-tooltip-*` (3), `--g-card-*` (1), `--g-disclosure-*` (1), `--g-focus-*` (1), `--g-sheet-*` (1) |
| **Companion kit vars** | 144 | 274 | `--g-aikit-*` (97), `--pc-*` (47), `--yfm-*` (40), `--gc-*` (22), `--g-nl-*` (15), `--gn-*` (6), `--gcharts-*` (5), `--g-date-*` (3), `--gt-*` (1), plus unscoped local vars inside kits (`--header-*`, `--percentage`, etc.) |
| **Unclassified / other** | 0 | 0 | — |

The key design question for Phase 1 (`no-unknown-tokens`) and Phase 2 (`no-private-tokens`) is how to treat each bucket—especially UIKit component-level variables (`--g-button-*`, `--g-modal-*`) and companion kit variables (`--g-aikit-*`, `--pc-*`, `--gn-*`).

## Decision

Establish a **five-tier CSS variable classification contract** backed by `@gravity-ui/uikit-themer` predicates + extracted package stylesheets:

1. **Tier 1 — Public Semantic Tokens (Allowed everywhere in app code & themes):**
   - Matched by `@gravity-ui/uikit-themer` public predicates (`isUtilityColorCssVariable`, `isIllustrationColorCssVariable`, `isTextCssVariable`, `isFontCssVariable`, `isBorderRadiusCssVariable`) OR declared in `uikit` stylesheets matching `--g-(color-(base|text|line|sfx|infographics|scroll)|text|font|spacing|border-radius|scrollbar)-*` or `--gil-*`.
   - Always valid in `no-unknown-tokens` (Phase 1) and `no-private-tokens` (Phase 2).

2. **Tier 2 — Documented Component Customization Variables (Allowed for theming/scoping, flagged in `no-private-tokens` only if explicitly opted in):**
   - Explicitly declared, non-underscore component customization hooks in `uikit` (`--g-button-*`, `--g-modal-*`, `--g-avatar-*`, `--g-card-*`, `--g-tooltip-*`, `--g-popup-*`, `--g-sheet-*`, `--g-focus-*`, etc.) and companion kits (`--g-aikit-*`, `--pc-*`, `--gn-*`, `--gc-*`, `--g-nl-*`, `--g-date-*`, `--gcharts-*`, `--gt-*`, `--g-md-*`, `--yfm-*`).
   - **Valid in Phase 1 `no-unknown-tokens`** when declared by an installed UI kit (preventing false positives when teams use documented Gravity customization hooks like `--g-button-border-radius` or `--g-aikit-chat-width`).
   - **In Phase 2 `no-private-tokens`:** Default mode **allows** reading/setting documented component variables *in theme/override scopes* while **forbidding** them as general color/typography substitutes unless configured with `allowComponentVars: false` (strict semantic-only mode). Unscoped kit-internal variables without a kit namespace (e.g. `--percentage`, `--icon-*`) are flagged as non-public.

3. **Tier 3 — Private Palette Tokens (`--g-color-private-*`) (Allowed only inside dedicated theme definition files; banned in component/app styles):**
   - Recognized by `no-unknown-tokens` as *existing* tokens (so Phase 1 does not misreport them as "hallucinated/unknown"), with an explicit hint pointing to Phase 2 `no-private-tokens`.
   - **Banned in Phase 2 `no-private-tokens`** everywhere except configured theme definition files (e.g. `**/theme*.css`, `**/gravity-theme.css`).

4. **Tier 4 — Internal Calculation Variables (`--_*`) (Always banned):**
   - Banned in Phase 1 `no-unsafe-overrides` / `no-unknown-tokens` (treated as private internal implementation detail) and Phase 2 `no-private-tokens` everywhere, including theme files.

5. **Tier 5 — Unknown / Hallucinated Gravity-Prefixed Variables:**
   - Any reference `var(--g-*)`, `var(--gn-*)`, `var(--gc-*)`, `var(--pc-*)`, `var(--gil-*)`, etc. matching an installed UI kit's variable prefix that is **not** declared in the extracted registry is a **Phase 1 blocking error** (`no-unknown-tokens`).

## Rejected Alternatives

- **Treating all non-`uikit-themer` variables as unknown in Phase 1:** Rejected because `uikit-themer@2.1.0` does not emit `--g-spacing-*`, `--g-scrollbar-*`, `--g-button-*`, or any companion kit variables (`--g-aikit-*`, `--pc-*`, `--gn-*`). Doing so would cause massive false positives on valid Gravity UI code.
- **Allowing `--g-color-private-*` everywhere:** Rejected because private palette tokens break theme customization and dark/high-contrast parity; Gravity UI explicitly marks them private.
- **Banning `--g-button-*` / `--g-aikit-*` by default in Phase 1:** Rejected because Gravity UI's official documentation recommends component-level CSS variables over overriding internal `.g-button__*` classes.

## Downstream Phase 1–3 Contracts

- **Phase 1 (`no-unknown-tokens`):** Consumes `publicSemanticTokens`, `uikitComponentVars`, `companionKitVars`, and `privatePaletteTokens` as known symbols for installed kits; rejects any undeclared variable matching an installed kit prefix AND rejects `--_*` references.
- **Phase 1b (`truecanvas-token-bridge`):** Maps **only Tier 1 Public Semantic Tokens** (`--g-color-(base|text|line)-*`, `--g-border-radius-*`, `--g-text-*-font-size`, `--g-font-family-*`, `--g-color-sfx-shadow`) into `truecanvas-gravity.css`; never exposes Tier 3 `--g-color-private-*` or Tier 4 `--_*` in Truecanvas pickers.
- **Phase 2 (`no-private-tokens`, `no-hardcoded-border-radius`):** Bans Tier 3 (`--g-color-private-*` outside theme files) and Tier 4 (`--_*` everywhere); suggests Tier 1 `--g-border-radius-*` and Tier 2 `--g-*-border-radius` in `no-hardcoded-border-radius`.
