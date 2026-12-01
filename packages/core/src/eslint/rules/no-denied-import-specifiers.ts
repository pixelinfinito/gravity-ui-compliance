import type { Rule } from 'eslint';
import { extractStaticStringExpression, isModuleLoaderCall } from '../ast-helpers.js';
import { getRuleSettings } from '../context.js';

type AnyNode = Record<string, any>;

export const noDeniedImportSpecifiersRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Forbid importing or re-exporting specifiers (or subpaths below them) listed in policy.deniedImportSpecifiers across sources.include (including designSystem.path and excluded test files), and reject non-literal dynamic import()/require() as unanalysable.',
    },
    schema: [{ type: 'object', additionalProperties: true }],
  },
  create(context) {
    const settings = getRuleSettings(context);
    if (!settings) return {};
    const { policy } = settings;
    if (policy.deniedImportSpecifiers.length === 0) return {};

    function checkSpecifier(node: AnyNode, specifier: string): void {
      for (const denied of policy.deniedImportSpecifiers) {
        if (specifier === denied.specifier || specifier.startsWith(`${denied.specifier}/`)) {
          const reasonSuffix = denied.reason ? ` (${denied.reason})` : '';
          context.report({
            node: node as any,
            message: `Import specifier "${specifier}" is blocked by policy.deniedImportSpecifiers ("${denied.specifier}")${reasonSuffix}.`,
          });
          return;
        }
      }
    }

    function checkDynamicOrStaticExpression(
      reportNode: AnyNode,
      exprNode: AnyNode | undefined,
      loaderLabel: 'import()' | 'require()',
    ): void {
      if (!exprNode) {
        context.report({
          node: reportNode as any,
          message: `Unanalysable ${loaderLabel} without a static module specifier cannot be verified against policy.deniedImportSpecifiers.`,
        });
        return;
      }
      const staticSpec = extractStaticStringExpression(exprNode, context);
      if (staticSpec !== null) {
        checkSpecifier(reportNode, staticSpec);
        return;
      }
      context.report({
        node: exprNode as any,
        message: `Unanalysable dynamic ${loaderLabel} cannot be verified against policy.deniedImportSpecifiers. Use a static module specifier.`,
      });
    }

    return {
      ImportDeclaration(node: AnyNode) {
        if (typeof node.source?.value === 'string') {
          checkSpecifier(node, node.source.value);
        }
      },

      TSImportEqualsDeclaration(node: AnyNode) {
        if (node.moduleReference?.type === 'TSExternalModuleReference') {
          checkDynamicOrStaticExpression(node, node.moduleReference.expression, 'require()');
        }
      },

      TSImportType(node: AnyNode) {
        const spec =
          typeof node.source?.value === 'string'
            ? (node.source.value as string)
            : typeof node.argument?.literal?.value === 'string'
              ? (node.argument.literal.value as string)
              : typeof node.argument?.value === 'string'
                ? (node.argument.value as string)
                : null;
        if (spec !== null) {
          checkSpecifier(node, spec);
        }
      },

      ExportNamedDeclaration(node: AnyNode) {
        if (typeof node.source?.value === 'string') {
          checkSpecifier(node, node.source.value);
        }
      },

      ExportAllDeclaration(node: AnyNode) {
        if (typeof node.source?.value === 'string') {
          checkSpecifier(node, node.source.value);
        }
      },

      ImportExpression(node: AnyNode) {
        checkDynamicOrStaticExpression(node, node.source, 'import()');
      },

      CallExpression(node: AnyNode) {
        if (!isModuleLoaderCall(context, node)) return;
        checkDynamicOrStaticExpression(node, node.arguments?.[0], 'require()');
      },
    };
  },
};
