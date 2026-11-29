import type { Rule } from 'eslint';
import {
  buildMessageWithGuidance,
  formatReplacementMessage,
  getPackageNameFromSpecifier,
  getRelativeFilePath,
  getRuleSettings,
  isInsideDesignSystem,
} from '../context.js';

type AnyNode = Record<string, any>;

function inspectDynamicSpecifier(node: AnyNode, context: Rule.RuleContext): void {
  if (!node) return;
  if (node.type === 'TemplateLiteral') {
    const rawText = (node.quasis ?? []).map((q: AnyNode) => q.value?.raw ?? '').join('');
    if (rawText.includes('@gravity-ui/')) {
      context.report({
        node: node as any,
        message:
          'Unanalysable dynamic import/require referencing "@gravity-ui/*". Static, policy-compliant imports from the design-system package are required.',
      });
    }
  }
}

export const noDirectGravityImportRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Enforce wrapper-mode @gravity-ui/* import boundary, Gravity package allowlist, and optional competing-library denylist.',
    },
    schema: [{ type: 'object', additionalProperties: true }],
  },
  create(context) {
    const settings = getRuleSettings(context);
    if (!settings) return {};
    const { policy, registry, cwd } = settings;
    const relPath = getRelativeFilePath(context, cwd);
    const inDesignSystem = isInsideDesignSystem(relPath, policy);
    const allowlist = new Set(Object.keys(policy.gravityAllowlist));
    const deniedMap = new Map(policy.deniedLibraries.map((d) => [d.package, d]));

    function checkSpecifier(
      node: AnyNode,
      specifier: string,
      importedNames: string[] = [],
    ): void {
      const pkgName = getPackageNameFromSpecifier(specifier);
      if (!pkgName) return;

      // 1. Optional competing-library denylist
      const denied = deniedMap.get(pkgName);
      if (denied) {
        const reasonPart = denied.reason ? ` (${denied.reason})` : '';
        context.report({
          node: node as any,
          message: `Package "${pkgName}" is blocked by policy.deniedLibraries${reasonPart}. Use components from "${policy.designSystem.package}" instead.`,
        });
        return;
      }

      // 2. @gravity-ui/* checks
      if (!pkgName.startsWith('@gravity-ui/')) {
        return;
      }

      // 2a. Allowlist check applies everywhere (including design-system package)
      if (!allowlist.has(pkgName)) {
        context.report({
          node: node as any,
          message: `Package "${pkgName}" is not in policy.gravityAllowlist. Add an exact pinned version to policy.gravityAllowlist or remove the import.`,
        });
        return;
      }

      // 2b. Wrapper boundary check applies outside designSystem.path
      if (!inDesignSystem) {
        if (importedNames.length > 0) {
          for (const sym of importedNames) {
            const { text } = formatReplacementMessage(sym, policy, registry);
            context.report({
              node: node as any,
              message: buildMessageWithGuidance(
                `Direct import of "${sym}" from "${specifier}" is forbidden outside "${policy.designSystem.path}".`,
                text,
              ),
            });
          }
        } else {
          context.report({
            node: node as any,
            message: `Direct import from "${specifier}" is forbidden outside "${policy.designSystem.path}". Import wrapped primitives from "${policy.designSystem.package}" or expose them in "${policy.designSystem.path}".`,
          });
        }
      }
    }

    return {
      ImportDeclaration(node: AnyNode) {
        if (typeof node.source?.value !== 'string') return;
        const spec = node.source.value as string;
        const names: string[] = [];
        for (const s of node.specifiers ?? []) {
          if (s.type === 'ImportSpecifier' && s.imported?.name) {
            names.push(s.imported.name as string);
          } else if (s.type === 'ImportDefaultSpecifier' && s.local?.name) {
            names.push(s.local.name as string);
          }
        }
        checkSpecifier(node, spec, names);
      },

      ExportNamedDeclaration(node: AnyNode) {
        if (!node.source || typeof node.source.value !== 'string') return;
        const names = (node.specifiers ?? [])
          .map((s: AnyNode) => s.local?.name as string | undefined)
          .filter((n: string | undefined): n is string => Boolean(n));
        checkSpecifier(node, node.source.value as string, names);
      },

      ExportAllDeclaration(node: AnyNode) {
        if (!node.source || typeof node.source.value !== 'string') return;
        checkSpecifier(node, node.source.value as string);
      },

      ImportExpression(node: AnyNode) {
        if (node.source?.type === 'Literal' && typeof node.source.value === 'string') {
          checkSpecifier(node, node.source.value as string);
        } else {
          inspectDynamicSpecifier(node.source, context);
        }
      },

      CallExpression(node: AnyNode) {
        if (node.callee?.type !== 'Identifier' || node.callee.name !== 'require') return;
        const arg = node.arguments?.[0];
        if (!arg) return;
        if (arg.type === 'Literal' && typeof arg.value === 'string') {
          checkSpecifier(node, arg.value as string);
        } else {
          inspectDynamicSpecifier(arg, context);
        }
      },
    };
  },
};
