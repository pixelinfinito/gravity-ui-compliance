import type { Rule } from 'eslint';
import {
  extractStaticStringExpression,
  isUnshadowedUndefined,
  resolveImportBinding,
  resolveObjectPropertyKey,
} from '../ast-helpers.js';
import { getRuleSettings } from '../context.js';

type AnyNode = Record<string, any>;

const STANDARD_HTML_BUTTON_ANCHOR_PROPS = new Set<string>([
  // React internal
  'key', 'ref', 'children', 'dangerouslySetInnerHTML',
  'suppressContentEditableWarning', 'suppressHydrationWarning',
  // Global HTML attributes
  'accessKey', 'autoCapitalize', 'autoFocus', 'className', 'contentEditable', 'dir', 'draggable',
  'enterKeyHint', 'hidden', 'id', 'inert', 'inputMode', 'is', 'itemID', 'itemProp', 'itemRef',
  'itemScope', 'itemType', 'lang', 'nonce', 'part', 'popover', 'popoverTarget',
  'popoverTargetAction', 'role', 'slot', 'spellCheck', 'style', 'tabIndex', 'title', 'translate',
  'contextMenu', 'defaultChecked', 'defaultValue', 'radioGroup',
  // RDFa and non-standard attributes declared on React's HTMLAttributes
  'about', 'content', 'datatype', 'inlist', 'prefix', 'property', 'resource', 'rev', 'typeof',
  'vocab', 'autoCorrect', 'autoSave', 'color', 'results', 'security', 'unselectable',
  // Button attributes
  'disabled', 'form', 'formAction', 'formEncType', 'formMethod', 'formNoValidate', 'formTarget',
  'name', 'type', 'value',
  // Anchor attributes
  'download', 'href', 'hrefLang', 'media', 'ping', 'referrerPolicy', 'rel', 'target',
]);

const STANDARD_REACT_EVENT_BASES = [
  'onCopy', 'onCut', 'onPaste',
  'onCompositionEnd', 'onCompositionStart', 'onCompositionUpdate',
  'onFocus', 'onBlur',
  'onChange', 'onBeforeInput', 'onInput', 'onReset', 'onSubmit', 'onInvalid',
  'onLoad', 'onError',
  'onKeyDown', 'onKeyPress', 'onKeyUp',
  'onAbort', 'onCanPlay', 'onCanPlayThrough', 'onDurationChange', 'onEmptied', 'onEncrypted',
  'onEnded', 'onLoadedData', 'onLoadedMetadata', 'onLoadStart', 'onPause', 'onPlay', 'onPlaying',
  'onProgress', 'onRateChange', 'onResize', 'onSeeked', 'onSeeking', 'onStalled', 'onSuspend',
  'onTimeUpdate', 'onVolumeChange', 'onWaiting',
  'onAuxClick', 'onClick', 'onContextMenu', 'onDoubleClick',
  'onDrag', 'onDragEnd', 'onDragEnter', 'onDragExit', 'onDragLeave', 'onDragOver', 'onDragStart', 'onDrop',
  'onMouseDown', 'onMouseEnter', 'onMouseLeave', 'onMouseMove', 'onMouseOut', 'onMouseOver', 'onMouseUp',
  'onSelect',
  'onTouchCancel', 'onTouchEnd', 'onTouchMove', 'onTouchStart',
  'onPointerDown', 'onPointerMove', 'onPointerUp', 'onPointerCancel',
  'onPointerEnter', 'onPointerLeave', 'onPointerOver', 'onPointerOut',
  'onGotPointerCapture', 'onLostPointerCapture',
  'onScroll', 'onScrollEnd', 'onWheel',
  'onAnimationStart', 'onAnimationEnd', 'onAnimationIteration',
  'onTransitionCancel', 'onTransitionEnd', 'onTransitionRun', 'onTransitionStart',
  'onToggle', 'onBeforeToggle',
];

/** React declares no capture-phase variant for these non-bubbling enter/leave events. */
const EVENTS_WITHOUT_CAPTURE = new Set<string>([
  'onMouseEnter', 'onMouseLeave', 'onPointerEnter', 'onPointerLeave',
]);

const STANDARD_REACT_EVENTS = new Set<string>(
  STANDARD_REACT_EVENT_BASES.flatMap((ev) =>
    EVENTS_WITHOUT_CAPTURE.has(ev) ? [ev] : [ev, `${ev}Capture`],
  ),
);

function isStandardHtmlOrAriaProp(propName: string): boolean {
  if (STANDARD_HTML_BUTTON_ANCHOR_PROPS.has(propName)) return true;
  if (STANDARD_REACT_EVENTS.has(propName)) return true;
  if (propName.startsWith('aria-') || propName.startsWith('data-')) return true;
  return false;
}

/**
 * Function bodies are not the prop value itself (casts inside callbacks are out of scope), and a
 * nested JSX element's attributes belong to that element's own contract check.
 */
const CAST_SCAN_STOP_TYPES = new Set<string>([
  'ArrowFunctionExpression',
  'FunctionExpression',
  'ClassExpression',
  'JSXElement',
  'JSXFragment',
]);

function isFunctionNode(node: AnyNode | null | undefined): boolean {
  return node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression';
}

/** Collects the value-producing return expressions of a function, excluding nested functions. */
function collectReturnExpressions(
  fn: AnyNode,
  visitorKeys: Record<string, readonly string[] | undefined>,
): AnyNode[] {
  if (fn.type === 'ArrowFunctionExpression' && fn.body?.type !== 'BlockStatement') {
    return [fn.body];
  }
  const out: AnyNode[] = [];
  const walk = (n: AnyNode | null | undefined): void => {
    if (!n || typeof n !== 'object' || typeof n.type !== 'string') return;
    if (n !== fn.body && (isFunctionNode(n) || n.type === 'FunctionDeclaration' || n.type === 'ClassDeclaration' || n.type === 'ClassExpression')) {
      return;
    }
    if (n.type === 'ReturnStatement') {
      if (n.argument) out.push(n.argument);
      return;
    }
    for (const key of visitorKeys[n.type] ?? []) {
      const child = n[key];
      if (Array.isArray(child)) child.forEach(walk);
      else walk(child);
    }
  };
  walk(fn.body);
  return out;
}

/**
 * Detects `as any` / `<any>` casts anywhere in a prop value expression (conditionals, logical
 * operators, arrays, objects, calls, ...) by walking every child via the parser's visitor keys.
 */
function containsAnyCast(
  node: AnyNode | null | undefined,
  visitorKeys: Record<string, readonly string[] | undefined>,
): boolean {
  if (!node || typeof node !== 'object' || typeof node.type !== 'string') return false;
  if (
    (node.type === 'TSAsExpression' || node.type === 'TSTypeAssertion') &&
    node.typeAnnotation?.type === 'TSAnyKeyword'
  ) {
    return true;
  }
  if (node.type === 'CallExpression') {
    // An immediately invoked function's return value *is* the prop value; inspect it.
    const callee = unwrapExpression(node.callee);
    if (callee && isFunctionNode(callee)) {
      if (collectReturnExpressions(callee, visitorKeys).some((r) => containsAnyCast(r, visitorKeys))) {
        return true;
      }
    }
  }
  if (CAST_SCAN_STOP_TYPES.has(node.type)) return false;
  const keys = visitorKeys[node.type] ?? [];
  for (const key of keys) {
    // Type positions cannot hold a value-level cast.
    if (key === 'typeAnnotation' || key === 'typeArguments' || key === 'typeParameters') continue;
    const child = node[key];
    if (Array.isArray(child)) {
      if (child.some((c) => containsAnyCast(c, visitorKeys))) return true;
    } else if (containsAnyCast(child, visitorKeys)) {
      return true;
    }
  }
  return false;
}

function unwrapExpression(node: AnyNode | null | undefined): AnyNode | null | undefined {
  let cur = node;
  while (
    cur &&
    (cur.type === 'ParenthesizedExpression' ||
      cur.type === 'TSAsExpression' ||
      cur.type === 'TSSatisfiesExpression' ||
      cur.type === 'TSNonNullExpression' ||
      cur.type === 'TSTypeAssertion')
  ) {
    cur = cur.expression;
  }
  return cur;
}


interface TrackedComponent {
  source: 'gravity' | 'design-system';
  pkg: string;
  importedName: string;
}

export const validComponentPropsRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Validate JSX props on polymorphic Gravity components (such as <Button> in v7/v8 per ADR 0007) and custom design-system wrappers against extracted prop contracts, and reject `as any` prop escape casts.',
    },
    schema: [{ type: 'object', additionalProperties: true }],
  },
  create(context) {
    const settings = getRuleSettings(context);
    if (!settings) return {};
    const { policy, registry } = settings;

    function classifySource(
      spec: string,
    ): { source: 'gravity' | 'design-system'; pkg: string } | null {
      const isDs =
        spec === policy.designSystem.package || spec.startsWith(`${policy.designSystem.package}/`);
      if (isDs) return { source: 'design-system', pkg: policy.designSystem.package };
      if (spec.startsWith('@gravity-ui/')) {
        return { source: 'gravity', pkg: spec.split('/').slice(0, 2).join('/') };
      }
      return null;
    }

    /** Resolves the JSX name through its lexical import binding (never by spelling alone). */
    function resolveTracked(jsxName: AnyNode): TrackedComponent | null {
      if (jsxName?.type === 'JSXIdentifier') {
        // A bare lowercase (or dashed) JSX tag is an intrinsic element, never a variable reference.
        const tag = jsxName.name as string;
        if (/^[a-z]/.test(tag) || tag.includes('-')) return null;
        const binding = resolveImportBinding(context, jsxName);
        if (!binding || binding.kind !== 'named') return null;
        const cls = classifySource(binding.source);
        return cls ? { ...cls, importedName: binding.importedName } : null;
      }
      if (
        jsxName?.type === 'JSXMemberExpression' &&
        jsxName.object?.type === 'JSXIdentifier' &&
        jsxName.property?.type === 'JSXIdentifier'
      ) {
        const binding = resolveImportBinding(context, jsxName.object);
        if (!binding || binding.kind !== 'namespace') return null;
        const cls = classifySource(binding.source);
        return cls ? { ...cls, importedName: jsxName.property.name as string } : null;
      }
      return null;
    }

    function resolvePropContract(tracked: TrackedComponent): {
      declaredProps: Set<string>;
      allowsHtmlProps: boolean;
      omittedHtmlProps: Set<string>;
      label: string;
      /** True only for Gravity polymorphic contracts (directly or via transparent re-export). */
      polymorphic: boolean;
    } | null {
      if (tracked.source === 'gravity') {
        const pkgMeta = registry.gravityPackages[tracked.pkg];
        const poly = pkgMeta?.polymorphicComponents[tracked.importedName];
        if (!poly) return null;
        return {
          declaredProps: new Set(poly.declaredProps),
          allowsHtmlProps: poly.allowsHtmlProps,
          omittedHtmlProps: new Set(poly.omittedHtmlProps ?? []),
          label: `${tracked.pkg}#${tracked.importedName}`,
          polymorphic: true,
        };
      }

      const dsComp = registry.designSystem.components[tracked.importedName];
      if (!dsComp) return null;

      if (dsComp.kind === 'transparent-gravity-reexport' && dsComp.gravitySource) {
        const pkgMeta = registry.gravityPackages[dsComp.gravitySource.package];
        const poly = pkgMeta?.polymorphicComponents[dsComp.gravitySource.importName];
        if (!poly) return null;
        return {
          declaredProps: new Set(poly.declaredProps),
          allowsHtmlProps: poly.allowsHtmlProps,
          omittedHtmlProps: new Set(poly.omittedHtmlProps ?? []),
          label: `${policy.designSystem.package}#${tracked.importedName} (re-export of ${dsComp.gravitySource.package}#${dsComp.gravitySource.importName})`,
          polymorphic: true,
        };
      }

      if (dsComp.kind === 'custom-wrapper' && dsComp.declaredProps !== null) {
        return {
          declaredProps: new Set(dsComp.declaredProps),
          allowsHtmlProps: dsComp.allowsHtmlProps,
          omittedHtmlProps: new Set(dsComp.omittedHtmlProps ?? []),
          label: `${policy.designSystem.package}#${tracked.importedName}`,
          polymorphic: false,
        };
      }

      return null;
    }

    function checkPropName(
      reportNode: AnyNode,
      propName: string,
      tracked: TrackedComponent,
      contract: {
        declaredProps: Set<string>;
        allowsHtmlProps: boolean;
        omittedHtmlProps: Set<string>;
        label: string;
      },
    ): void {
      if (propName === 'key' || propName === 'ref') return;
      if (contract.declaredProps.has(propName)) return;
      if (
        contract.allowsHtmlProps &&
        !contract.omittedHtmlProps.has(propName) &&
        isStandardHtmlOrAriaProp(propName)
      ) {
        return;
      }

      context.report({
        node: reportNode as any,
        message: `Undeclared prop "${propName}" on <${tracked.importedName}> (${contract.label}). Remove the unsupported prop or add it to the component's public prop contract.`,
      });
    }

    const visitorKeys = (context.sourceCode ?? (context as any).getSourceCode()).visitorKeys as Record<
      string,
      readonly string[] | undefined
    >;

    /**
     * Determines whether the element renders a custom (non-intrinsic) `component` target, using
     * named attributes and statically known keys of inline spread objects in source order
     * (last write wins). Opaque spreads cannot be analysed and leave the previous decision.
     */
    /**
     * True only when the value is a custom component target. Absent values (`undefined`, `null`)
     * and statically known strings (literals, folded templates, `const` string bindings) are not.
     */
    function isCustomTargetValue(node: AnyNode | null | undefined): boolean {
      const n = unwrapExpression(node);
      if (!n) return false;
      if (n.type === 'Literal' && (n.value === null || typeof n.value === 'string')) return false;
      if (isUnshadowedUndefined(context, n)) return false;
      if (extractStaticStringExpression(n, context) !== null) return false;
      return true;
    }

    /** Applies an inline object's `component` writes, including nested literal spreads, in order. */
    function applyObjectTargetWrites(obj: AnyNode, current: boolean): boolean {
      let custom = current;
      for (const prop of obj.properties ?? []) {
        if (prop.type === 'SpreadElement') {
          const inner = unwrapExpression(prop.argument);
          if (inner?.type === 'ObjectExpression') custom = applyObjectTargetWrites(inner, custom);
          continue;
        }
        if (prop.type !== 'Property') continue;
        if (resolveObjectPropertyKey(context, prop) === 'component') {
          custom = isCustomTargetValue(prop.value);
        }
      }
      return custom;
    }

    function rendersCustomTarget(attrs: AnyNode[]): boolean {
      let custom = false;
      for (const attr of attrs) {
        if (
          attr.type === 'JSXAttribute' &&
          attr.name?.type === 'JSXIdentifier' &&
          attr.name.name === 'component'
        ) {
          const v = attr.value;
          custom = v?.type === 'JSXExpressionContainer' ? isCustomTargetValue(v.expression) : false;
        } else if (attr.type === 'JSXSpreadAttribute') {
          const arg = unwrapExpression(attr.argument);
          if (arg?.type === 'ObjectExpression') custom = applyObjectTargetWrites(arg, custom);
        }
      }
      return custom;
    }

    /** Checks the statically known keys of an inline object, including nested literal spreads. */
    function checkObjectPropNames(
      obj: AnyNode,
      tracked: TrackedComponent,
      contract: Parameters<typeof checkPropName>[3],
    ): void {
      for (const prop of obj.properties ?? []) {
        if (prop.type === 'SpreadElement') {
          const inner = unwrapExpression(prop.argument);
          if (inner?.type === 'ObjectExpression') checkObjectPropNames(inner, tracked, contract);
          continue;
        }
        if (prop.type !== 'Property') continue;
        const propName = resolveObjectPropertyKey(context, prop);
        if (propName) checkPropName(prop, propName, tracked, contract);
      }
    }

    return {
      JSXOpeningElement(node: AnyNode) {
        const tracked = resolveTracked(node.name);
        if (!tracked) return;

        const attrs: AnyNode[] = node.attributes ?? [];

        // Check for `as any` escape casts on any attribute or spread of guarded components
        for (const attr of attrs) {
          if (attr.type === 'JSXSpreadAttribute' && containsAnyCast(attr.argument, visitorKeys)) {
            context.report({
              node: attr as any,
              message: `Type escape cast ("as any") on <${tracked.importedName}> spread props is forbidden. Pass strongly typed props instead.`,
            });
          } else if (
            attr.type === 'JSXAttribute' &&
            attr.value?.type === 'JSXExpressionContainer' &&
            containsAnyCast(attr.value.expression, visitorKeys)
          ) {
            const propName = attr.name?.name ?? 'prop';
            context.report({
              node: attr as any,
              message: `Type escape cast ("as any") on <${tracked.importedName} ${propName}={...}> is forbidden. Pass a properly typed value instead.`,
            });
          }
        }

        const contract = resolvePropContract(tracked);
        if (!contract) return;

        // A Gravity polymorphic component rendering a custom (non-intrinsic) `component` target
        // forwards that target's props, which the extracted contract cannot describe. Intrinsic
        // targets (`component="button"`) and ordinary wrappers that merely declare a `component`
        // prop keep the full excess-prop check.
        if (
          contract.polymorphic &&
          contract.declaredProps.has('component') &&
          rendersCustomTarget(attrs)
        ) {
          return;
        }

        for (const attr of attrs) {
          if (attr.type === 'JSXAttribute' && attr.name?.type === 'JSXIdentifier') {
            checkPropName(attr, attr.name.name as string, tracked, contract);
          } else if (attr.type === 'JSXSpreadAttribute') {
            const arg = unwrapExpression(attr.argument);
            if (arg?.type === 'ObjectExpression') {
              checkObjectPropNames(arg, tracked, contract);
            }
          }
        }
      },
    };
  },
};
