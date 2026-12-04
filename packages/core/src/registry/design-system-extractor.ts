import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {
  buildTypeParamBindings,
  CollectedProps,
  collectPropsFromDeclaration,
  collectPropsFromTypeNode,
  resolveDtsPath,
  resolveExportTarget,
  valueDeclarationNames,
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

  // Mirror TypeScript's format-specific extension substitution: `.cjs` maps only to
  // `.cts`/`.d.cts`, `.mjs` only to `.mts`/`.d.mts`, and `.js` only to `.ts`/`.tsx`/`.d.ts`.
  // A same-stem file for another module format describes a different module.
  if (/\.cjs$/.test(abs)) {
    candidates.push(abs.replace(/\.cjs$/, '.cts'), abs.replace(/\.cjs$/, '.d.cts'), abs);
  } else if (/\.mjs$/.test(abs)) {
    candidates.push(abs.replace(/\.mjs$/, '.mts'), abs.replace(/\.mjs$/, '.d.mts'), abs);
  } else if (/\.js$/.test(abs)) {
    candidates.push(
      abs.replace(/\.js$/, '.ts'),
      abs.replace(/\.js$/, '.tsx'),
      abs.replace(/\.js$/, '.d.ts'),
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

export interface FindDesignSystemEntryOptions {
  /**
   * When provided (e.g. in `--staged` mode), uses this exact manifest text instead of
   * reading `<dsDir>/package.json` from the working tree. `null` means the manifest is
   * absent from the snapshot (do not fall back to disk).
   */
  manifestContent?: string | null;
}

export interface ExtractDesignSystemOptions {
  /**
   * When provided (e.g. in `--staged` mode), maps workspace-relative POSIX paths of
   * Git-indexed `package.json` files to their staged contents so the local design-system
   * manifest is read strictly from the Git index rather than the working tree.
   */
  stagedManifests?: ReadonlyMap<string, string>;
  /**
   * Optional map of unresolved Git-indexed `package.json` errors; throws if the local
   * design-system manifest itself failed resolution.
   */
  stagedManifestErrors?: ReadonlyMap<string, string>;
}

/**
 * Resolves the design-system package's declared public entry point FIRST (package.json
 * `exports["."]` -> `types` -> `typings` -> `module` -> `main`), falling back to
 * conventional `src/index.*` / `index.*` only when the manifest does not declare an entry
 * and does not define a subpath-only `exports` map that omits `"."`.
 */
export function findDesignSystemEntryFile(
  dsDir: string,
  options: FindDesignSystemEntryOptions = {},
): string | null {
  const pkgPath = path.join(dsDir, 'package.json');
  let rawManifest: string | null = null;
  let manifestSource = pkgPath;
  if (options.manifestContent !== undefined) {
    rawManifest = options.manifestContent;
    manifestSource = `staged ${pkgPath}`;
  } else {
    let stat: fs.Stats | null = null;
    try {
      stat = fs.statSync(pkgPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw new Error(
          `Failed to read design-system manifest "${pkgPath}": ${(err as Error).message}`,
        );
      }
    }
    if (stat !== null) {
      if (!stat.isFile()) {
        throw new Error(`Invalid design-system manifest "${pkgPath}": expected a regular file.`);
      }
      rawManifest = fs.readFileSync(pkgPath, 'utf8');
    }
  }

  if (rawManifest !== null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawManifest);
    } catch (err) {
      throw new Error(
        `Failed to parse design-system manifest "${manifestSource}": ${(err as Error).message}`,
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(
        `Invalid design-system manifest "${manifestSource}": expected a JSON object.`,
      );
    }
    const pkg = parsed as {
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
        // `".": null` explicitly blocks the package root: there is no public root entry
        if (pkg.exports['.'] === null) return null;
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
  /** Named export specifiers including type-only ones: exported name -> local name or module member */
  typeExports: Map<string, NamedReexport>;
  /** `export * from` and `export type * from` specifiers */
  typeStarReexports: string[];
  /** Every local runtime value binding (functions, classes, variables, enums, namespaces, import-equals) */
  localValueNames: Set<string>;
  /** Directly exported (non-default) runtime value bindings */
  exportedValueNames: Set<string>;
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
  const typeExports = new Map<string, NamedReexport>();
  const typeStarReexports: string[] = [];
  const localValueNames = new Set<string>();
  const exportedValueNames = new Set<string>();

  for (const stmt of sourceFile.statements) {
    const valueNames = valueDeclarationNames(stmt);
    for (const n of valueNames) {
      localValueNames.add(n);
      if (hasExportModifier(stmt) && !hasDefaultModifier(stmt)) exportedValueNames.add(n);
    }

    if (ts.isExportDeclaration(stmt)) {
      const spec =
        stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
          ? stmt.moduleSpecifier.text
          : null;
      if (!stmt.exportClause && spec) {
        typeStarReexports.push(spec);
      } else if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          const importedName = el.propertyName ? el.propertyName.text : el.name.text;
          typeExports.set(el.name.text, { module: spec, importedName });
        }
      }
    }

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
    typeExports,
    typeStarReexports,
    localValueNames,
    exportedValueNames,
  };
}

function hasExportModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const mods = ts.getModifiers(node);
  return Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

/** Props type of a component expression (arrow/function, possibly wrapped in forwardRef/memo). */
function extractPropsTypeFromExpression(expr: ts.Expression): ts.TypeNode | null {
  let init: ts.Expression = expr;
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
  return null;
}

function extractPropsTypeFromComponentNode(node: ts.Node): ts.TypeNode | null {
  if (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isCallExpression(node)
  ) {
    // e.g. `export default (props: ButtonProps) => ...`
    return extractPropsTypeFromExpression(node);
  }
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
    // An explicit annotation is the public contract; never fall back to the initializer then
    if (!node.type && node.initializer) {
      return extractPropsTypeFromExpression(node.initializer);
    }
  }
  return null;
}

export function extractDesignSystemMetadata(
  workspaceRoot: string,
  dsPackage: string,
  dsRelativePath: string,
  gravityPackages: Record<string, GravityPackageMetadata>,
  options: ExtractDesignSystemOptions = {},
): DesignSystemMetadata {
  const absRoot = path.resolve(workspaceRoot);
  const localDir = path.resolve(absRoot, dsRelativePath);
  const useLocalDir = fs.existsSync(localDir);
  const dsDir = useLocalDir ? localDir : path.join(absRoot, 'node_modules', dsPackage);

  if (!fs.existsSync(dsDir)) {
    return {
      package: dsPackage,
      path: dsRelativePath,
      found: false,
      exports: [],
      components: {},
    };
  }

  let entryOptions: FindDesignSystemEntryOptions | undefined;
  if (useLocalDir && options.stagedManifests !== undefined) {
    const rawDsManifestRel = path.relative(absRoot, path.join(localDir, 'package.json'));
    const dsManifestRel =
      path.sep === '\\' ? rawDsManifestRel.replace(/\\/g, '/') : rawDsManifestRel;
    const manifestError = options.stagedManifestErrors?.get(dsManifestRel);
    if (manifestError) {
      throw new Error(`Failed to read staged design-system manifest "${dsManifestRel}": ${manifestError}`);
    }
    entryOptions = {
      manifestContent: options.stagedManifests.get(dsManifestRel) ?? null,
    };
  }

  const entryFile = findDesignSystemEntryFile(dsDir, entryOptions);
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

  type ResolvedTypeProps = { props: string[]; allowsHtmlProps: boolean; omittedHtmlProps: string[] };
  const emptyTypeProps = (): ResolvedTypeProps => ({
    props: [],
    allowsHtmlProps: false,
    omittedHtmlProps: [],
  });
  const isNonEmpty = (r: ResolvedTypeProps): boolean =>
    r.props.length > 0 || r.allowsHtmlProps || r.omittedHtmlProps.length > 0;

  /** Props of `<Component>Props` from a Gravity package's polymorphic contract metadata. */
  const resolveGravityTypeProps = (pkgName: string, importedName: string): ResolvedTypeProps => {
    const pkg = gravityPackages[pkgName];
    if (pkg) {
      const compName = importedName.replace(/Props$/, '');
      const poly = pkg.polymorphicComponents[compName];
      if (poly) {
        return {
          props: poly.declaredProps,
          allowsHtmlProps: poly.allowsHtmlProps,
          omittedHtmlProps: poly.omittedHtmlProps ?? [],
        };
      }
    }
    return emptyTypeProps();
  };

  /** Resolves `member` exported by `moduleSpecifier` as imported from `fromFile`. */
  const resolveModuleTypeMember = (
    fromFile: string,
    moduleSpecifier: string,
    member: string,
    activeStack: Set<string>,
    resolvedTypeArgs?: CollectedProps[],
  ): ResolvedTypeProps => {
    if (moduleSpecifier.startsWith('@gravity-ui/')) {
      return resolveGravityTypeProps(moduleSpecifier, member);
    }
    if (moduleSpecifier.startsWith('.')) {
      const nextFile = resolveSourceFile(path.dirname(fromFile), moduleSpecifier);
      if (nextFile) {
        return resolveTypeInModule(nextFile, member, activeStack, resolvedTypeArgs, true);
      }
    }
    return emptyTypeProps();
  };

  /**
   * Resolves a type name in `filePath`. With `viaExport`, the name is one the module exports
   * (reached across a module boundary), so renamed type exports and star re-exports are
   * followed to the declaration rather than looking only for a same-named local.
   */
  const resolveTypeInModule = (
    filePath: string,
    typeName: string,
    activeStack: Set<string>,
    resolvedTypeArgs: CollectedProps[] | undefined,
    viaExport: boolean,
  ): ResolvedTypeProps => {
    const stackKey = `${filePath}::${typeName}::${viaExport ? 'export' : 'local'}`;
    if (activeStack.has(stackKey)) return emptyTypeProps();
    const nextStack = new Set(activeStack);
    nextStack.add(stackKey);

    const mod = getMod(filePath);

    if (viaExport) {
      const exp = mod.typeExports.get(typeName);
      if (exp) {
        if (exp.module === null) {
          return resolveTypeInModule(filePath, exp.importedName, nextStack, resolvedTypeArgs, false);
        }
        return resolveModuleTypeMember(filePath, exp.module, exp.importedName, nextStack, resolvedTypeArgs);
      }
    }

    const localDecl = mod.typeDecls.get(typeName);
    if (localDecl) {
      const resolver = (nextName: string, nextArgs?: CollectedProps[], nextNs?: string) =>
        resolveImportedTypeProps(filePath, nextName, nextStack, nextArgs, nextNs);
      const baseOptions = {
        reactNamespaces: mod.reactNamespaces,
        namespaceImports: mod.namespaceImports,
      };
      // Same default-aware binding as the gravity extractor, evaluated in the declaring module
      const typeParamMap = buildTypeParamBindings(
        localDecl.typeParameters,
        resolvedTypeArgs,
        mod.typeDecls,
        resolver,
        new Set([typeName]),
        baseOptions,
      );
      const res = collectPropsFromDeclaration(localDecl, mod.typeDecls, resolver, new Set([typeName]), {
        ...baseOptions,
        typeParamMap,
      });
      return {
        props: [...res.props],
        allowsHtmlProps: res.allowsHtmlProps,
        omittedHtmlProps: [...res.omittedHtmlProps],
      };
    }

    const imp = mod.typeImports.get(typeName);
    if (imp) {
      return resolveModuleTypeMember(filePath, imp.module, imp.importedName, nextStack, resolvedTypeArgs);
    }

    if (viaExport) {
      for (const spec of mod.typeStarReexports) {
        const found = resolveModuleTypeMember(filePath, spec, typeName, nextStack, resolvedTypeArgs);
        if (isNonEmpty(found)) return found;
      }
    }
    return emptyTypeProps();
  };

  const resolveImportedTypeProps = (
    fromFile: string,
    typeName: string,
    activeStack: Set<string>,
    resolvedTypeArgs?: CollectedProps[],
    namespaceModule?: string,
  ): ResolvedTypeProps => {
    if (namespaceModule) {
      // `NS.Member`: the same package/module member lookup as a named import
      return resolveModuleTypeMember(fromFile, namespaceModule, typeName, activeStack, resolvedTypeArgs);
    }
    return resolveTypeInModule(fromFile, typeName, activeStack, resolvedTypeArgs, false);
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

    // Inherit the initializer's contract only when the alias declares no type of its own
    if (
      ts.isVariableDeclaration(localDecl) &&
      !localDecl.type &&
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

  /** Whether `name` bound in `filePath`'s own scope has a runtime value. */
  const localBindingIsValue = (filePath: string, name: string, visited: Set<string>): boolean => {
    const mod = getMod(filePath);
    if (mod.localValueNames.has(name) || mod.namespaceImports.has(name)) return true;
    const imp = mod.valueImports.get(name);
    if (imp) {
      if (!imp.module.startsWith('.')) return true;
      const nextFile = resolveSourceFile(path.dirname(filePath), imp.module);
      if (!nextFile) return true;
      return moduleExportsValue(nextFile, imp.importedName, visited);
    }
    // Local type declarations, `import type` bindings, and unknown names have no runtime value
    return false;
  };

  /** Whether `filePath` exports `name` (including `default`) as a runtime value. */
  const moduleExportsValue = (filePath: string, name: string, visited: Set<string>): boolean => {
    const key = `${filePath}::${name}`;
    if (visited.has(key)) return false;
    const next = new Set(visited);
    next.add(key);

    const mod = getMod(filePath);
    if (name === 'default') {
      if (mod.defaultExportNode) return true;
      if (mod.defaultExportIdentifier && localBindingIsValue(filePath, mod.defaultExportIdentifier, next)) {
        return true;
      }
    }

    const reexp = mod.namedReexports.get(name);
    if (reexp) {
      if (reexp.module === null) return localBindingIsValue(filePath, reexp.importedName, next);
      if (!reexp.module.startsWith('.')) return true;
      const nextFile = resolveSourceFile(path.dirname(filePath), reexp.module);
      return !nextFile || moduleExportsValue(nextFile, reexp.importedName, next);
    }

    if (mod.exportedValueNames.has(name)) return true;

    if (name !== 'default') {
      for (const starSpec of mod.starReexports) {
        if (starSpec.startsWith('.')) {
          const nextFile = resolveSourceFile(path.dirname(filePath), starSpec);
          if (nextFile && moduleExportsValue(nextFile, name, next)) return true;
        } else {
          const gravPkg = gravityPackages[starSpec];
          // An unindexed external star target cannot be verified; keep the export
          if (!gravPkg || gravPkg.exports.includes(name)) return true;
        }
      }
    }
    return false;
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

            // Skip bindings with no runtime value: local types, `import type` bindings, and
            // `export { CardProps } from './card'` where the target only exports a type
            if (!spec) {
              if (!localBindingIsValue(filePath, localOrImported, new Set())) continue;
            } else if (spec.startsWith('.')) {
              const target = resolveSourceFile(path.dirname(filePath), spec);
              if (target && !moduleExportsValue(target, localOrImported, new Set())) continue;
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
