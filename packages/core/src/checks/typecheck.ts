import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import type { ComplianceViolation } from '../eslint/context.js';

function diagnosticToViolation(
  absRoot: string,
  diag: ts.Diagnostic,
  fallbackFile: string,
): ComplianceViolation {
  const message = ts.flattenDiagnosticMessageText(diag.messageText, ' ');
  let file = fallbackFile;
  let line = 1;
  let column = 1;
  if (diag.file && diag.start !== undefined) {
    file = path.relative(absRoot, diag.file.fileName).replace(/\\/g, '/');
    const pos = diag.file.getLineAndCharacterOfPosition(diag.start);
    line = pos.line + 1;
    column = pos.character + 1;
  }
  return {
    ruleId: `tsc/TS${diag.code}`,
    file,
    line,
    column,
    message,
    severity: 'error',
    replacement: null,
  };
}

export function runTypecheckGate(
  workspaceRoot: string,
  tsconfigPath?: string,
): ComplianceViolation[] {
  const absRoot = path.resolve(workspaceRoot);
  const explicit = tsconfigPath !== undefined;
  const resolvedConfigPath = explicit
    ? path.resolve(absRoot, tsconfigPath)
    : path.join(absRoot, 'tsconfig.json');
  const relConfigPath = path.relative(absRoot, resolvedConfigPath).replace(/\\/g, '/');

  if (!fs.existsSync(resolvedConfigPath)) {
    if (explicit) {
      return [
        {
          ruleId: 'tsc/config',
          file: relConfigPath,
          line: 1,
          column: 1,
          message: `Explicitly requested TypeScript config file was not found: "${resolvedConfigPath}".`,
          severity: 'error',
          replacement: null,
        },
      ];
    }
    return [];
  }

  const configFile = ts.readConfigFile(resolvedConfigPath, ts.sys.readFile);
  if (configFile.error) {
    return [diagnosticToViolation(absRoot, configFile.error, relConfigPath)];
  }

  const parsed = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    path.dirname(resolvedConfigPath),
    { noEmit: true },
    resolvedConfigPath,
  );

  const violations: ComplianceViolation[] = [];

  for (const diag of parsed.errors) {
    if (diag.category !== ts.DiagnosticCategory.Error) continue;
    violations.push(diagnosticToViolation(absRoot, diag, relConfigPath));
  }

  const program = ts.createProgram({
    rootNames: parsed.fileNames,
    options: { ...parsed.options, noEmit: true },
  });

  const diagnostics = ts.getPreEmitDiagnostics(program);
  for (const diag of diagnostics) {
    if (diag.category !== ts.DiagnosticCategory.Error) continue;
    violations.push(diagnosticToViolation(absRoot, diag, relConfigPath));
  }

  return violations;
}
