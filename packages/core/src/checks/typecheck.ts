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

export interface TypeScriptProject {
  absRoot: string;
  relConfigPath: string;
  /** Errors found while reading or parsing the config (reported by the typecheck gate). */
  configViolations: ComplianceViolation[];
  /** The compiled program, or null when no config exists or it could not be read. */
  program: ts.Program | null;
}

/**
 * Reads, parses and compiles the TypeScript project once, so callers that need both program
 * membership and diagnostics (the CLI's full check) do not build the project graph twice.
 */
export function loadTypeScriptProject(
  workspaceRoot: string,
  tsconfigPath?: string,
): TypeScriptProject {
  const absRoot = path.resolve(workspaceRoot);
  const explicit = tsconfigPath !== undefined;
  const resolvedConfigPath = explicit
    ? path.resolve(absRoot, tsconfigPath)
    : path.join(absRoot, 'tsconfig.json');
  const relConfigPath = path.relative(absRoot, resolvedConfigPath).replace(/\\/g, '/');

  if (!fs.existsSync(resolvedConfigPath)) {
    if (explicit) {
      return {
        absRoot,
        relConfigPath,
        program: null,
        configViolations: [
          {
            ruleId: 'tsc/config',
            file: relConfigPath,
            line: 1,
            column: 1,
            message: `Explicitly requested TypeScript config file was not found: "${resolvedConfigPath}".`,
            severity: 'error',
            replacement: null,
          },
        ],
      };
    }
    return { absRoot, relConfigPath, program: null, configViolations: [] };
  }

  const configFile = ts.readConfigFile(resolvedConfigPath, ts.sys.readFile);
  if (configFile.error) {
    return {
      absRoot,
      relConfigPath,
      program: null,
      configViolations: [diagnosticToViolation(absRoot, configFile.error, relConfigPath)],
    };
  }

  const parsed = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    path.dirname(resolvedConfigPath),
    { noEmit: true },
    resolvedConfigPath,
  );

  const configViolations: ComplianceViolation[] = [];
  for (const diag of parsed.errors) {
    if (diag.category !== ts.DiagnosticCategory.Error) continue;
    configViolations.push(diagnosticToViolation(absRoot, diag, relConfigPath));
  }

  const program = ts.createProgram({
    rootNames: parsed.fileNames,
    options: { ...parsed.options, noEmit: true },
  });
  return { absRoot, relConfigPath, program, configViolations };
}

/**
 * Files that belong to the project itself: every program member except default-library and
 * external-library (node_modules) files. Authored `.d.ts` files are kept.
 */
export function getProjectSourceFileSet(project: TypeScriptProject): Set<string> | null {
  const { program } = project;
  if (!program || project.configViolations.length > 0) return null;
  const members = new Set<string>();
  for (const sf of program.getSourceFiles()) {
    if (program.isSourceFileDefaultLibrary(sf)) continue;
    if (program.isSourceFileFromExternalLibrary(sf)) continue;
    const abs = path.resolve(sf.fileName);
    if (abs.split(path.sep).includes('node_modules')) continue;
    members.add(abs);
  }
  return members;
}

export function runTypecheckGate(
  workspaceRoot: string,
  tsconfigPath?: string,
  project: TypeScriptProject = loadTypeScriptProject(workspaceRoot, tsconfigPath),
): ComplianceViolation[] {
  const violations: ComplianceViolation[] = [...project.configViolations];
  if (!project.program) return violations;
  for (const diag of ts.getPreEmitDiagnostics(project.program)) {
    if (diag.category !== ts.DiagnosticCategory.Error) continue;
    violations.push(diagnosticToViolation(project.absRoot, diag, project.relConfigPath));
  }
  return violations;
}
