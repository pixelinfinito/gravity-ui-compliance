import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { extractPackageCssMetadata, walkFilesSorted } from './css-extractor.js';
import { GravityPackageMetadata, PolymorphicComponentContract } from './types.js';

interface PackageJsonShape {
  name?: string;
  version?: string;
  main?: string;
  module?: string;
  types?: string;
  typings?: string;
  exports?: Record<string, unknown>;
}

const RECOGNIZED_DOM_HTML_TYPES = new Set<string>([
  'HTMLAttributes',
  'AllHTMLAttributes',
  'AnchorHTMLAttributes',
  'AreaHTMLAttributes',
  'AudioHTMLAttributes',
  'BaseHTMLAttributes',
  'BlockquoteHTMLAttributes',
  'ButtonHTMLAttributes',
  'CanvasHTMLAttributes',
  'ColHTMLAttributes',
  'ColgroupHTMLAttributes',
  'DataHTMLAttributes',
  'DelHTMLAttributes',
  'DetailsHTMLAttributes',
  'DialogHTMLAttributes',
  'EmbedHTMLAttributes',
  'FieldsetHTMLAttributes',
  'FormHTMLAttributes',
  'HtmlHTMLAttributes',
  'IframeHTMLAttributes',
  'ImgHTMLAttributes',
  'InputHTMLAttributes',
  'InsHTMLAttributes',
  'KeygenHTMLAttributes',
  'LabelHTMLAttributes',
  'LiHTMLAttributes',
  'LinkHTMLAttributes',
  'MapHTMLAttributes',
  'MediaHTMLAttributes',
  'MenuHTMLAttributes',
  'MetaHTMLAttributes',
  'MeterHTMLAttributes',
  'ObjectHTMLAttributes',
  'OlHTMLAttributes',
  'OptgroupHTMLAttributes',
  'OptionHTMLAttributes',
  'OutputHTMLAttributes',
  'ParamHTMLAttributes',
  'ProgressHTMLAttributes',
  'QuoteHTMLAttributes',
  'ScriptHTMLAttributes',
  'SelectHTMLAttributes',
  'SlotHTMLAttributes',
  'SourceHTMLAttributes',
  'StyleHTMLAttributes',
  'TableHTMLAttributes',
  'TdHTMLAttributes',
  'TextareaHTMLAttributes',
  'ThHTMLAttributes',
  'TimeHTMLAttributes',
  'TrackHTMLAttributes',
  'VideoHTMLAttributes',
  'SVGAttributes',
  'DOMAttributes',
  'AriaAttributes',
  'DetailedHTMLProps',
  'ComponentProps',
  'ComponentPropsWithRef',
  'ComponentPropsWithoutRef',
]);

export function isRecognizedDomHtmlType(
  rawName: string,
  reactNamespaces?: ReadonlySet<string>,
): boolean {
  const cleaned = rawName.trim();
  const parts = cleaned.split('.');
  const last = parts[parts.length - 1] ?? '';
  if (!RECOGNIZED_DOM_HTML_TYPES.has(last)) return false;
  if (parts.length === 1) return true;
  if (parts.length === 2) {
    const ns = parts[0]!;
    if (ns === 'React' || ns === 'JSX' || reactNamespaces?.has(ns)) return true;
  }
  return false;
}

export function resolveExportTarget(entry: unknown): { types: string | null; js: string | null } {
  if (!entry) return { types: null, js: null };
  if (typeof entry === 'string') {
    return {
      types: entry.endsWith('.d.ts') || entry.endsWith('.d.mts') || entry.endsWith('.d.cts') ? entry : null,
      js: entry.endsWith('.js') || entry.endsWith('.mjs') || entry.endsWith('.cjs') || entry.endsWith('.ts') || entry.endsWith('.tsx')
        ? entry
        : null,
    };
  }
  if (Array.isArray(entry)) {
    for (const item of entry) {
      const resolved = resolveExportTarget(item);
      if (resolved.types || resolved.js) return resolved;
    }
    return { types: null, js: null };
  }
  if (typeof entry === 'object' && entry !== null) {
    const obj = entry as Record<string, unknown>;
    let types: string | null = typeof obj.types === 'string' ? obj.types : null;
    let js: string | null = null;
    for (const condKey of ['import', 'default', 'require', 'node', 'browser']) {
      if (!(condKey in obj)) continue;
      const sub = resolveExportTarget(obj[condKey]);
      if (!types && sub.types) types = sub.types;
      if (!js && sub.js) js = sub.js;
    }
    return { types, js };
  }
  return { types: null, js: null };
}

export function resolveDtsPath(baseDir: string, candidatePath: string | null | undefined): string | null {
  if (!candidatePath) return null;
  const abs = path.resolve(baseDir, candidatePath);
  const tries: string[] = [];

  // Mirror TypeScript's format-specific extension substitution: a `.cjs`/`.mjs`/`.js`
  // specifier is described only by `.d.cts`/`.d.mts`/`.d.ts` respectively. A declaration
  // for another module format describes a different runtime entry point.
  if (/\.cjs$/.test(abs)) {
    tries.push(abs.replace(/\.cjs$/, '.d.cts'), abs);
  } else if (/\.mjs$/.test(abs)) {
    tries.push(abs.replace(/\.mjs$/, '.d.mts'), abs);
  } else if (/\.js$/.test(abs)) {
    tries.push(abs.replace(/\.js$/, '.d.ts'), abs);
  } else {
    tries.push(
      abs,
      path.join(abs, 'index.d.ts'),
      `${abs}.d.ts`,
      `${abs}.d.mts`,
      `${abs}.d.cts`,
      `${abs}.ts`,
      `${abs}.tsx`,
      path.join(abs, 'index.ts'),
      path.join(abs, 'index.tsx'),
    );
  }

  for (const t of tries) {
    if (fs.existsSync(t) && fs.statSync(t).isFile()) return t;
  }
  return null;
}

function hasExportKeyword(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  return Boolean(ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function hasDefaultKeyword(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  return Boolean(ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword));
}

/**
 * Whether a namespace declaration is instantiated, i.e. contributes a runtime value
 * (non-instantiated namespaces holding only types have no value binding).
 */
function isInstantiatedNamespace(node: ts.ModuleDeclaration): boolean {
  const body = node.body;
  if (!body) return false;
  if (ts.isModuleDeclaration(body)) return isInstantiatedNamespace(body);
  if (!ts.isModuleBlock(body)) return false;
  for (const s of body.statements) {
    if (
      ts.isVariableStatement(s) ||
      ts.isFunctionDeclaration(s) ||
      ts.isClassDeclaration(s) ||
      ts.isEnumDeclaration(s) ||
      ts.isExportAssignment(s)
    ) {
      return true;
    }
    if (ts.isModuleDeclaration(s) && isInstantiatedNamespace(s)) return true;
    if (ts.isImportEqualsDeclaration(s) && !s.isTypeOnly && hasExportKeyword(s)) return true;
  }
  return false;
}

/** Names of the runtime value bindings a top-level statement declares. */
export function valueDeclarationNames(stmt: ts.Statement): string[] {
  if (
    (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isEnumDeclaration(stmt)) &&
    stmt.name
  ) {
    return [stmt.name.text];
  }
  if (ts.isVariableStatement(stmt)) {
    return stmt.declarationList.declarations
      .filter((d) => ts.isIdentifier(d.name))
      .map((d) => (d.name as ts.Identifier).text);
  }
  if (ts.isModuleDeclaration(stmt) && ts.isIdentifier(stmt.name) && isInstantiatedNamespace(stmt)) {
    return [stmt.name.text];
  }
  if (ts.isImportEqualsDeclaration(stmt) && !stmt.isTypeOnly) {
    return [stmt.name.text];
  }
  return [];
}

function isTypedDeclarationPath(filePath: string): boolean {
  return /\.(d\.[cm]?ts|[cm]?tsx?)$/.test(filePath);
}

interface DtsBindingInfo {
  sourceFile: ts.SourceFile;
  localValueDecls: Set<string>;
  localTypeDecls: Set<string>;
  typeOnlyImports: Set<string>;
  valueOrDualImports: Map<string, { module: string; importedName: string; isNamespace?: boolean }>;
}

interface DtsExportContext {
  infoCache: Map<string, DtsBindingInfo>;
  setCache: Map<string, Set<string>>;
  activeSets: Set<string>;
  pendingCycleRoots: Set<string>;
}

function createDtsExportContext(): DtsExportContext {
  return {
    infoCache: new Map(),
    setCache: new Map(),
    activeSets: new Set(),
    pendingCycleRoots: new Set(),
  };
}

function getDtsBindingInfo(dtsFile: string, ctx: DtsExportContext): DtsBindingInfo {
  const cached = ctx.infoCache.get(dtsFile);
  if (cached) return cached;

  let content: string;
  try {
    content = fs.readFileSync(dtsFile, 'utf8');
  } catch (err) {
    throw new Error(`Failed to read declaration file "${dtsFile}": ${(err as Error).message}`);
  }
  const sourceFile = ts.createSourceFile(dtsFile, content, ts.ScriptTarget.Latest, true);

  // Pre-scan local value vs type-only declarations and imports so `export { CardProps }`
  // does not register a type-only name
  const localValueDecls = new Set<string>();
  const localTypeDecls = new Set<string>();
  const typeOnlyImports = new Set<string>();
  const valueOrDualImports: DtsBindingInfo['valueOrDualImports'] = new Map();

  for (const stmt of sourceFile.statements) {
    const valueNames = valueDeclarationNames(stmt);
    if (valueNames.length > 0) {
      for (const n of valueNames) localValueDecls.add(n);
    } else if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
      localTypeDecls.add(stmt.name.text);
    } else if (ts.isModuleDeclaration(stmt) && ts.isIdentifier(stmt.name)) {
      // Non-instantiated namespace: type-only binding
      localTypeDecls.add(stmt.name.text);
    } else if (ts.isImportEqualsDeclaration(stmt) && stmt.isTypeOnly) {
      typeOnlyImports.add(stmt.name.text);
    } else if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const mod = stmt.moduleSpecifier.text;
      const clause = stmt.importClause;
      if (!clause) continue;
      if (clause.name) {
        if (clause.isTypeOnly) {
          typeOnlyImports.add(clause.name.text);
        } else {
          valueOrDualImports.set(clause.name.text, { module: mod, importedName: 'default' });
        }
      }
      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          if (clause.isTypeOnly) {
            typeOnlyImports.add(clause.namedBindings.name.text);
          } else {
            valueOrDualImports.set(clause.namedBindings.name.text, {
              module: mod,
              importedName: '*',
              isNamespace: true,
            });
          }
        } else if (ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            const localName = el.name.text;
            const importedName = el.propertyName ? el.propertyName.text : localName;
            if (clause.isTypeOnly || el.isTypeOnly) {
              typeOnlyImports.add(localName);
            } else {
              valueOrDualImports.set(localName, { module: mod, importedName });
            }
          }
        }
      }
    }
  }

  const info: DtsBindingInfo = {
    sourceFile,
    localValueDecls,
    localTypeDecls,
    typeOnlyImports,
    valueOrDualImports,
  };
  ctx.infoCache.set(dtsFile, info);
  return info;
}

/** Whether a name bound in `dtsFile`'s own scope has a runtime value. */
function dtsLocalBindingIsValue(
  dtsFile: string,
  localName: string,
  ctx: DtsExportContext,
  stack: Set<string>,
): boolean {
  const info = getDtsBindingInfo(dtsFile, ctx);
  if (info.localValueDecls.has(localName)) return true;
  if (info.localTypeDecls.has(localName) || info.typeOnlyImports.has(localName)) return false;
  const imp = info.valueOrDualImports.get(localName);
  if (!imp) return false;
  if (imp.isNamespace || !imp.module.startsWith('.')) return true;
  const impFile = resolveDtsPath(path.dirname(dtsFile), imp.module);
  if (!impFile) return true;
  return dtsHasValueExport(impFile, imp.importedName, ctx, stack);
}

/**
 * Whether `dtsFile` exports `name` (including `default`) as a runtime value. Resolved per
 * binding with cycle detection keyed by file and name, so a module that is still being
 * traversed is never treated as exporting nothing.
 */
function dtsHasValueExport(
  dtsFile: string,
  name: string,
  ctx: DtsExportContext,
  stack: Set<string>,
): boolean {
  // An untyped runtime target cannot be verified; keep the export rather than dropping it
  if (!isTypedDeclarationPath(dtsFile)) return true;
  const key = `${dtsFile}::${name}`;
  if (stack.has(key)) return false;
  const next = new Set(stack);
  next.add(key);

  const info = getDtsBindingInfo(dtsFile, ctx);
  const dir = path.dirname(dtsFile);

  for (const stmt of info.sourceFile.statements) {
    if (ts.isExportAssignment(stmt)) {
      if (name === 'default' && !stmt.isExportEquals) {
        if (!ts.isIdentifier(stmt.expression)) return true;
        if (dtsLocalBindingIsValue(dtsFile, stmt.expression.text, ctx, next)) return true;
      }
      continue;
    }

    if (ts.isExportDeclaration(stmt)) {
      if (stmt.isTypeOnly || !stmt.exportClause || !ts.isNamedExports(stmt.exportClause)) continue;
      const spec =
        stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
          ? stmt.moduleSpecifier.text
          : null;
      for (const el of stmt.exportClause.elements) {
        if (el.isTypeOnly || el.name.text !== name) continue;
        const orig = el.propertyName ? el.propertyName.text : el.name.text;
        if (!spec) {
          if (dtsLocalBindingIsValue(dtsFile, orig, ctx, next)) return true;
        } else if (spec.startsWith('.')) {
          const target = resolveDtsPath(dir, spec);
          if (!target || dtsHasValueExport(target, orig, ctx, next)) return true;
        } else {
          return true;
        }
      }
      continue;
    }

    if (!hasExportKeyword(stmt)) continue;
    if (hasDefaultKeyword(stmt)) {
      if (
        name === 'default' &&
        (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt))
      ) {
        return true;
      }
      continue;
    }
    if (valueDeclarationNames(stmt).includes(name)) return true;
  }

  // `default` is never forwarded through `export * from`
  if (name !== 'default') {
    for (const stmt of info.sourceFile.statements) {
      if (
        ts.isExportDeclaration(stmt) &&
        !stmt.isTypeOnly &&
        !stmt.exportClause &&
        stmt.moduleSpecifier &&
        ts.isStringLiteral(stmt.moduleSpecifier) &&
        stmt.moduleSpecifier.text.startsWith('.')
      ) {
        const target = resolveDtsPath(dir, stmt.moduleSpecifier.text);
        if (target && dtsHasValueExport(target, name, ctx, next)) return true;
      }
    }
  }

  return false;
}

/**
 * Extracts top-level value/component exports from a declaration file using the TypeScript AST
 * (ignoring comments, type-only bindings, default exports, and declarations nested inside namespaces).
 */
function extractExportsFromDts(
  dtsFile: string | null,
  ctx: DtsExportContext = createDtsExportContext(),
): Set<string> {
  if (!dtsFile || !fs.existsSync(dtsFile)) {
    return new Set<string>();
  }
  const cached = ctx.setCache.get(dtsFile);
  if (cached) return cached;
  if (ctx.activeSets.has(dtsFile)) {
    // Star-export cycle: the caller higher up the stack completes this module's set itself
    ctx.pendingCycleRoots.add(dtsFile);
    return new Set<string>();
  }
  ctx.activeSets.add(dtsFile);

  const symbols = new Set<string>();
  try {
    const info = getDtsBindingInfo(dtsFile, ctx);
    const dir = path.dirname(dtsFile);

    for (const stmt of info.sourceFile.statements) {
      if (ts.isExportDeclaration(stmt)) {
        if (stmt.isTypeOnly) continue;
        const spec =
          stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
            ? stmt.moduleSpecifier.text
            : null;

        if (!stmt.exportClause) {
          // export * from './...'
          if (spec && spec.startsWith('.')) {
            const nextFile = resolveDtsPath(dir, spec);
            if (nextFile) {
              for (const s of extractExportsFromDts(nextFile, ctx)) symbols.add(s);
            }
          }
        } else if (ts.isNamespaceExport(stmt.exportClause)) {
          // export * as Widgets from './widgets'
          const nsName = stmt.exportClause.name.text;
          if (nsName && nsName !== 'default') symbols.add(nsName);
        } else if (ts.isNamedExports(stmt.exportClause)) {
          for (const el of stmt.exportClause.elements) {
            if (el.isTypeOnly) continue;
            const exportedName = el.name.text;
            const localOrOrigName = el.propertyName ? el.propertyName.text : exportedName;
            if (!exportedName || exportedName === 'default') continue;

            if (!spec) {
              // Module-less export list: verify the local binding has a runtime value
              if (dtsLocalBindingIsValue(dtsFile, localOrOrigName, ctx, new Set())) {
                symbols.add(exportedName);
              }
            } else if (spec.startsWith('.')) {
              const target = resolveDtsPath(dir, spec);
              if (!target || dtsHasValueExport(target, localOrOrigName, ctx, new Set())) {
                symbols.add(exportedName);
              }
            } else {
              symbols.add(exportedName);
            }
          }
        }
        continue;
      }

      if (!hasExportKeyword(stmt) || hasDefaultKeyword(stmt)) continue;
      for (const n of valueDeclarationNames(stmt)) symbols.add(n);
    }
  } finally {
    ctx.activeSets.delete(dtsFile);
  }

  // Only cache sets that do not depend on a module still being traversed
  if (ctx.pendingCycleRoots.size === 0) {
    ctx.setCache.set(dtsFile, symbols);
  } else if (ctx.pendingCycleRoots.has(dtsFile)) {
    ctx.pendingCycleRoots.delete(dtsFile);
    if (ctx.pendingCycleRoots.size === 0) ctx.setCache.set(dtsFile, symbols);
  }
  return symbols;
}

function getPropertyNameText(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return null;
}

export interface CollectedProps {
  props: Set<string>;
  allowsHtmlProps: boolean;
  omittedHtmlProps: Set<string>;
  /**
   * String literal keys this type denotes (e.g. `'size' | 'view'`), kept so a generic
   * argument bound to a key parameter (`Omit<P, K>`) still carries its literals.
   */
  literalKeys?: Set<string>;
}

export interface CollectPropsOptions {
  reactNamespaces?: ReadonlySet<string>;
  typeParamMap?: ReadonlyMap<string, CollectedProps>;
  namespaceImports?: ReadonlyMap<string, string>;
}

export type ImportedTypeResolver = (
  typeName: string,
  resolvedTypeArgs?: CollectedProps[],
  namespaceModule?: string,
) => {
  props: string[];
  allowsHtmlProps: boolean;
  omittedHtmlProps?: string[];
};

/** React component-type wrappers whose first type argument is the props object. */
const REACT_PROPS_WRAPPERS = new Set<string>([
  'FC',
  'FunctionComponent',
  'VFC',
  'ComponentType',
  'ExoticComponent',
  'NamedExoticComponent',
  'ForwardRefExoticComponent',
]);

/** React wrappers whose first type argument is itself a component type. */
const REACT_COMPONENT_TYPE_WRAPPERS = new Set<string>(['MemoExoticComponent', 'LazyExoticComponent']);

function mergeBranchResults(branches: CollectedProps[]): CollectedProps {
  const props = new Set<string>();
  let allowsHtmlProps = false;
  const htmlBranches: CollectedProps[] = [];

  for (const b of branches) {
    for (const p of b.props) props.add(p);
    if (b.allowsHtmlProps) {
      allowsHtmlProps = true;
      htmlBranches.push(b);
    }
  }

  // An HTML prop is omitted only if EVERY HTML-allowing branch omits it AND no branch explicitly declares it
  const omittedHtmlProps = new Set<string>();
  if (htmlBranches.length > 0) {
    const firstOmitted = htmlBranches[0]!.omittedHtmlProps;
    for (const key of firstOmitted) {
      if (props.has(key)) continue;
      if (htmlBranches.every((b) => b.omittedHtmlProps.has(key))) {
        omittedHtmlProps.add(key);
      }
    }
  }

  const literalBranches = branches.filter((b) => b.literalKeys);
  if (literalBranches.length > 0) {
    const literalKeys = new Set<string>();
    for (const b of literalBranches) for (const k of b.literalKeys!) literalKeys.add(k);
    return { props, allowsHtmlProps, omittedHtmlProps, literalKeys };
  }
  return { props, allowsHtmlProps, omittedHtmlProps };
}

/**
 * String literal keys denoted by a key-position type node, substituting generic parameters
 * through `typeParamMap` so `Omit<P, K>` sees K's bound literals rather than the syntax `K`.
 */
function extractStringLiteralUnion(
  node: ts.TypeNode,
  typeParamMap?: ReadonlyMap<string, CollectedProps>,
): Set<string> {
  const out = new Set<string>();
  if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) {
    out.add(node.literal.text);
  } else if (ts.isUnionTypeNode(node)) {
    for (const part of node.types) {
      for (const item of extractStringLiteralUnion(part, typeParamMap)) {
        out.add(item);
      }
    }
  } else if (ts.isParenthesizedTypeNode(node)) {
    return extractStringLiteralUnion(node.type, typeParamMap);
  } else if (
    ts.isTypeReferenceNode(node) &&
    ts.isIdentifier(node.typeName) &&
    !node.typeArguments &&
    typeParamMap?.has(node.typeName.text)
  ) {
    for (const k of typeParamMap.get(node.typeName.text)!.literalKeys ?? []) out.add(k);
  }
  return out;
}

function isStringLiteralKeyType(node: ts.TypeNode): boolean {
  if (ts.isLiteralTypeNode(node)) return ts.isStringLiteral(node.literal);
  if (ts.isParenthesizedTypeNode(node)) return isStringLiteralKeyType(node.type);
  if (ts.isUnionTypeNode(node)) return node.types.every(isStringLiteralKeyType);
  return false;
}

export function buildTypeParamBindings(
  typeParameters: readonly ts.TypeParameterDeclaration[] | undefined,
  resolvedTypeArgs: CollectedProps[] | undefined,
  declMap: Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>,
  resolveImportedType: ImportedTypeResolver,
  ancestors: Set<string>,
  options?: CollectPropsOptions,
): Map<string, CollectedProps> | undefined {
  if (!typeParameters || typeParameters.length === 0) return undefined;
  const map = new Map<string, CollectedProps>();
  for (let i = 0; i < typeParameters.length; i++) {
    const param = typeParameters[i]!;
    const arg = resolvedTypeArgs?.[i];
    if (arg) {
      map.set(param.name.text, arg);
    } else if (param.default) {
      map.set(
        param.name.text,
        collectPropsFromTypeNode(param.default, declMap, resolveImportedType, new Set(ancestors), {
          reactNamespaces: options?.reactNamespaces,
          namespaceImports: options?.namespaceImports,
          typeParamMap: map,
        }),
      );
    }
  }
  return map.size > 0 ? map : undefined;
}

function resolveNamedTypeReference(
  rawName: string,
  typeArguments: readonly ts.TypeNode[] | undefined,
  declMap: Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>,
  resolveImportedType: ImportedTypeResolver,
  ancestors: Set<string>,
  options?: CollectPropsOptions,
): CollectedProps {
  const trimmed = rawName.trim();
  const isQualified = trimmed.includes('.');
  const shortName = isQualified ? trimmed.split('.').pop()! : trimmed;

  if (!isQualified && options?.typeParamMap?.has(trimmed)) {
    return options.typeParamMap.get(trimmed)!;
  }

  if (
    !isQualified &&
    (shortName === 'Partial' || shortName === 'Required' || shortName === 'Readonly') &&
    typeArguments?.[0]
  ) {
    return collectPropsFromTypeNode(
      typeArguments[0],
      declMap,
      resolveImportedType,
      ancestors,
      options,
    );
  }

  if (!isQualified && shortName === 'Omit' && typeArguments?.[0] && typeArguments?.[1]) {
    const base = collectPropsFromTypeNode(
      typeArguments[0],
      declMap,
      resolveImportedType,
      ancestors,
      options,
    );
    const omitted = extractStringLiteralUnion(typeArguments[1], options?.typeParamMap);
    const props = new Set<string>();
    for (const p of base.props) {
      if (!omitted.has(p)) props.add(p);
    }
    const omittedHtmlProps = new Set<string>(base.omittedHtmlProps);
    if (base.allowsHtmlProps) {
      for (const k of omitted) omittedHtmlProps.add(k);
    }
    return {
      props,
      allowsHtmlProps: base.allowsHtmlProps,
      omittedHtmlProps,
    };
  }

  if (!isQualified && shortName === 'Pick' && typeArguments?.[0] && typeArguments?.[1]) {
    const base = collectPropsFromTypeNode(
      typeArguments[0],
      declMap,
      resolveImportedType,
      ancestors,
      options,
    );
    const picked = extractStringLiteralUnion(typeArguments[1], options?.typeParamMap);
    const props = new Set<string>();
    for (const p of picked) props.add(p);
    for (const p of base.props) {
      if (picked.has(p)) props.add(p);
    }
    return { props, allowsHtmlProps: false, omittedHtmlProps: new Set() };
  }

  const resolvedArgs = typeArguments?.map((arg) =>
    collectPropsFromTypeNode(arg, declMap, resolveImportedType, new Set(ancestors), options),
  );

  // For qualified references (e.g. `React.ButtonHTMLAttributes` or `R.ButtonHTMLAttributes`),
  // never let an unqualified local declaration shadow the namespace member.
  if (isQualified) {
    if (isRecognizedDomHtmlType(trimmed, options?.reactNamespaces)) {
      return { props: new Set(), allowsHtmlProps: true, omittedHtmlProps: new Set() };
    }
    const parts = trimmed.split('.');
    if (parts.length === 2 && options?.namespaceImports?.has(parts[0]!)) {
      const nsMod = options.namespaceImports.get(parts[0]!)!;
      const imported = resolveImportedType(parts[1]!, resolvedArgs, nsMod);
      return {
        props: new Set(imported.props),
        allowsHtmlProps: imported.allowsHtmlProps,
        omittedHtmlProps: new Set(imported.omittedHtmlProps ?? []),
      };
    }
    return { props: new Set(), allowsHtmlProps: false, omittedHtmlProps: new Set() };
  }

  // Unqualified reference: prefer locally declared type before checking DOM or imported types
  if (!ancestors.has(shortName)) {
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(shortName);

    const localDecl = declMap.get(shortName);
    if (localDecl) {
      const nextTypeParamMap = buildTypeParamBindings(
        localDecl.typeParameters,
        resolvedArgs,
        declMap,
        resolveImportedType,
        nextAncestors,
        options,
      );
      return collectPropsFromDeclaration(localDecl, declMap, resolveImportedType, nextAncestors, {
        reactNamespaces: options?.reactNamespaces,
        namespaceImports: options?.namespaceImports,
        typeParamMap: nextTypeParamMap,
      });
    }

    if (isRecognizedDomHtmlType(trimmed, options?.reactNamespaces)) {
      return { props: new Set(), allowsHtmlProps: true, omittedHtmlProps: new Set() };
    }

    const imported = resolveImportedType(shortName, resolvedArgs);
    if (
      imported.props.length > 0 ||
      imported.allowsHtmlProps ||
      (imported.omittedHtmlProps?.length ?? 0) > 0
    ) {
      return {
        props: new Set(imported.props),
        allowsHtmlProps: imported.allowsHtmlProps,
        omittedHtmlProps: new Set(imported.omittedHtmlProps ?? []),
      };
    }

    // Well-known Gravity base marker types only when directly referenced in the reachable type graph
    if (shortName === 'QAProps') {
      return { props: new Set(['qa']), allowsHtmlProps: false, omittedHtmlProps: new Set() };
    }
    if (shortName === 'DOMProps') {
      return {
        props: new Set(['className', 'style']),
        allowsHtmlProps: false,
        omittedHtmlProps: new Set(),
      };
    }
  }

  return { props: new Set(), allowsHtmlProps: false, omittedHtmlProps: new Set() };
}

export function collectPropsFromTypeNode(
  typeNode: ts.TypeNode,
  declMap: Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>,
  resolveImportedType: ImportedTypeResolver,
  ancestors = new Set<string>(),
  options?: CollectPropsOptions,
): CollectedProps {
  if (isStringLiteralKeyType(typeNode)) {
    return {
      props: new Set(),
      allowsHtmlProps: false,
      omittedHtmlProps: new Set(),
      literalKeys: extractStringLiteralUnion(typeNode),
    };
  }

  if (ts.isTypeLiteralNode(typeNode)) {
    const props = new Set<string>();
    for (const member of typeNode.members) {
      if (ts.isPropertySignature(member) || ts.isMethodSignature(member)) {
        const name = getPropertyNameText(member.name);
        if (name) props.add(name);
      }
    }
    return { props, allowsHtmlProps: false, omittedHtmlProps: new Set() };
  }

  if (ts.isIntersectionTypeNode(typeNode) || ts.isUnionTypeNode(typeNode)) {
    const branches = typeNode.types.map((part) =>
      collectPropsFromTypeNode(part, declMap, resolveImportedType, new Set(ancestors), options),
    );
    return mergeBranchResults(branches);
  }

  if (ts.isParenthesizedTypeNode(typeNode)) {
    return collectPropsFromTypeNode(typeNode.type, declMap, resolveImportedType, ancestors, options);
  }

  if (ts.isTypeReferenceNode(typeNode)) {
    return resolveNamedTypeReference(
      typeNode.typeName.getText(),
      typeNode.typeArguments,
      declMap,
      resolveImportedType,
      ancestors,
      options,
    );
  }

  return { props: new Set(), allowsHtmlProps: false, omittedHtmlProps: new Set() };
}

export function collectPropsFromDeclaration(
  decl: ts.InterfaceDeclaration | ts.TypeAliasDeclaration,
  declMap: Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>,
  resolveImportedType: ImportedTypeResolver,
  ancestors = new Set<string>(),
  options?: CollectPropsOptions,
): CollectedProps {
  if (ts.isInterfaceDeclaration(decl)) {
    const ownProps = new Set<string>();
    for (const member of decl.members) {
      if (ts.isPropertySignature(member) || ts.isMethodSignature(member)) {
        const name = getPropertyNameText(member.name);
        if (name) ownProps.add(name);
      }
    }

    const branches: CollectedProps[] = [
      { props: ownProps, allowsHtmlProps: false, omittedHtmlProps: new Set() },
    ];

    if (decl.heritageClauses) {
      for (const clause of decl.heritageClauses) {
        for (const expr of clause.types) {
          const text = expr.expression.getText();
          branches.push(
            resolveNamedTypeReference(
              text,
              expr.typeArguments,
              declMap,
              resolveImportedType,
              new Set(ancestors),
              options,
            ),
          );
        }
      }
    }

    return mergeBranchResults(branches);
  }

  return collectPropsFromTypeNode(decl.type, declMap, resolveImportedType, ancestors, options);
}

interface ParsedDtsFile {
  sourceFile: ts.SourceFile;
  declMap: Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>;
  imports: Map<string, { module: string; importedName: string }>;
  namespaceImports: Map<string, string>;
  reactNamespaces: Set<string>;
  /** Named export specifiers (including type-only): exported name -> local name or module member */
  typeExports: Map<string, { module: string | null; importedName: string }>;
  /** `export * from` / `export type * from` module specifiers */
  starExports: string[];
}

function parseTypesFromFile(filePath: string): ParsedDtsFile {
  const declMap = new Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>();
  const imports = new Map<string, { module: string; importedName: string }>();
  const namespaceImports = new Map<string, string>();
  const reactNamespaces = new Set<string>();
  const typeExports = new Map<string, { module: string | null; importedName: string }>();
  const starExports: string[] = [];
  const text = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true);

  for (const stmt of sourceFile.statements) {
    if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
      declMap.set(stmt.name.text, stmt);
    } else if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const mod = stmt.moduleSpecifier.text;
      const clause = stmt.importClause;
      if (!clause) continue;
      if (clause.name) {
        if (mod === 'react') {
          reactNamespaces.add(clause.name.text);
        }
        imports.set(clause.name.text, { module: mod, importedName: 'default' });
      }
      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          const nsName = clause.namedBindings.name.text;
          namespaceImports.set(nsName, mod);
          if (mod === 'react') {
            reactNamespaces.add(nsName);
          }
        } else if (ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            const importedName = el.propertyName ? el.propertyName.text : el.name.text;
            imports.set(el.name.text, { module: mod, importedName });
          }
        }
      }
    } else if (ts.isExportDeclaration(stmt)) {
      const spec =
        stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
          ? stmt.moduleSpecifier.text
          : null;
      if (!stmt.exportClause) {
        if (spec) starExports.push(spec);
      } else if (ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          const importedName = el.propertyName ? el.propertyName.text : el.name.text;
          typeExports.set(el.name.text, { module: spec, importedName });
        }
      }
    }
  }

  return { sourceFile, declMap, imports, namespaceImports, reactNamespaces, typeExports, starExports };
}

/**
 * Resolves a type reference spelling to the React component wrapper it denotes, using the
 * file's import bindings (so an aliased `FC as Component` is recognized and an unrelated local
 * type named `FC` is not). Returns the wrapper's React export name, or null.
 */
function resolveReactWrapperName(rawName: string, parsed: ParsedDtsFile): string | null {
  const parts = rawName.trim().split('.');
  let name: string;
  if (parts.length === 1) {
    const local = parts[0]!;
    const imp = parsed.imports.get(local);
    if (imp) {
      if (imp.module !== 'react') return null;
      name = imp.importedName;
    } else {
      // Ambient spelling with no binding in this file; a local declaration is never React's
      if (parsed.declMap.has(local)) return null;
      name = local;
    }
  } else if (parts.length === 2) {
    const ns = parts[0]!;
    const isReactNs =
      parsed.reactNamespaces.has(ns) ||
      (ns === 'React' && !parsed.namespaceImports.has(ns) && !parsed.imports.has(ns));
    if (!isReactNs) return null;
    name = parts[1]!;
  } else {
    return null;
  }
  return REACT_PROPS_WRAPPERS.has(name) || REACT_COMPONENT_TYPE_WRAPPERS.has(name) ? name : null;
}

const EMPTY_RESOLVED_TYPE = (): { props: string[]; allowsHtmlProps: boolean; omittedHtmlProps: string[] } => ({
  props: [],
  allowsHtmlProps: false,
  omittedHtmlProps: [],
});

function extractButtonContractFromDts(pkgDir: string): PolymorphicComponentContract | null {
  const candidates = [
    path.join(pkgDir, 'build', 'esm', 'components', 'Button', 'Button.d.ts'),
    path.join(pkgDir, 'build', 'cjs', 'components', 'Button', 'Button.d.ts'),
    path.join(pkgDir, 'components', 'Button', 'Button.d.ts'),
    path.join(pkgDir, 'dist', 'components', 'Button', 'Button.d.ts'),
  ];

  let buttonDts = candidates.find((c) => fs.existsSync(c)) ?? null;
  if (!buttonDts) {
    const found = walkFilesSorted(pkgDir, (_f, name) => name === 'Button.d.ts', { maxFiles: 5 });
    buttonDts = found[0] ?? null;
  }
  if (!buttonDts) {
    const rootIdx = path.join(pkgDir, 'index.d.ts');
    if (fs.existsSync(rootIdx)) {
      buttonDts = rootIdx;
    } else {
      return null;
    }
  }

  const parsedCache = new Map<string, ParsedDtsFile>();
  const getParsed = (fp: string): ParsedDtsFile => {
    let hit = parsedCache.get(fp);
    if (!hit) {
      hit = parseTypesFromFile(fp);
      parsedCache.set(fp, hit);
    }
    return hit;
  };

  const makeFileImportResolver =
    (filePath: string, activeStack: Set<string>): ImportedTypeResolver =>
    (importedName, resolvedTypeArgs, namespaceModule) => {
      const { imports } = getParsed(filePath);
      if (namespaceModule) {
        if (!namespaceModule.startsWith('.')) return EMPTY_RESOLVED_TYPE();
        const nextFile = resolveDtsPath(path.dirname(filePath), namespaceModule);
        if (!nextFile) return EMPTY_RESOLVED_TYPE();
        return resolveTypeFromFile(nextFile, importedName, activeStack, resolvedTypeArgs, true);
      }
      const imp = imports.get(importedName);
      if (!imp || !imp.module.startsWith('.')) return EMPTY_RESOLVED_TYPE();
      const nextFile = resolveDtsPath(path.dirname(filePath), imp.module);
      if (!nextFile) return EMPTY_RESOLVED_TYPE();
      return resolveTypeFromFile(nextFile, imp.importedName, activeStack, resolvedTypeArgs, true);
    };

  /**
   * Resolves a type name to its interface/alias declaration. With `viaExport`, `typeName` is a
   * name exported by `filePath` (reached across a module boundary), so named and star
   * re-exports are followed as well as local declarations and imports.
   */
  const resolveTypeDeclTarget = (
    filePath: string,
    typeName: string,
    activeStack: Set<string>,
    viaExport = false,
  ): { filePath: string; decl: ts.InterfaceDeclaration | ts.TypeAliasDeclaration } | null => {
    const trimmed = typeName.trim();
    const stackKey = `decl::${filePath}::${trimmed}::${viaExport ? 'export' : 'local'}`;
    if (activeStack.has(stackKey)) return null;
    const nextStack = new Set(activeStack);
    nextStack.add(stackKey);

    const parsed = getParsed(filePath);
    const dir = path.dirname(filePath);
    if (trimmed.includes('.')) {
      const parts = trimmed.split('.');
      if (parts.length === 2 && parsed.namespaceImports.has(parts[0]!)) {
        const mod = parsed.namespaceImports.get(parts[0]!)!;
        if (mod.startsWith('.')) {
          const nextFile = resolveDtsPath(dir, mod);
          if (nextFile) return resolveTypeDeclTarget(nextFile, parts[1]!, nextStack, true);
        }
      }
      return null;
    }

    if (viaExport) {
      const reexp = parsed.typeExports.get(trimmed);
      if (reexp) {
        if (reexp.module === null) {
          return resolveTypeDeclTarget(filePath, reexp.importedName, nextStack, false);
        }
        if (reexp.module.startsWith('.')) {
          const nextFile = resolveDtsPath(dir, reexp.module);
          if (nextFile) return resolveTypeDeclTarget(nextFile, reexp.importedName, nextStack, true);
        }
        return null;
      }
    }

    const local = parsed.declMap.get(trimmed);
    if (local) return { filePath, decl: local };

    const imp = parsed.imports.get(trimmed);
    if (imp && imp.module.startsWith('.')) {
      const nextFile = resolveDtsPath(dir, imp.module);
      if (nextFile) {
        return resolveTypeDeclTarget(nextFile, imp.importedName, nextStack, true);
      }
    }

    if (viaExport) {
      for (const spec of parsed.starExports) {
        if (!spec.startsWith('.')) continue;
        const nextFile = resolveDtsPath(dir, spec);
        if (!nextFile) continue;
        const found = resolveTypeDeclTarget(nextFile, trimmed, nextStack, true);
        if (found) return found;
      }
    }
    return null;
  };

  const resolveTypeFromFile = (
    filePath: string,
    typeName: string,
    activeStack: Set<string>,
    resolvedTypeArgs?: CollectedProps[],
    viaExport = false,
  ): { props: string[]; allowsHtmlProps: boolean; omittedHtmlProps: string[] } => {
    const stackKey = `${filePath}::${typeName}`;
    if (activeStack.has(stackKey)) return EMPTY_RESOLVED_TYPE();
    const nextStack = new Set(activeStack);
    nextStack.add(stackKey);

    const target = resolveTypeDeclTarget(filePath, typeName, nextStack, viaExport);
    if (!target) return EMPTY_RESOLVED_TYPE();

    const { declMap, namespaceImports, reactNamespaces } = getParsed(target.filePath);
    const declName = target.decl.name.text;
    const resolver = makeFileImportResolver(target.filePath, nextStack);
    const baseOptions: CollectPropsOptions = { reactNamespaces, namespaceImports };
    const typeParamMap = buildTypeParamBindings(
      target.decl.typeParameters,
      resolvedTypeArgs,
      declMap,
      resolver,
      new Set([declName]),
      baseOptions,
    );
    const res = collectPropsFromDeclaration(target.decl, declMap, resolver, new Set([declName]), {
      ...baseOptions,
      typeParamMap,
    });
    return {
      props: [...res.props],
      allowsHtmlProps: res.allowsHtmlProps,
      omittedHtmlProps: [...res.omittedHtmlProps],
    };
  };

  /** Props branch for a call signature's parameter list; null when its props are unknown. */
  const branchFromParameters = (
    filePath: string,
    params: ts.NodeArray<ts.ParameterDeclaration>,
    activeStack: Set<string>,
    typeParamMap?: ReadonlyMap<string, CollectedProps>,
  ): CollectedProps | null => {
    // A parameterless component accepts no props at all
    if (params.length === 0) {
      return { props: new Set(), allowsHtmlProps: false, omittedHtmlProps: new Set() };
    }
    const firstType = params[0]!.type;
    if (!firstType) return null;
    const { declMap, namespaceImports, reactNamespaces } = getParsed(filePath);
    return collectPropsFromTypeNode(
      firstType,
      declMap,
      makeFileImportResolver(filePath, activeStack),
      new Set(),
      { reactNamespaces, namespaceImports, typeParamMap },
    );
  };

  const collectCallableBranchesFromTypeNode = (
    filePath: string,
    typeNode: ts.TypeNode,
    activeStack: Set<string>,
    typeParamMap?: ReadonlyMap<string, CollectedProps>,
  ): CollectedProps[] => {
    if (ts.isParenthesizedTypeNode(typeNode)) {
      return collectCallableBranchesFromTypeNode(filePath, typeNode.type, activeStack, typeParamMap);
    }
    if (ts.isFunctionTypeNode(typeNode)) {
      const branch = branchFromParameters(filePath, typeNode.parameters, activeStack, typeParamMap);
      return branch ? [branch] : [];
    }
    if (ts.isTypeLiteralNode(typeNode)) {
      const out: CollectedProps[] = [];
      for (const member of typeNode.members) {
        if (ts.isCallSignatureDeclaration(member)) {
          const branch = branchFromParameters(filePath, member.parameters, activeStack, typeParamMap);
          if (branch) out.push(branch);
        }
      }
      return out;
    }
    if (ts.isIntersectionTypeNode(typeNode)) {
      const out: CollectedProps[] = [];
      for (const part of typeNode.types) {
        out.push(...collectCallableBranchesFromTypeNode(filePath, part, activeStack, typeParamMap));
      }
      return out;
    }
    if (ts.isTypeReferenceNode(typeNode)) {
      return collectCallableBranchesFromReference(
        filePath,
        typeNode.typeName.getText(),
        typeNode.typeArguments,
        activeStack,
        typeParamMap,
      );
    }
    return [];
  };

  const collectCallableBranchesFromReference = (
    filePath: string,
    rawName: string,
    typeArguments: readonly ts.TypeNode[] | undefined,
    activeStack: Set<string>,
    typeParamMap?: ReadonlyMap<string, CollectedProps>,
  ): CollectedProps[] => {
    const parsed = getParsed(filePath);
    const resolver = makeFileImportResolver(filePath, activeStack);
    const opts: CollectPropsOptions = {
      reactNamespaces: parsed.reactNamespaces,
      namespaceImports: parsed.namespaceImports,
      typeParamMap,
    };

    const wrapper = resolveReactWrapperName(rawName, parsed);
    if (wrapper) {
      const arg0 = typeArguments?.[0];
      if (!arg0) return [];
      // `MemoExoticComponent<T>` / `LazyExoticComponent<T>` wrap a component type, not props
      if (REACT_COMPONENT_TYPE_WRAPPERS.has(wrapper)) {
        return collectCallableBranchesFromTypeNode(filePath, arg0, activeStack, typeParamMap);
      }
      return [collectPropsFromTypeNode(arg0, parsed.declMap, resolver, new Set(), opts)];
    }

    // Otherwise resolve the callable type declaration and substitute its type parameters
    const target = resolveTypeDeclTarget(filePath, rawName, activeStack);
    if (!target) return [];

    const callKey = `call::${target.filePath}::${target.decl.name.text}`;
    if (activeStack.has(callKey)) return [];
    const nextStack = new Set(activeStack);
    nextStack.add(callKey);

    const resolvedArgs = typeArguments?.map((arg) =>
      collectPropsFromTypeNode(arg, parsed.declMap, resolver, new Set(), opts),
    );
    const targetParsed = getParsed(target.filePath);
    const targetResolver = makeFileImportResolver(target.filePath, nextStack);
    const nextTypeParamMap = buildTypeParamBindings(
      target.decl.typeParameters,
      resolvedArgs,
      targetParsed.declMap,
      targetResolver,
      new Set([target.decl.name.text]),
      {
        reactNamespaces: targetParsed.reactNamespaces,
        namespaceImports: targetParsed.namespaceImports,
      },
    );

    if (ts.isTypeAliasDeclaration(target.decl)) {
      return collectCallableBranchesFromTypeNode(
        target.filePath,
        target.decl.type,
        nextStack,
        nextTypeParamMap,
      );
    }

    const out: CollectedProps[] = [];
    for (const member of target.decl.members) {
      if (ts.isCallSignatureDeclaration(member)) {
        const branch = branchFromParameters(
          target.filePath,
          member.parameters,
          nextStack,
          nextTypeParamMap,
        );
        if (branch) out.push(branch);
      }
    }
    // Call signatures inherited through `extends`, instantiated with this interface's arguments
    for (const clause of target.decl.heritageClauses ?? []) {
      if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
      for (const expr of clause.types) {
        out.push(
          ...collectCallableBranchesFromReference(
            target.filePath,
            expr.expression.getText(),
            expr.typeArguments,
            nextStack,
            nextTypeParamMap,
          ),
        );
      }
    }
    return out;
  };

  /**
   * Branches for a binding in `filePath`'s own scope. Returns null when no such binding exists,
   * and an array (possibly empty when its props cannot be determined) when it does.
   */
  const collectLocalValueBindingBranches = (
    filePath: string,
    localName: string,
    activeStack: Set<string>,
  ): CollectedProps[] | null => {
    const key = `localval::${filePath}::${localName}`;
    if (activeStack.has(key)) return null;
    const nextStack = new Set(activeStack);
    nextStack.add(key);

    const parsed = getParsed(filePath);
    const out: CollectedProps[] = [];
    let matched = false;

    for (const stmt of parsed.sourceFile.statements) {
      if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === localName) {
        matched = true;
        const branch = branchFromParameters(filePath, stmt.parameters, nextStack);
        if (branch) out.push(branch);
      } else if (ts.isClassDeclaration(stmt) && stmt.name?.text === localName) {
        matched = true;
      } else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && decl.name.text === localName) {
            matched = true;
            if (decl.type) {
              out.push(...collectCallableBranchesFromTypeNode(filePath, decl.type, nextStack));
            }
          }
        }
      }
    }

    if (matched) return out;

    const imp = parsed.imports.get(localName);
    if (imp && imp.module.startsWith('.')) {
      const nextFile = resolveDtsPath(path.dirname(filePath), imp.module);
      if (nextFile) {
        return collectExportedValueBindingBranches(nextFile, imp.importedName, nextStack);
      }
    }
    return null;
  };

  /**
   * Branches for the value exported from `filePath` as `exportedName` (including `default`).
   * Returns null when the module has no such export; a direct export, even one whose props
   * cannot be determined, stops the search before `export *` targets are consulted.
   */
  const collectExportedValueBindingBranches = (
    filePath: string,
    exportedName: string,
    activeStack: Set<string>,
  ): CollectedProps[] | null => {
    const key = `exportval::${filePath}::${exportedName}`;
    if (activeStack.has(key)) return null;
    const nextStack = new Set(activeStack);
    nextStack.add(key);

    const parsed = getParsed(filePath);
    const out: CollectedProps[] = [];
    let matched = false;

    for (const stmt of parsed.sourceFile.statements) {
      if (exportedName === 'default') {
        if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
          matched = true;
          if (ts.isIdentifier(stmt.expression)) {
            const local = collectLocalValueBindingBranches(filePath, stmt.expression.text, nextStack);
            if (local) out.push(...local);
          }
          continue;
        }
        if (
          (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) &&
          hasExportKeyword(stmt) &&
          hasDefaultKeyword(stmt)
        ) {
          matched = true;
          if (ts.isFunctionDeclaration(stmt)) {
            const branch = branchFromParameters(filePath, stmt.parameters, nextStack);
            if (branch) out.push(branch);
          }
          continue;
        }
      }

      // Named export specifiers, including `export { Impl as default }`
      if (ts.isExportDeclaration(stmt)) {
        if (stmt.isTypeOnly) continue;
        const spec =
          stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
            ? stmt.moduleSpecifier.text
            : null;
        if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
          for (const el of stmt.exportClause.elements) {
            if (el.isTypeOnly) continue;
            if (el.name.text !== exportedName) continue;
            matched = true;
            const localOrOrig = el.propertyName ? el.propertyName.text : el.name.text;
            let found: CollectedProps[] | null = null;
            if (!spec) {
              found = collectLocalValueBindingBranches(filePath, localOrOrig, nextStack);
            } else if (spec.startsWith('.')) {
              const nextFile = resolveDtsPath(path.dirname(filePath), spec);
              if (nextFile) {
                found = collectExportedValueBindingBranches(nextFile, localOrOrig, nextStack);
              }
            }
            if (found) out.push(...found);
          }
        }
        continue;
      }

      if (!hasExportKeyword(stmt) || hasDefaultKeyword(stmt)) continue;

      if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === exportedName) {
        matched = true;
        const branch = branchFromParameters(filePath, stmt.parameters, nextStack);
        if (branch) out.push(branch);
      } else if (ts.isClassDeclaration(stmt) && stmt.name?.text === exportedName) {
        matched = true;
      } else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && decl.name.text === exportedName) {
            matched = true;
            if (decl.type) {
              out.push(...collectCallableBranchesFromTypeNode(filePath, decl.type, nextStack));
            }
          }
        }
      }
    }

    if (matched) return out;

    // Follow star re-exports only if no direct export exists (`default` is never star-forwarded)
    if (exportedName !== 'default') {
      for (const stmt of parsed.sourceFile.statements) {
        if (
          ts.isExportDeclaration(stmt) &&
          !stmt.isTypeOnly &&
          !stmt.exportClause &&
          stmt.moduleSpecifier &&
          ts.isStringLiteral(stmt.moduleSpecifier) &&
          stmt.moduleSpecifier.text.startsWith('.')
        ) {
          const nextFile = resolveDtsPath(path.dirname(filePath), stmt.moduleSpecifier.text);
          if (nextFile) {
            const starFound = collectExportedValueBindingBranches(nextFile, exportedName, nextStack);
            if (starFound) return starFound;
          }
        }
      }
    }

    return null;
  };

  // Start strictly from the publicly exported `Button` binding's own signature(s),
  // falling back ONLY to `ButtonProps` (never private local helpers or unrelated file text).
  const branches = collectExportedValueBindingBranches(buttonDts, 'Button', new Set()) ?? [];

  if (branches.length === 0) {
    const { declMap } = getParsed(buttonDts);
    if (declMap.has('ButtonProps')) {
      const res = resolveTypeFromFile(buttonDts, 'ButtonProps', new Set());
      branches.push({
        props: new Set(res.props),
        allowsHtmlProps: res.allowsHtmlProps,
        omittedHtmlProps: new Set(res.omittedHtmlProps),
      });
    } else {
      return null;
    }
  }

  const merged = mergeBranchResults(branches);

  return {
    componentName: 'Button',
    declaredProps: [...merged.props].sort(),
    allowsHtmlProps: merged.allowsHtmlProps,
    ...(merged.omittedHtmlProps.size > 0
      ? { omittedHtmlProps: [...merged.omittedHtmlProps].sort() }
      : {}),
    sourceFile: path.relative(pkgDir, buttonDts).replace(/\\/g, '/'),
  };
}

export function resolvePackageDir(
  workspaceRoot: string,
  designSystemPath: string,
  pkgName: string,
): string | null {
  const candidates: string[] = [
    path.join(workspaceRoot, 'node_modules', pkgName),
    path.resolve(workspaceRoot, designSystemPath, 'node_modules', pkgName),
  ];

  let cur = path.resolve(workspaceRoot);
  for (let i = 0; i < 6; i++) {
    candidates.push(path.join(cur, 'node_modules', pkgName));
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'package.json'))) {
      return dir;
    }
  }
  return null;
}

export function extractGravityPackage(
  workspaceRoot: string,
  designSystemPath: string,
  pkgName: string,
  expectedVersion: string,
): GravityPackageMetadata {
  const pkgDir = resolvePackageDir(workspaceRoot, designSystemPath, pkgName);
  if (!pkgDir) {
    return {
      name: pkgName,
      expectedVersion,
      installed: false,
      installedVersion: null,
      extractionStrategy: 'missing',
      exports: [],
      components: [],
      polymorphicComponents: {},
      css: {
        styleSource: 'none',
        cssFileCount: 0,
        declaredCssVariables: [],
        variablePrefixes: [],
        internalClassPrefixes: [],
        classification: {
          publicSemanticTokens: [],
          componentVars: [],
          privatePaletteTokens: [],
          internalCalcVars: [],
        },
      },
    };
  }

  const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')) as PackageJsonShape;
  const allExports = new Set<string>();
  let strategy: GravityPackageMetadata['extractionStrategy'] = pkgJson.exports
    ? 'exports-map'
    : 'main-types-fallback';

  if (pkgName === '@gravity-ui/icons') {
    const metaPath = path.join(pkgDir, 'metadata.json');
    if (fs.existsSync(metaPath)) {
      strategy = 'icons-metadata';
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
        icons?: Array<{ componentName?: string }>;
      };
      for (const ic of meta.icons ?? []) {
        if (ic.componentName) allExports.add(ic.componentName);
      }
    }
  }

  if (allExports.size === 0) {
    const exportCtx = createDtsExportContext();
    if (pkgJson.exports && typeof pkgJson.exports === 'object') {
      for (const key of Object.keys(pkgJson.exports).sort()) {
        if (
          key === './package.json' ||
          key.endsWith('.json') ||
          key.endsWith('.css') ||
          key.endsWith('.scss') ||
          key.startsWith('./styles') ||
          key.includes('/_/') ||
          key === './_' ||
          key.includes('*')
        ) {
          continue;
        }
        const target = resolveExportTarget(pkgJson.exports[key]);
        const dts =
          resolveDtsPath(pkgDir, target.types) ??
          resolveDtsPath(pkgDir, target.js) ??
          (key === '.' ? resolveDtsPath(pkgDir, pkgJson.types ?? pkgJson.typings ?? pkgJson.main) : null);
        for (const sym of extractExportsFromDts(dts, exportCtx)) {
          allExports.add(sym);
        }
      }
    } else {
      const dts =
        resolveDtsPath(pkgDir, pkgJson.types ?? pkgJson.typings) ??
        resolveDtsPath(pkgDir, pkgJson.module) ??
        resolveDtsPath(pkgDir, pkgJson.main) ??
        resolveDtsPath(pkgDir, 'index.d.ts');
      for (const sym of extractExportsFromDts(dts, exportCtx)) {
        allExports.add(sym);
      }
    }
  }

  const polymorphicComponents: Record<string, PolymorphicComponentContract> = {};
  if (pkgName === '@gravity-ui/uikit') {
    const buttonContract = extractButtonContractFromDts(pkgDir);
    if (buttonContract) {
      polymorphicComponents.Button = buttonContract;
    }
  }

  const sortedExports = [...allExports].sort();
  const components = sortedExports.filter((s) => /^[A-Z][A-Za-z0-9]*$/.test(s));
  const css = extractPackageCssMetadata(pkgDir);

  return {
    name: pkgName,
    expectedVersion,
    installed: true,
    installedVersion: pkgJson.version ?? null,
    extractionStrategy: strategy,
    exports: sortedExports,
    components,
    polymorphicComponents,
    css,
  };
}
