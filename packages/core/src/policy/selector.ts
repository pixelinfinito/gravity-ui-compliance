import { ParsedIntrinsicSelector } from './types.js';

const TAG_ONLY_RE = /^([a-z][a-z0-9-]*)$/;
const TAG_HAS_ATTR_RE = /^([a-z][a-z0-9-]*)\[([a-zA-Z_:][a-zA-Z0-9_.:-]*)\]$/;
const TAG_ATTR_EQUALS_RE =
  /^([a-z][a-z0-9-]*)\[([a-zA-Z_:][a-zA-Z0-9_.:-]*)=(?:"([^"]*)"|'([^']*)'|([^\s\]"'=<>`]+))\]$/;
const TAG_NOT_HAS_ATTR_RE =
  /^([a-z][a-z0-9-]*):not\(\[([a-zA-Z_:][a-zA-Z0-9_.:-]*)\]\)$/;
const TAG_NOT_ATTR_EQUALS_RE =
  /^([a-z][a-z0-9-]*):not\(\[([a-zA-Z_:][a-zA-Z0-9_.:-]*)=(?:"([^"]*)"|'([^']*)'|([^\s\]"'=<>`]+))\]\)$/;

/**
 * React DOM's "booleanish string" attributes: the only non-`aria-*`/`data-*` attributes where
 * React serializes boolean `false` as the literal string `"false"` rather than omitting the DOM
 * attribute. Other enumerated attributes (e.g. `translate`, `autoCorrect`) are omitted for
 * `false`, like ordinary attributes.
 */
const SERIALIZED_FALSE_ATTRS = new Set<string>([
  'contenteditable',
  'draggable',
  'spellcheck',
  'value',
  // SVG booleanish strings
  'autoreverse',
  'externalresourcesrequired',
  'focusable',
  'preservealpha',
]);

function serializesFalseAsAttribute(attrName: string): boolean {
  const lower = attrName.toLowerCase();
  return lower.startsWith('aria-') || lower.startsWith('data-') || SERIALIZED_FALSE_ATTRS.has(lower);
}

export function parseIntrinsicSelector(raw: string): ParsedIntrinsicSelector | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed !== raw) {
    return null;
  }

  let match = TAG_ONLY_RE.exec(trimmed);
  if (match && match[1]) {
    return {
      raw: trimmed,
      tag: match[1],
      condition: { kind: 'none' },
    };
  }

  match = TAG_HAS_ATTR_RE.exec(trimmed);
  if (match && match[1] && match[2]) {
    return {
      raw: trimmed,
      tag: match[1],
      condition: { kind: 'has-attr', attr: match[2] },
    };
  }

  match = TAG_ATTR_EQUALS_RE.exec(trimmed);
  if (match && match[1] && match[2]) {
    const value = match[3] ?? match[4] ?? match[5] ?? '';
    return {
      raw: trimmed,
      tag: match[1],
      condition: { kind: 'attr-equals', attr: match[2], value },
    };
  }

  match = TAG_NOT_HAS_ATTR_RE.exec(trimmed);
  if (match && match[1] && match[2]) {
    return {
      raw: trimmed,
      tag: match[1],
      condition: { kind: 'not-has-attr', attr: match[2] },
    };
  }

  match = TAG_NOT_ATTR_EQUALS_RE.exec(trimmed);
  if (match && match[1] && match[2]) {
    const value = match[3] ?? match[4] ?? match[5] ?? '';
    return {
      raw: trimmed,
      tag: match[1],
      condition: { kind: 'not-attr-equals', attr: match[2], value },
    };
  }

  return null;
}

export type StaticAttributeLookup =
  | { status: 'missing'; mayBeSuppliedBySpread?: boolean }
  | {
      status: 'present-static';
      value: string | boolean | number | null | undefined;
      mayBeOverriddenBySpread?: boolean;
    }
  | { status: 'unanalysable' };

export type SelectorEvalResult =
  | { matched: true; unanalysable: false }
  | { matched: false; unanalysable: false }
  | { matched: false; unanalysable: true; reason: string };

/**
 * Evaluates a parsed intrinsic selector against a static JSX/createElement attribute table.
 * Honors attribute/spread source order (`mayBeOverriddenBySpread` / `mayBeSuppliedBySpread`)
 * and React DOM serialization rules for `false` on `aria-*`, `data-*`, and booleanish-string attributes.
 */
export function evaluateIntrinsicSelector(
  selector: ParsedIntrinsicSelector,
  tagName: string,
  hasOpaqueSpread: boolean,
  getAttr: (attrName: string) => StaticAttributeLookup,
): SelectorEvalResult {
  if (tagName !== selector.tag) {
    return { matched: false, unanalysable: false };
  }

  const cond = selector.condition;
  if (cond.kind === 'none') {
    return { matched: true, unanalysable: false };
  }

  const attrLookup = getAttr(cond.attr);

  if (attrLookup.status === 'unanalysable') {
    return {
      matched: false,
      unanalysable: true,
      reason: `Attribute "${cond.attr}" on <${tagName}> is dynamic and cannot be statically verified against "${selector.raw}".`,
    };
  }

  const isRenderedAttr =
    attrLookup.status === 'present-static' &&
    attrLookup.value !== null &&
    attrLookup.value !== undefined &&
    (attrLookup.value !== false || serializesFalseAsAttribute(cond.attr));

  const mayBeOverridden =
    attrLookup.status === 'present-static'
      ? (attrLookup.mayBeOverriddenBySpread ?? hasOpaqueSpread)
      : (attrLookup.mayBeSuppliedBySpread ?? hasOpaqueSpread);

  if (cond.kind === 'has-attr') {
    if (isRenderedAttr) {
      return { matched: true, unanalysable: false };
    }
    if (mayBeOverridden) {
      return {
        matched: false,
        unanalysable: true,
        reason: `Opaque spread on <${tagName}> may supply "${cond.attr}" matching forbidden selector "${selector.raw}".`,
      };
    }
    return { matched: false, unanalysable: false };
  }

  if (cond.kind === 'attr-equals') {
    if (isRenderedAttr) {
      const staticStr = String(attrLookup.value);
      if (staticStr === cond.value) {
        return { matched: true, unanalysable: false };
      }
      if (mayBeOverridden) {
        return {
          matched: false,
          unanalysable: true,
          reason: `Opaque spread on <${tagName}> may override "${cond.attr}" to "${cond.value}" matching "${selector.raw}".`,
        };
      }
      return { matched: false, unanalysable: false };
    }
    if (mayBeOverridden) {
      return {
        matched: false,
        unanalysable: true,
        reason: `Opaque spread on <${tagName}> may supply "${cond.attr}=${cond.value}" matching "${selector.raw}".`,
      };
    }
    return { matched: false, unanalysable: false };
  }

  if (cond.kind === 'not-has-attr') {
    if (isRenderedAttr) {
      if (mayBeOverridden) {
        return {
          matched: false,
          unanalysable: true,
          reason: `Opaque spread on <${tagName}> may clear "${cond.attr}" matching "${selector.raw}".`,
        };
      }
      return { matched: false, unanalysable: false };
    }
    if (mayBeOverridden) {
      return {
        matched: false,
        unanalysable: true,
        reason: `Opaque spread on <${tagName}> prevents proving "${cond.attr}" is set for "${selector.raw}".`,
      };
    }
    return { matched: true, unanalysable: false };
  }

  // cond.kind === 'not-attr-equals'
  if (isRenderedAttr) {
    const staticStr = String(attrLookup.value);
    if (staticStr === cond.value) {
      if (mayBeOverridden) {
        return {
          matched: false,
          unanalysable: true,
          reason: `Opaque spread on <${tagName}> may override "${cond.attr}" away from "${cond.value}" matching "${selector.raw}".`,
        };
      }
      return { matched: false, unanalysable: false };
    }
    return { matched: true, unanalysable: false };
  }

  if (mayBeOverridden) {
    return {
      matched: false,
      unanalysable: true,
      reason: `Opaque spread on <${tagName}> prevents proving "${cond.attr}=${cond.value}" for "${selector.raw}".`,
    };
  }

  return { matched: true, unanalysable: false };
}
