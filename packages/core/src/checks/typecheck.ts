import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import type { ComplianceViolation } from '../eslint/context.js';

export function runTypecheckGate(
  workspaceRoot: string,
  tsconfigPath?: string,
): ComplianceViolation[] {
  const absRoot = path.resolve(workspaceRoot);
  const resolvedConfigPath = tsconfigPath
    ? path.resolve(absRoot, tsconfigPath)
    : path.join(absRoot, 'tsconfig.json');

  if (!fs.existsSync(resolvedConfigPath)) {
    return [];
  }

  const configFile = ts.readConfigFile(resolvedConfigPath, ts.sys.readFile);
  if (configFile.error) {
    return [
      {
        ruleId: 'tsc/config',
        file: path.relative(absRoot, resolvedConfigPath).replace(/\\/g, '/'),
        line: 1,
        column: 1,
        message: ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n'),
        severity: 'error',
        replacement: null,
      },
    ];
  }

  const parsed = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    path.dirname(resolvedConfigPath),
    { noEmit: true },
    resolvedConfigPath,
  );

  const program = ts.createProgram({
    rootNames: parsed.fileNames,
    options: { ...parsed.options, noEmit: true },
  });

  const diagnostics = ts.getPreEmitDiagnostics(program);
  const violations: ComplianceViolation[] = [];

  for (const diag of diagnostics) {
    if (diag.category !== ts.DiagnosticCategory.Error) continue;
    const message = ts.flattenDiagnosticMessageText(diag.messageText, ' ');
    let file = 'tsconfig.json';
    let line = 1;
    let column = 1;
    if (diag.file && diag.start !== undefined) {
      file = path.relative(absRoot, diag.file.fileName).replace(/\\/g, '/');
      const pos = diag.file.getLineAndCharacterOfPosition(diag.start);
      line = pos.line + 1;
      column = pos.character + 1;
    }
    violations.push({
      ruleId: `tsc/TS${diag.code}`,
      file,
      line,
      column,
      message,
      severity: 'error',
      replacement: null,
    });
  }

  return violations;
}
