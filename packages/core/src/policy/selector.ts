import { ParsedIntrinsicSelector } from './types.js';

const TAG_ONLY_RE = /^([a-z][a-z0-9-]*)$/;
const TAG_HAS_ATTR_RE = /^([a-z][a-z0-9-]*)\[([a-zA-Z_:][a-zA-Z0-9_.:-]*)\]$/;
const TAG_ATTR_EQUALS_RE =
  /^([a-z][a-z0-9-]*)\[([a-zA-Z_:][a-zA-Z0-9_.:-]*)=(?:"([^"]*)"|'([^']*)'|([^\s\]"'=<>`]+))\]$/;
const TAG_NOT_HAS_ATTR_RE =
  /^([a-z][a-z0-9-]*):not\(\[([a-zA-Z_:][a-zA-Z0-9_.:-]*)\]\)$/;
const TAG_NOT_ATTR_EQUALS_RE =
  /^([a-z][a-z0-9-]*):not\(\[([a-zA-Z_:][a-zA-Z0-9_.:-]*)=(?:"([^"]*)"|'([^']*)'|([^\s\]"'=<>`]+))\]\)$/;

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
  | { status: 'missing' }
  | { status: 'present-static'; value: string | boolean | number | null }
  | { status: 'unanalysable' };

export type SelectorEvalResult =
  | { matched: true; unanalysable: false }
  | { matched: false; unanalysable: false }
  | { matched: false; unanalysable: true; reason: string };

/**
 * Evaluates a parsed intrinsic selector against a static JSX/createElement attribute table.
 * Fails closed (`unanalysable: true`) whenever dynamic spreads or non-static expressions
 * prevent proving a conditional selector does NOT match.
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

  if (cond.kind === 'has-attr') {
    if (attrLookup.status === 'present-static') {
      return { matched: true, unanalysable: false };
    }
    if (hasOpaqueSpread) {
      return {
        matched: false,
        unanalysable: true,
        reason: `Opaque spread on <${tagName}> may supply "${cond.attr}" matching forbidden selector "${selector.raw}".`,
      };
    }
    return { matched: false, unanalysable: false };
  }

  if (cond.kind === 'attr-equals') {
    if (attrLookup.status === 'present-static') {
      const staticStr = String(attrLookup.value ?? '');
      if (staticStr === cond.value) {
        return { matched: true, unanalysable: false };
      }
      if (hasOpaqueSpread) {
        return {
          matched: false,
          unanalysable: true,
          reason: `Opaque spread on <${tagName}> may override "${cond.attr}" to "${cond.value}" matching "${selector.raw}".`,
        };
      }
      return { matched: false, unanalysable: false };
    }
    if (hasOpaqueSpread) {
      return {
        matched: false,
        unanalysable: true,
        reason: `Opaque spread on <${tagName}> may supply "${cond.attr}=${cond.value}" matching "${selector.raw}".`,
      };
    }
    return { matched: false, unanalysable: false };
  }

  if (cond.kind === 'not-has-attr') {
    if (attrLookup.status === 'present-static') {
      return { matched: false, unanalysable: false };
    }
    if (hasOpaqueSpread) {
      return {
        matched: false,
        unanalysable: true,
        reason: `Opaque spread on <${tagName}> prevents proving "${cond.attr}" is set for "${selector.raw}".`,
      };
    }
    return { matched: true, unanalysable: false };
  }

  // cond.kind === 'not-attr-equals'
  if (attrLookup.status === 'present-static') {
    const staticStr = String(attrLookup.value ?? '');
    if (staticStr === cond.value) {
      if (hasOpaqueSpread) {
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

  if (hasOpaqueSpread) {
    return {
      matched: false,
      unanalysable: true,
      reason: `Opaque spread on <${tagName}> prevents proving "${cond.attr}=${cond.value}" for "${selector.raw}".`,
    };
  }

  return { matched: true, unanalysable: false };
}
