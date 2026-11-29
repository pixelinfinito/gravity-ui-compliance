import type { Rule } from 'eslint';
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
  // Button attributes
  'disabled', 'form', 'formAction', 'formEncType', 'formMethod', 'formNoValidate', 'formTarget',
  'name', 'type', 'value',
  // Anchor attributes
  'download', 'href', 'hrefLang', 'media', 'ping', 'referrerPolicy', 'rel', 'target',
]);

function isStandardHtmlOrAriaProp(propName: string): boolean {
  if (STANDARD_HTML_BUTTON_ANCHOR_PROPS.has(propName)) return true;
  if (propName.startsWith('aria-') || propName.startsWith('data-')) return true;
  if (/^on[A-Z]/.test(propName)) return true;
  return false;
}

function containsAnyCast(node: AnyNode | null | undefined): boolean {
  if (!node || typeof node !== 'object') return false;
  if (
    (node.type === 'TSAsExpression' || node.type === 'TSTypeAssertion') &&
    node.typeAnnotation?.type === 'TSAnyKeyword'
  ) {
    return true;
  }
  if (node.type === 'TSAsExpression' || node.type === 'TSTypeAssertion') {
    return containsAnyCast(node.expression);
  }
  if (node.type === 'ParenthesizedExpression') {
    return containsAnyCast(node.expression);
  }
  if (node.type === 'ObjectExpression') {
    return (node.properties ?? []).some((p: AnyNode) =>
      p.type === 'SpreadElement' ? containsAnyCast(p.argument) : containsAnyCast(p.value),
    );
  }
  return false;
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

    const trackedLocals = new Map<string, TrackedComponent>();
    const trackedNamespaces = new Map<string, { source: 'gravity' | 'design-system'; pkg: string }>();

    function resolveTracked(jsxName: AnyNode): TrackedComponent | null {
      if (jsxName?.type === 'JSXIdentifier') {
        return trackedLocals.get(jsxName.name as string) ?? null;
      }
      if (
        jsxName?.type === 'JSXMemberExpression' &&
        jsxName.object?.type === 'JSXIdentifier' &&
        jsxName.property?.type === 'JSXIdentifier'
      ) {
        const ns = trackedNamespaces.get(jsxName.object.name as string);
        if (ns) {
          return {
            source: ns.source,
            pkg: ns.pkg,
            importedName: jsxName.property.name as string,
          };
        }
      }
      return null;
    }

    function resolvePropContract(tracked: TrackedComponent): {
      declaredProps: Set<string>;
      allowsHtmlProps: boolean;
      label: string;
    } | null {
      if (tracked.source === 'gravity') {
        const pkgMeta = registry.gravityPackages[tracked.pkg];
        const poly = pkgMeta?.polymorphicComponents[tracked.importedName];
        if (!poly) return null;
        return {
          declaredProps: new Set(poly.declaredProps),
          allowsHtmlProps: poly.allowsHtmlProps,
          label: `${tracked.pkg}#${tracked.importedName}`,
        };
      }

      // Design-system component
      const dsComp = registry.designSystem.components[tracked.importedName];
      if (!dsComp) return null;

      if (dsComp.kind === 'transparent-gravity-reexport' && dsComp.gravitySource) {
        const pkgMeta = registry.gravityPackages[dsComp.gravitySource.package];
        const poly = pkgMeta?.polymorphicComponents[dsComp.gravitySource.importName];
        if (!poly) return null;
        return {
          declaredProps: new Set(poly.declaredProps),
          allowsHtmlProps: poly.allowsHtmlProps,
          label: `${policy.designSystem.package}#${tracked.importedName} (re-export of ${dsComp.gravitySource.package}#${dsComp.gravitySource.importName})`,
        };
      }

      if (dsComp.kind === 'custom-wrapper' && dsComp.declaredProps !== null) {
        return {
          declaredProps: new Set(dsComp.declaredProps),
          allowsHtmlProps: dsComp.allowsHtmlProps,
          label: `${policy.designSystem.package}#${tracked.importedName}`,
        };
      }

      return null;
    }

    return {
      ImportDeclaration(node: AnyNode) {
        if (typeof node.source?.value !== 'string') return;
        const spec = node.source.value as string;
        const isDs =
          spec === policy.designSystem.package ||
          spec.startsWith(`${policy.designSystem.package}/`);
        const isGravity = spec.startsWith('@gravity-ui/');
        if (!isDs && !isGravity) return;

        const source: 'gravity' | 'design-system' = isDs ? 'design-system' : 'gravity';
        const pkg = isGravity
          ? spec.split('/').slice(0, 2).join('/')
          : policy.designSystem.package;

        for (const s of node.specifiers ?? []) {
          if (s.type === 'ImportSpecifier' && s.local?.name && s.imported?.name) {
            trackedLocals.set(s.local.name as string, {
              source,
              pkg,
              importedName: s.imported.name as string,
            });
          } else if (s.type === 'ImportNamespaceSpecifier' && s.local?.name) {
            trackedNamespaces.set(s.local.name as string, { source, pkg });
          }
        }
      },

      JSXOpeningElement(node: AnyNode) {
        const tracked = resolveTracked(node.name);
        if (!tracked) return;

        const attrs: AnyNode[] = node.attributes ?? [];

        // Check for `as any` escape casts on any attribute or spread of guarded components
        for (const attr of attrs) {
          if (attr.type === 'JSXSpreadAttribute' && containsAnyCast(attr.argument)) {
            context.report({
              node: attr as any,
              message: `Type escape cast ("as any") on <${tracked.importedName}> spread props is forbidden. Pass strongly typed props instead.`,
            });
          } else if (
            attr.type === 'JSXAttribute' &&
            attr.value?.type === 'JSXExpressionContainer' &&
            containsAnyCast(attr.value.expression)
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

        // If Gravity polymorphic component explicitly passes `component={CustomComp}`, skip excess-prop check for custom component props
        const hasCustomPolymorphicComponent =
          contract.declaredProps.has('component') &&
          attrs.some(
            (a) =>
              a.type === 'JSXAttribute' &&
              a.name?.type === 'JSXIdentifier' &&
              a.name.name === 'component',
          );
        if (hasCustomPolymorphicComponent) return;

        for (const attr of attrs) {
          if (attr.type !== 'JSXAttribute' || attr.name?.type !== 'JSXIdentifier') continue;
          const propName = attr.name.name as string;
          if (propName === 'key' || propName === 'ref') continue;
          if (contract.declaredProps.has(propName)) continue;
          if (contract.allowsHtmlProps && isStandardHtmlOrAriaProp(propName)) continue;

          context.report({
            node: attr as any,
            message: `Undeclared prop "${propName}" on <${tracked.importedName}> (${contract.label}). Remove the unsupported prop or add it to the component's public prop contract.`,
          });
        }
      },
    };
  },
};
