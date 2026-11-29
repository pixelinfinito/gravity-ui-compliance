import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {
  collectPropsFromDeclaration,
  collectPropsFromTypeNode,
  resolveDtsPath,
} from './gravity-extractor.js';
import {
  DesignSystemComponentContract,
  DesignSystemMetadata,
  GravityPackageMetadata,
} from './types.js';

function resolveSourceFile(baseDir: string, specifier: string): string | null {
  const abs = path.resolve(baseDir, specifier);
  const candidates = [
    abs,
    abs.replace(/\.(m|c)?js$/, '.ts'),
    abs.replace(/\.(m|c)?js$/, '.tsx'),
    abs.replace(/\.(m|c)?js$/, '.d.ts'),
    `${abs}.tsx`,
    `${abs}.ts`,
    `${abs}.d.ts`,
    path.join(abs, 'index.tsx'),
    path.join(abs, 'index.ts'),
    path.join(abs, 'index.d.ts'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}

function findEntryFile(dsDir: string): string | null {
  const directCandidates = [
    path.join(dsDir, 'src', 'index.ts'),
    path.join(dsDir, 'src', 'index.tsx'),
    path.join(dsDir, 'index.ts'),
    path.join(dsDir, 'index.tsx'),
    path.join(dsDir, 'index.d.ts'),
  ];
  for (const c of directCandidates) {
    if (fs.existsSync(c)) return c;
  }

  const pkgPath = path.join(dsDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      types?: string;
      typings?: string;
      main?: string;
      module?: string;
      exports?: Record<string, unknown>;
    };
    const rootExport = pkg.exports?.['.'];
    if (typeof rootExport === 'string') {
      const r = resolveDtsPath(dsDir, rootExport);
      if (r) return r;
    } else if (rootExport && typeof rootExport === 'object') {
      const obj = rootExport as Record<string, unknown>;
      for (const k of ['types', 'import', 'default', 'require']) {
        if (typeof obj[k] === 'string') {
          const r = resolveDtsPath(dsDir, obj[k] as string);
          if (r) return r;
        }
      }
    }
    for (const field of [pkg.types, pkg.typings, pkg.module, pkg.main]) {
      const r = resolveDtsPath(dsDir, field);
      if (r) return r;
    }
  }
  return null;
}

interface ParsedModule {
  filePath: string;
  sourceFile: ts.SourceFile;
  typeDecls: Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>;
  valueImports: Map<string, { module: string; importedName: string }>;
  typeImports: Map<string, { module: string; importedName: string }>;
  localValues: Map<string, ts.Node>;
}

function parseModule(filePath: string): ParsedModule {
  const text = fs.readFileSync(filePath, 'utf8');
  const scriptKind = filePath.endsWith('.tsx') || filePath.endsWith('.jsx')
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, scriptKind);
  const typeDecls = new Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>();
  const valueImports = new Map<string, { module: string; importedName: string }>();
  const typeImports = new Map<string, { module: string; importedName: string }>();
  const localValues = new Map<string, ts.Node>();

  for (const stmt of sourceFile.statements) {
    if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
      typeDecls.set(stmt.name.text, stmt);
    } else if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const mod = stmt.moduleSpecifier.text;
      const clause = stmt.importClause;
      if (!clause) continue;
      if (clause.name) {
        if (clause.isTypeOnly) {
          typeImports.set(clause.name.text, { module: mod, importedName: 'default' });
        } else {
          valueImports.set(clause.name.text, { module: mod, importedName: 'default' });
        }
      }
      if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) {
          const importedName = el.propertyName ? el.propertyName.text : el.name.text;
          const localName = el.name.text;
          if (clause.isTypeOnly || el.isTypeOnly) {
            typeImports.set(localName, { module: mod, importedName });
          } else {
            valueImports.set(localName, { module: mod, importedName });
            typeImports.set(localName, { module: mod, importedName });
          }
        }
      }
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      localValues.set(stmt.name.text, stmt);
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      localValues.set(stmt.name.text, stmt);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          localValues.set(decl.name.text, decl);
        }
      }
    }
  }

  return { filePath, sourceFile, typeDecls, valueImports, typeImports, localValues };
}

function hasExportModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const mods = ts.getModifiers(node);
  return Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function extractPropsTypeFromComponentNode(node: ts.Node): ts.TypeNode | null {
  if (ts.isFunctionDeclaration(node)) {
    const firstParam = node.parameters[0];
    return firstParam?.type ?? null;
  }
  if (ts.isVariableDeclaration(node)) {
    // React.FC<Props> / FunctionComponent<Props> / ComponentType<Props>
    if (node.type && ts.isTypeReferenceNode(node.type)) {
      const name = node.type.typeName.getText();
      if (/(?:^|\.)(?:FC|FunctionComponent|VFC|ComponentType|ForwardRefExoticComponent)$/.test(name)) {
        return node.type.typeArguments?.[0] ?? null;
      }
    }
    if (node.initializer) {
      let init: ts.Expression = node.initializer;
      while (ts.isParenthesizedExpression(init)) init = init.expression;
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
        return init.parameters[0]?.type ?? null;
      }
      if (ts.isCallExpression(init)) {
        const callee = init.expression.getText();
        // React.forwardRef<Ref, Props>((props, ref) => ...)
        if (callee.endsWith('forwardRef')) {
          if (init.typeArguments && init.typeArguments.length >= 2) {
            return init.typeArguments[1] ?? null;
          }
          const arg = init.arguments[0];
          if (arg && (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg))) {
            return arg.parameters[0]?.type ?? null;
          }
        }
        // React.memo(...)
        if (callee.endsWith('memo')) {
          const arg = init.arguments[0];
          if (arg && (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg))) {
            return arg.parameters[0]?.type ?? null;
          }
        }
      }
    }
  }
  return null;
}

export function extractDesignSystemMetadata(
  workspaceRoot: string,
  dsPackage: string,
  dsRelativePath: string,
  gravityPackages: Record<string, GravityPackageMetadata>,
): DesignSystemMetadata {
  const localDir = path.resolve(workspaceRoot, dsRelativePath);
  const dsDir = fs.existsSync(localDir)
    ? localDir
    : path.join(workspaceRoot, 'node_modules', dsPackage);

  if (!fs.existsSync(dsDir)) {
    return {
      package: dsPackage,
      path: dsRelativePath,
      found: false,
      exports: [],
      components: {},
    };
  }

  const entryFile = findEntryFile(dsDir);
  if (!entryFile) {
    return {
      package: dsPackage,
      path: dsRelativePath,
      found: true,
      exports: [],
      components: {},
    };
  }

  const modCache = new Map<string, ParsedModule>();
  const getMod = (fp: string): ParsedModule => {
    let hit = modCache.get(fp);
    if (!hit) {
      hit = parseModule(fp);
      modCache.set(fp, hit);
    }
    return hit;
  };

  const resolveImportedTypeProps = (
    fromFile: string,
    typeName: string,
    depth: number,
  ): { props: string[]; allowsHtmlProps: boolean } => {
    if (depth > 5) return { props: [], allowsHtmlProps: false };
    const mod = getMod(fromFile);
    const localDecl = mod.typeDecls.get(typeName);
    if (localDecl) {
      const res = collectPropsFromDeclaration(
        localDecl,
        mod.typeDecls,
        (nextName) => resolveImportedTypeProps(fromFile, nextName, depth + 1),
        new Set([typeName]),
      );
      return { props: [...res.props], allowsHtmlProps: res.allowsHtmlProps };
    }

    const imp = mod.typeImports.get(typeName);
    if (!imp) return { props: [], allowsHtmlProps: false };

    if (imp.module.startsWith('@gravity-ui/')) {
      const pkg = gravityPackages[imp.module];
      if (pkg) {
        // Match e.g. ButtonProps -> Button polymorphic contract
        const compName = imp.importedName.replace(/Props$/, '');
        const poly = pkg.polymorphicComponents[compName];
        if (poly) {
          return { props: poly.declaredProps, allowsHtmlProps: poly.allowsHtmlProps };
        }
      }
      return { props: [], allowsHtmlProps: false };
    }

    if (imp.module.startsWith('.')) {
      const nextFile = resolveSourceFile(path.dirname(fromFile), imp.module);
      if (nextFile) {
        return resolveImportedTypeProps(nextFile, imp.importedName, depth + 1);
      }
    }
    return { props: [], allowsHtmlProps: false };
  };

  const exportedSymbols = new Set<string>();
  const components: Record<string, DesignSystemComponentContract> = {};

  const resolveSymbolContract = (
    filePath: string,
    localName: string,
    exportedName: string,
    visitedFiles: Set<string>,
    depth: number,
  ): DesignSystemComponentContract | null => {
    if (depth > 8) return null;
    const mod = getMod(filePath);
    const relSource = path.relative(workspaceRoot, filePath).replace(/\\/g, '/');

    // Check if localName is directly imported from @gravity-ui/*
    const imp = mod.valueImports.get(localName);
    if (imp) {
      if (imp.module.startsWith('@gravity-ui/')) {
        return {
          name: exportedName,
          kind: 'transparent-gravity-reexport',
          gravitySource: {
            package: imp.module,
            importName: imp.importedName,
          },
          declaredProps: null,
          allowsHtmlProps: false,
          sourceFile: relSource,
        };
      }
      if (imp.module.startsWith('.')) {
        const nextFile = resolveSourceFile(path.dirname(filePath), imp.module);
        if (nextFile) {
          return resolveSymbolContract(nextFile, imp.importedName, exportedName, visitedFiles, depth + 1);
        }
      }
    }

    const localDecl = mod.localValues.get(localName);
    if (localDecl) {
      // Check if local const is a direct alias to a Gravity import: `const MyBtn = GravityButton;`
      if (ts.isVariableDeclaration(localDecl) && localDecl.initializer && ts.isIdentifier(localDecl.initializer)) {
        const aliased = mod.valueImports.get(localDecl.initializer.text);
        if (aliased && aliased.module.startsWith('@gravity-ui/')) {
          return {
            name: exportedName,
            kind: 'transparent-gravity-reexport',
            gravitySource: {
              package: aliased.module,
              importName: aliased.importedName,
            },
            declaredProps: null,
            allowsHtmlProps: false,
            sourceFile: relSource,
          };
        }
      }

      const propsTypeNode = extractPropsTypeFromComponentNode(localDecl);
      if (propsTypeNode) {
        const collected = collectPropsFromTypeNode(
          propsTypeNode,
          mod.typeDecls,
          (tName) => resolveImportedTypeProps(filePath, tName, 0),
        );
        return {
          name: exportedName,
          kind: 'custom-wrapper',
          declaredProps: [...collected.props].sort(),
          allowsHtmlProps: collected.allowsHtmlProps,
          sourceFile: relSource,
        };
      }

      return {
        name: exportedName,
        kind: 'local',
        declaredProps: null,
        allowsHtmlProps: false,
        sourceFile: relSource,
      };
    }

    return null;
  };

  const visitExports = (filePath: string, visited = new Set<string>(), depth = 0): void => {
    if (visited.has(filePath) || depth > 8) return;
    visited.add(filePath);
    const mod = getMod(filePath);
    const relSource = path.relative(workspaceRoot, filePath).replace(/\\/g, '/');

    for (const stmt of mod.sourceFile.statements) {
      if (ts.isExportDeclaration(stmt)) {
        if (stmt.isTypeOnly) continue;
        const spec = stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
          ? stmt.moduleSpecifier.text
          : null;

        if (!stmt.exportClause) {
          // export * from '...'
          if (spec && spec.startsWith('.')) {
            const nextFile = resolveSourceFile(path.dirname(filePath), spec);
            if (nextFile) visitExports(nextFile, visited, depth + 1);
          } else if (spec && spec.startsWith('@gravity-ui/')) {
            const gravPkg = gravityPackages[spec];
            if (gravPkg) {
              for (const sym of gravPkg.exports) {
                exportedSymbols.add(sym);
                if (/^[A-Z]/.test(sym)) {
                  components[sym] = {
                    name: sym,
                    kind: 'transparent-gravity-reexport',
                    gravitySource: { package: spec, importName: sym },
                    declaredProps: null,
                    allowsHtmlProps: false,
                    sourceFile: relSource,
                  };
                }
              }
            }
          }
          continue;
        }

        if (ts.isNamedExports(stmt.exportClause)) {
          for (const el of stmt.exportClause.elements) {
            if (el.isTypeOnly) continue;
            const localOrImported = el.propertyName ? el.propertyName.text : el.name.text;
            const exportedName = el.name.text;
            exportedSymbols.add(exportedName);

            if (spec && spec.startsWith('@gravity-ui/')) {
              if (/^[A-Z]/.test(exportedName)) {
                components[exportedName] = {
                  name: exportedName,
                  kind: 'transparent-gravity-reexport',
                  gravitySource: {
                    package: spec,
                    importName: localOrImported,
                  },
                  declaredProps: null,
                  allowsHtmlProps: false,
                  sourceFile: relSource,
                };
              }
            } else if (spec && spec.startsWith('.')) {
              const nextFile = resolveSourceFile(path.dirname(filePath), spec);
              if (nextFile && /^[A-Z]/.test(exportedName)) {
                const contract = resolveSymbolContract(
                  nextFile,
                  localOrImported,
                  exportedName,
                  visited,
                  depth + 1,
                );
                if (contract) {
                  components[exportedName] = contract;
                }
              }
            } else if (!spec && /^[A-Z]/.test(exportedName)) {
              const contract = resolveSymbolContract(
                filePath,
                localOrImported,
                exportedName,
                visited,
                depth + 1,
              );
              if (contract) {
                components[exportedName] = contract;
              }
            }
          }
        }
      } else if (
        (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) &&
        stmt.name &&
        hasExportModifier(stmt)
      ) {
        const name = stmt.name.text;
        exportedSymbols.add(name);
        if (/^[A-Z]/.test(name)) {
          const contract = resolveSymbolContract(filePath, name, name, visited, depth + 1);
          if (contract) components[name] = contract;
        }
      } else if (ts.isVariableStatement(stmt) && hasExportModifier(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) {
            const name = decl.name.text;
            exportedSymbols.add(name);
            if (/^[A-Z]/.test(name)) {
              const contract = resolveSymbolContract(filePath, name, name, visited, depth + 1);
              if (contract) components[name] = contract;
            }
          }
        }
      }
    }
  };

  visitExports(entryFile);

  const sortedComponents: Record<string, DesignSystemComponentContract> = {};
  for (const key of Object.keys(components).sort()) {
    sortedComponents[key] = components[key]!;
  }

  return {
    package: dsPackage,
    path: dsRelativePath,
    found: true,
    exports: [...exportedSymbols].sort(),
    components: sortedComponents,
  };
}
