import type { Rule } from 'eslint';
import { extractStaticStringExpression } from '../ast-helpers.js';
import { getRelativeFilePath, getRuleSettings, matchesAppPatterns } from '../context.js';

type AnyNode = Record<string, any>;

export const restrictedEntryPointsRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Enforce per-app restricted entry points declared in the consumer policy.',
    },
    schema: [{ type: 'object', additionalProperties: true }],
  },
  create(context) {
    const settings = getRuleSettings(context);
    if (!settings) return {};
    const { policy, cwd } = settings;
    if (policy.restrictedEntryPoints.length === 0) return {};

    const relPath = getRelativeFilePath(context, cwd);

    function checkImport(node: AnyNode, specifier: string): void {
      for (const restriction of policy.restrictedEntryPoints) {
        const matchesEntry =
          specifier === restriction.entryPoint ||
          specifier.startsWith(`${restriction.entryPoint}/`);
        if (!matchesEntry) continue;

        const isDenied =
          restriction.deniedApps.length > 0 && matchesAppPatterns(relPath, restriction.deniedApps);
        const notAllowed =
          restriction.allowedApps.length > 0 && !matchesAppPatterns(relPath, restriction.allowedApps);

        if (isDenied || notAllowed) {
          const reasonSuffix = restriction.reason ? ` (${restriction.reason})` : '';
          context.report({
            node: node as any,
            message: `Importing restricted entry point "${restriction.entryPoint}" is not permitted from "${relPath}"${reasonSuffix}.`,
          });
        }
      }
    }

    return {
      ImportDeclaration(node: AnyNode) {
        if (typeof node.source?.value === 'string') {
          checkImport(node, node.source.value);
        }
      },
      TSImportEqualsDeclaration(node: AnyNode) {
        if (node.moduleReference?.type === 'TSExternalModuleReference') {
          const spec = extractStaticStringExpression(node.moduleReference.expression);
          if (spec !== null) checkImport(node, spec);
        }
      },
      ExportNamedDeclaration(node: AnyNode) {
        if (typeof node.source?.value === 'string') {
          checkImport(node, node.source.value);
        }
      },
      ExportAllDeclaration(node: AnyNode) {
        if (typeof node.source?.value === 'string') {
          checkImport(node, node.source.value);
        }
      },
      ImportExpression(node: AnyNode) {
        const spec = extractStaticStringExpression(node.source);
        if (spec !== null) checkImport(node, spec);
      },
      CallExpression(node: AnyNode) {
        if (node.callee?.type !== 'Identifier' || node.callee.name !== 'require') return;
        const spec = extractStaticStringExpression(node.arguments?.[0]);
        if (spec !== null) checkImport(node, spec);
      },
    };
  },
};
