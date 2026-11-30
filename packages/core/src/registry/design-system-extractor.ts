import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {
  CollectedProps,
  collectPropsFromDeclaration,
  collectPropsFromTypeNode,
  resolveDtsPath,
  resolveExportTarget,
} from './gravity-extractor.js';
import {
  DesignSystemComponentContract,
  DesignSystemMetadata,
  GravityPackageMetadata,
} from './types.js';

function isTypedSourcePath(filePath: string): boolean {
  return /\.(d\.[cm]?ts|[cm]?tsx?)$/.test(filePath);
}

function resolveSourceFile(baseDir: string, specifier: string): string | null {
  const abs = path.resolve(baseDir, specifier);
  const candidates: string[] = [];

  if (/\.cjs$/.test(abs)) {
    // Prefer typed source/declaration siblings before emitted CommonJS runtime code
    candidates.push(
      abs.replace(/\.cjs$/, '.cts'),
      abs.replace(/\.cjs$/, '.d.cts'),
      abs.replace(/\.cjs$/, '.ts'),
      abs.replace(/\.cjs$/, '.tsx'),
      abs.replace(/\.cjs$/, '.d.ts'),
      abs,
    );
  } else if (/\.mjs$/.test(abs)) {
    // Prefer typed source/declaration siblings before emitted ESM runtime code
    candidates.push(
      abs.replace(/\.mjs$/, '.mts'),
      abs.replace(/\.mjs$/, '.d.mts'),
      abs.replace(/\.mjs$/, '.ts'),
      abs.replace(/\.mjs$/, '.tsx'),
      abs.replace(/\.mjs$/, '.d.ts'),
      abs,
    );
  } else if (/\.js$/.test(abs)) {
    // Prefer typed source/declaration siblings before emitted JS runtime code
    candidates.push(
      abs.replace(/\.js$/, '.ts'),
      abs.replace(/\.js$/, '.tsx'),
      abs.replace(/\.js$/, '.d.ts'),
      abs.replace(/\.js$/, '.d.mts'),
      abs.replace(/\.js$/, '.d.cts'),
      abs,
    );
  } else {
    candidates.push(
      abs,
      `${abs}.tsx`,
      `${abs}.ts`,
      `${abs}.d.ts`,
      `${abs}.d.mts`,
      `${abs}.d.cts`,
      path.join(abs, 'index.tsx'),
      path.join(abs, 'index.ts'),
      path.join(abs, 'index.d.ts'),
      `${abs}.jsx`,
      `${abs}.js`,
    );
  }

  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}

/**
 * Resolves the design-system package's declared public entry point FIRST (package.json
 * `exports["."]` -> `types` -> `typings` -> `module` -> `main`), falling back to
 * conventional `src/index.*` / `index.*` only when the manifest does not declare an entry
 * and does not define a subpath-only `exports` map that omits `"."`.
 */
export function findDesignSystemEntryFile(dsDir: string): string | null {
  const pkgPath = path.join(dsDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      types?: string;
      typings?: string;
      main?: string;
      module?: string;
      exports?: Record<string, unknown> | string;
    };

    const topLevelTypes = resolveDtsPath(dsDir, pkg.types) ?? resolveDtsPath(dsDir, pkg.typings);

    if (typeof pkg.exports === 'string') {
      const fromExports = resolveDtsPath(dsDir, pkg.exports);
      if (fromExports && isTypedSourcePath(fromExports)) return fromExports;
      if (topLevelTypes) return topLevelTypes;
      if (fromExports) return fromExports;
    } else if (pkg.exports && typeof pkg.exports === 'object') {
      const exportKeys = Object.keys(pkg.exports);
      const isSubpathMap = exportKeys.some((k) => k.startsWith('.'));

      if ('.' in pkg.exports) {
        const target = resolveExportTarget(pkg.exports['.']);
        const fromTargetTypes = resolveDtsPath(dsDir, target.types);
        if (fromTargetTypes) return fromTargetTypes;
        const fromTargetJs = resolveDtsPath(dsDir, target.js);
        if (fromTargetJs && isTypedSourcePath(fromTargetJs)) return fromTargetJs;
        if (topLevelTypes) return topLevelTypes;
        if (fromTargetJs) return fromTargetJs;
      } else if (isSubpathMap) {
        // Explicit subpath-only exports map (no "." entry): package has no public root export
        return null;
      } else {
        // Conditional root exports map (e.g. { types: ..., import: ... })
        const target = resolveExportTarget(pkg.exports);
        const fromTargetTypes = resolveDtsPath(dsDir, target.types);
        if (fromTargetTypes) return fromTargetTypes;
        const fromTargetJs = resolveDtsPath(dsDir, target.js);
        if (fromTargetJs && isTypedSourcePath(fromTargetJs)) return fromTargetJs;
        if (topLevelTypes) return topLevelTypes;
        if (fromTargetJs) return fromTargetJs;
      }
    }

    for (const field of [pkg.types, pkg.typings, pkg.module, pkg.main]) {
      const r = resolveDtsPath(dsDir, field);
      if (r) return r;
    }
  }

  const conventionalCandidates = [
    path.join(dsDir, 'src', 'index.ts'),
    path.join(dsDir, 'src', 'index.tsx'),
    path.join(dsDir, 'index.ts'),
    path.join(dsDir, 'index.tsx'),
    path.join(dsDir, 'index.d.ts'),
  ];
  for (const c of conventionalCandidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

interface NamedReexport {
  module: string | null;
  importedName: string;
}

interface ParsedModule {
  filePath: string;
  sourceFile: ts.SourceFile;
  typeDecls: Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>;
  valueImports: Map<string, { module: string; importedName: string }>;
  typeImports: Map<string, { module: string; importedName: string }>;
  namespaceImports: Map<string, string>;
  reactNamespaces: Set<string>;
  localValues: Map<string, ts.Node>;
  exportedLocalValues: Set<string>;
  defaultExportNode: ts.Node | null;
  defaultExportIdentifier: string | null;
  namedReexports: Map<string, NamedReexport>;
  starReexports: string[];
}

function hasDefaultModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const mods = ts.getModifiers(node);
  return Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword));
}

function parseModule(filePath: string): ParsedModule {
  const text = fs.readFileSync(filePath, 'utf8');
  const scriptKind =
    filePath.endsWith('.tsx') || filePath.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, scriptKind);
  const typeDecls = new Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>();
  const valueImports = new Map<string, { module: string; importedName: string }>();
  const typeImports = new Map<string, { module: string; importedName: string }>();
  const namespaceImports = new Map<string, string>();
  const reactNamespaces = new Set<string>();
  const localValues = new Map<string, ts.Node>();
  const exportedLocalValues = new Set<string>();
  let defaultExportNode: ts.Node | null = null;
  let defaultExportIdentifier: string | null = null;
  const namedReexports = new Map<string, NamedReexport>();
  const starReexports: string[] = [];

  for (const stmt of sourceFile.statements) {
    if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
      typeDecls.set(stmt.name.text, stmt);
    } else if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const mod = stmt.moduleSpecifier.text;
      const clause = stmt.importClause;
      if (!clause) continue;
      if (clause.name) {
        if (mod === 'react') reactNamespaces.add(clause.name.text);
        if (clause.isTypeOnly) {
          typeImports.set(clause.name.text, { module: mod, importedName: 'default' });
        } else {
          valueImports.set(clause.name.text, { module: mod, importedName: 'default' });
        }
      }
      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          const nsName = clause.namedBindings.name.text;
          namespaceImports.set(nsName, mod);
          if (mod === 'react') reactNamespaces.add(nsName);
        } else if (ts.isNamedImports(clause.namedBindings)) {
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
      }
    } else if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      if (ts.isIdentifier(stmt.expression)) {
        defaultExportIdentifier = stmt.expression.text;
      } else {
        defaultExportNode = stmt.expression;
      }
    } else if (ts.isExportDeclaration(stmt) && !stmt.isTypeOnly) {
      const spec =
        stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
          ? stmt.moduleSpecifier.text
          : null;
      if (!stmt.exportClause && spec) {
        starReexports.push(spec);
      } else if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          if (el.isTypeOnly) continue;
          const importedName = el.propertyName ? el.propertyName.text : el.name.text;
          const exportedName = el.name.text;
          namedReexports.set(exportedName, { module: spec, importedName });
        }
      }
    } else if (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) {
      if (hasExportModifier(stmt) && hasDefaultModifier(stmt)) {
        defaultExportNode = stmt;
      }
      if (stmt.name) {
        localValues.set(stmt.name.text, stmt);
        if (hasExportModifier(stmt) && !hasDefaultModifier(stmt)) {
          exportedLocalValues.add(stmt.name.text);
        }
      }
    } else if (ts.isVariableStatement(stmt)) {
      const isExported = hasExportModifier(stmt) && !hasDefaultModifier(stmt);
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          localValues.set(decl.name.text, decl);
          if (isExported) {
            exportedLocalValues.add(decl.name.text);
          }
        }
      }
    }
  }

  return {
    filePath,
    sourceFile,
    typeDecls,
    valueImports,
    typeImports,
    namespaceImports,
    reactNamespaces,
    localValues,
    exportedLocalValues,
    defaultExportNode,
    defaultExportIdentifier,
    namedReexports,
    starReexports,
  };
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
    if (node.type) {
      if (ts.isTypeReferenceNode(node.type)) {
        const name = node.type.typeName.getText();
        if (
          /(?:^|\.)(?:FC|FunctionComponent|VFC|ComponentType|ForwardRefExoticComponent)$/.test(name)
        ) {
          return node.type.typeArguments?.[0] ?? null;
        }
      } else if (ts.isFunctionTypeNode(node.type)) {
        return node.type.parameters[0]?.type ?? null;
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
        if (callee.endsWith('forwardRef')) {
          if (init.typeArguments && init.typeArguments.length >= 2) {
            return init.typeArguments[1] ?? null;
          }
          const arg = init.arguments[0];
          if (arg && (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg))) {
            return arg.parameters[0]?.type ?? null;
          }
        }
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

  const entryFile = findDesignSystemEntryFile(dsDir);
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
    activeStack: Set<string>,
    resolvedTypeArgs?: CollectedProps[],
    namespaceModule?: string,
  ): { props: string[]; allowsHtmlProps: boolean; omittedHtmlProps: string[] } => {
    const stackKey = `${fromFile}::${namespaceModule ?? ''}::${typeName}`;
    if (activeStack.has(stackKey)) {
      return { props: [], allowsHtmlProps: false, omittedHtmlProps: [] };
    }
    const nextStack = new Set(activeStack);
    nextStack.add(stackKey);

    if (namespaceModule) {
      if (namespaceModule.startsWith('.')) {
        const nextFile = resolveSourceFile(path.dirname(fromFile), namespaceModule);
        if (nextFile) {
          return resolveImportedTypeProps(nextFile, typeName, nextStack, resolvedTypeArgs);
        }
      }
      return { props: [], allowsHtmlProps: false, omittedHtmlProps: [] };
    }

    const mod = getMod(fromFile);
    const localDecl = mod.typeDecls.get(typeName);
    if (localDecl) {
      const typeParamMap =
        localDecl.typeParameters && resolvedTypeArgs && resolvedTypeArgs.length > 0
          ? new Map(
              localDecl.typeParameters
                .map((p, i) => [p.name.text, resolvedTypeArgs[i]] as const)
                .filter((entry): entry is readonly [string, CollectedProps] => Boolean(entry[1])),
            )
          : undefined;
      const res = collectPropsFromDeclaration(
        localDecl,
        mod.typeDecls,
        (nextName, nextArgs, nextNs) =>
          resolveImportedTypeProps(fromFile, nextName, nextStack, nextArgs, nextNs),
        new Set([typeName]),
        {
          reactNamespaces: mod.reactNamespaces,
          namespaceImports: mod.namespaceImports,
          typeParamMap,
        },
      );
      return {
        props: [...res.props],
        allowsHtmlProps: res.allowsHtmlProps,
        omittedHtmlProps: [...res.omittedHtmlProps],
      };
    }

    const imp = mod.typeImports.get(typeName);
    if (!imp) return { props: [], allowsHtmlProps: false, omittedHtmlProps: [] };

    if (imp.module.startsWith('@gravity-ui/')) {
      const pkg = gravityPackages[imp.module];
      if (pkg) {
        const compName = imp.importedName.replace(/Props$/, '');
        const poly = pkg.polymorphicComponents[compName];
        if (poly) {
          return {
            props: poly.declaredProps,
            allowsHtmlProps: poly.allowsHtmlProps,
            omittedHtmlProps: poly.omittedHtmlProps ?? [],
          };
        }
      }
      return { props: [], allowsHtmlProps: false, omittedHtmlProps: [] };
    }

    if (imp.module.startsWith('.')) {
      const nextFile = resolveSourceFile(path.dirname(fromFile), imp.module);
      if (nextFile) {
        return resolveImportedTypeProps(nextFile, imp.importedName, nextStack, resolvedTypeArgs);
      }
    }
    return { props: [], allowsHtmlProps: false, omittedHtmlProps: [] };
  };

  const exportedSymbols = new Set<string>();
  const components: Record<string, DesignSystemComponentContract> = {};

  const buildContractForLocalNode = (
    filePath: string,
    localDecl: ts.Node,
    exportedName: string,
    visitedSymbols: Set<string>,
  ): DesignSystemComponentContract => {
    const mod = getMod(filePath);
    const relSource = path.relative(workspaceRoot, filePath).replace(/\\/g, '/');

    if (
      ts.isVariableDeclaration(localDecl) &&
      localDecl.initializer &&
      ts.isIdentifier(localDecl.initializer)
    ) {
      const targetContract = resolveLocalBindingContract(
        filePath,
        localDecl.initializer.text,
        exportedName,
        visitedSymbols,
      );
      if (targetContract) return targetContract;
    }

    const propsTypeNode = extractPropsTypeFromComponentNode(localDecl);
    if (propsTypeNode) {
      const collected = collectPropsFromTypeNode(
        propsTypeNode,
        mod.typeDecls,
        (tName, tArgs, tNs) => resolveImportedTypeProps(filePath, tName, new Set(), tArgs, tNs),
        new Set(),
        {
          reactNamespaces: mod.reactNamespaces,
          namespaceImports: mod.namespaceImports,
        },
      );
      return {
        name: exportedName,
        kind: 'custom-wrapper',
        declaredProps: [...collected.props].sort(),
        allowsHtmlProps: collected.allowsHtmlProps,
        ...(collected.omittedHtmlProps.size > 0
          ? { omittedHtmlProps: [...collected.omittedHtmlProps].sort() }
          : {}),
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
  };

  /**
   * Resolves a local (possibly non-exported) value binding inside `filePath` — used when
   * `filePath` itself exports that binding directly or via `export { Internal as Button }`.
   */
  const resolveLocalBindingContract = (
    filePath: string,
    localName: string,
    exportedName: string,
    visitedSymbols: Set<string>,
  ): DesignSystemComponentContract | null => {
    const key = `local::${filePath}::${localName}`;
    if (visitedSymbols.has(key)) return null;
    const nextVisited = new Set(visitedSymbols);
    nextVisited.add(key);

    const mod = getMod(filePath);
    const relSource = path.relative(workspaceRoot, filePath).replace(/\\/g, '/');

    // 1. Imported binding in this module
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
          return resolveExportedSymbolContract(
            nextFile,
            imp.importedName,
            exportedName,
            nextVisited,
          );
        }
      }
    }

    // 2. Local declaration in this module
    const localDecl = mod.localValues.get(localName);
    if (localDecl) {
      return buildContractForLocalNode(filePath, localDecl, exportedName, nextVisited);
    }

    return null;
  };

  /**
   * Resolves a PUBLICLY EXPORTED symbol from `filePath` (never matching private local bindings
   * when traversing barrels, imports, or `export * from './...'` chains).
   */
  const resolveExportedSymbolContract = (
    filePath: string,
    symbolName: string,
    exportedName: string,
    visitedSymbols: Set<string>,
  ): DesignSystemComponentContract | null => {
    const key = `export::${filePath}::${symbolName}`;
    if (visitedSymbols.has(key)) return null;
    const nextVisited = new Set(visitedSymbols);
    nextVisited.add(key);

    const mod = getMod(filePath);
    const relSource = path.relative(workspaceRoot, filePath).replace(/\\/g, '/');

    if (symbolName === 'default') {
      if (mod.defaultExportIdentifier) {
        return resolveLocalBindingContract(
          filePath,
          mod.defaultExportIdentifier,
          exportedName,
          nextVisited,
        );
      }
      if (mod.defaultExportNode) {
        return buildContractForLocalNode(filePath, mod.defaultExportNode, exportedName, nextVisited);
      }
    }

    // 1. Named export / re-export in this module:
    //    `export { Internal as Button }` (module === null)
    //    `export { Button } from '@gravity-ui/uikit'` or `export { Button } from './buttons'`
    const reexp = mod.namedReexports.get(symbolName);
    if (reexp) {
      if (reexp.module === null) {
        return resolveLocalBindingContract(filePath, reexp.importedName, exportedName, nextVisited);
      }
      if (reexp.module.startsWith('@gravity-ui/')) {
        return {
          name: exportedName,
          kind: 'transparent-gravity-reexport',
          gravitySource: {
            package: reexp.module,
            importName: reexp.importedName,
          },
          declaredProps: null,
          allowsHtmlProps: false,
          sourceFile: relSource,
        };
      }
      if (reexp.module.startsWith('.')) {
        const nextFile = resolveSourceFile(path.dirname(filePath), reexp.module);
        if (nextFile) {
          return resolveExportedSymbolContract(
            nextFile,
            reexp.importedName,
            exportedName,
            nextVisited,
          );
        }
      }
    }

    // 2. Directly exported local declaration in this module (excludes private helpers & export default)
    if (mod.exportedLocalValues.has(symbolName)) {
      return resolveLocalBindingContract(filePath, symbolName, exportedName, nextVisited);
    }

    // 3. Star re-exports in this module: `export * from './...'` or `export * from '@gravity-ui/...'`
    //    Strictly resolves through each target module's PUBLIC exports so a private binding in an
    //    earlier star target cannot shadow a public export from a later star target.
    if (symbolName !== 'default') {
      for (const starSpec of mod.starReexports) {
        if (starSpec.startsWith('@gravity-ui/')) {
          const gravPkg = gravityPackages[starSpec];
          if (gravPkg && gravPkg.exports.includes(symbolName)) {
            return {
              name: exportedName,
              kind: 'transparent-gravity-reexport',
              gravitySource: {
                package: starSpec,
                importName: symbolName,
              },
              declaredProps: null,
              allowsHtmlProps: false,
              sourceFile: relSource,
            };
          }
        } else if (starSpec.startsWith('.')) {
          const nextFile = resolveSourceFile(path.dirname(filePath), starSpec);
          if (nextFile) {
            const found = resolveExportedSymbolContract(
              nextFile,
              symbolName,
              exportedName,
              nextVisited,
            );
            if (found) return found;
          }
        }
      }
    }

    return null;
  };

  const visitExports = (filePath: string, visited = new Set<string>()): void => {
    if (visited.has(filePath)) return;
    visited.add(filePath);
    const mod = getMod(filePath);
    const relSource = path.relative(workspaceRoot, filePath).replace(/\\/g, '/');

    for (const stmt of mod.sourceFile.statements) {
      if (ts.isExportDeclaration(stmt)) {
        if (stmt.isTypeOnly) continue;
        const spec =
          stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
            ? stmt.moduleSpecifier.text
            : null;

        if (!stmt.exportClause) {
          if (spec && spec.startsWith('.')) {
            const nextFile = resolveSourceFile(path.dirname(filePath), spec);
            if (nextFile) visitExports(nextFile, visited);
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

        if (ts.isNamespaceExport(stmt.exportClause)) {
          const nsName = stmt.exportClause.name.text;
          if (nsName && nsName !== 'default') {
            exportedSymbols.add(nsName);
          }
          continue;
        }

        if (ts.isNamedExports(stmt.exportClause)) {
          for (const el of stmt.exportClause.elements) {
            if (el.isTypeOnly) continue;
            const localOrImported = el.propertyName ? el.propertyName.text : el.name.text;
            const exportedName = el.name.text;
            if (exportedName === 'default') continue;

            // Skip type-only local re-exports like `interface CardProps {}; export { CardProps }`
            if (
              !spec &&
              mod.typeDecls.has(localOrImported) &&
              !mod.localValues.has(localOrImported) &&
              !mod.valueImports.has(localOrImported)
            ) {
              continue;
            }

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
                const contract = resolveExportedSymbolContract(
                  nextFile,
                  localOrImported,
                  exportedName,
                  new Set(),
                );
                if (contract) {
                  components[exportedName] = contract;
                }
              }
            } else if (!spec && /^[A-Z]/.test(exportedName)) {
              const contract = resolveLocalBindingContract(
                filePath,
                localOrImported,
                exportedName,
                new Set(),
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
        hasExportModifier(stmt) &&
        !hasDefaultModifier(stmt)
      ) {
        const name = stmt.name.text;
        exportedSymbols.add(name);
        if (/^[A-Z]/.test(name)) {
          const contract = resolveLocalBindingContract(filePath, name, name, new Set());
          if (contract) components[name] = contract;
        }
      } else if (ts.isVariableStatement(stmt) && hasExportModifier(stmt) && !hasDefaultModifier(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) {
            const name = decl.name.text;
            exportedSymbols.add(name);
            if (/^[A-Z]/.test(name)) {
              const contract = resolveLocalBindingContract(filePath, name, name, new Set());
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
