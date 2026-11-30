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

  if (/\.cjs$/.test(abs)) {
    // Prefer sibling declaration files before emitted CommonJS runtime code
    tries.push(abs.replace(/\.cjs$/, '.d.cts'), abs.replace(/\.cjs$/, '.d.ts'), abs);
  } else if (/\.mjs$/.test(abs)) {
    // Prefer sibling declaration files before emitted ESM runtime code
    tries.push(abs.replace(/\.mjs$/, '.d.mts'), abs.replace(/\.mjs$/, '.d.ts'), abs);
  } else if (/\.js$/.test(abs)) {
    // Prefer sibling declaration files before emitted JS runtime code
    tries.push(
      abs.replace(/\.js$/, '.d.ts'),
      abs.replace(/\.js$/, '.d.mts'),
      abs.replace(/\.js$/, '.d.cts'),
      abs,
    );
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
 * Extracts top-level value/component exports from a declaration file using the TypeScript AST
 * (ignoring comments, type-only bindings, default exports, and declarations nested inside namespaces).
 */
function extractExportsFromDts(
  dtsFile: string | null,
  cache = new Map<string, Set<string>>(),
  active = new Set<string>(),
): Set<string> {
  if (!dtsFile || !fs.existsSync(dtsFile)) {
    return new Set<string>();
  }
  const cached = cache.get(dtsFile);
  if (cached) return cached;
  if (active.has(dtsFile)) return new Set<string>();
  active.add(dtsFile);

  const symbols = new Set<string>();

  let content: string;
  try {
    content = fs.readFileSync(dtsFile, 'utf8');
  } catch (err) {
    active.delete(dtsFile);
    throw new Error(`Failed to read declaration file "${dtsFile}": ${(err as Error).message}`);
  }

  const sf = ts.createSourceFile(dtsFile, content, ts.ScriptTarget.Latest, true);

  // Pre-scan local value vs type-only declarations and imports so `export { CardProps }` does not register a type-only name
  const localValueDecls = new Set<string>();
  const localTypeDecls = new Set<string>();
  const typeOnlyImports = new Set<string>();
  const valueOrDualImports = new Map<string, { module: string; importedName: string; isNamespace?: boolean }>();

  for (const stmt of sf.statements) {
    if (
      (ts.isFunctionDeclaration(stmt) ||
        ts.isClassDeclaration(stmt) ||
        ts.isEnumDeclaration(stmt)) &&
      stmt.name
    ) {
      localValueDecls.add(stmt.name.text);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          localValueDecls.add(decl.name.text);
        }
      }
    } else if (ts.isModuleDeclaration(stmt) && ts.isIdentifier(stmt.name)) {
      localValueDecls.add(stmt.name.text);
    } else if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
      localTypeDecls.add(stmt.name.text);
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

  for (const stmt of sf.statements) {
    if (ts.isExportDeclaration(stmt)) {
      if (stmt.isTypeOnly) continue;
      const spec =
        stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
          ? stmt.moduleSpecifier.text
          : null;

      if (!stmt.exportClause) {
        // export * from './...'
        if (spec && spec.startsWith('.')) {
          const nextFile = resolveDtsPath(path.dirname(dtsFile), spec);
          if (nextFile) {
            for (const s of extractExportsFromDts(nextFile, cache, active)) {
              symbols.add(s);
            }
          }
        }
      } else if (ts.isNamespaceExport(stmt.exportClause)) {
        // export * as Widgets from './widgets'
        const nsName = stmt.exportClause.name.text;
        if (nsName && nsName !== 'default') {
          symbols.add(nsName);
        }
      } else if (ts.isNamedExports(stmt.exportClause)) {
        const targetFile =
          spec && spec.startsWith('.') ? resolveDtsPath(path.dirname(dtsFile), spec) : null;
        const targetTypedExports =
          targetFile && /\.(d\.[cm]?ts|[cm]?tsx?)$/.test(targetFile)
            ? extractExportsFromDts(targetFile, cache, active)
            : null;

        for (const el of stmt.exportClause.elements) {
          if (el.isTypeOnly) continue;
          const exportedName = el.name.text;
          const localOrOrigName = el.propertyName ? el.propertyName.text : exportedName;
          if (!exportedName || exportedName === 'default') continue;

          if (!spec) {
            // Module-less export list: verify target has a value binding rather than being type-only
            if (localValueDecls.has(localOrOrigName)) {
              symbols.add(exportedName);
            } else if (localTypeDecls.has(localOrOrigName) || typeOnlyImports.has(localOrOrigName)) {
              continue;
            } else if (valueOrDualImports.has(localOrOrigName)) {
              const imp = valueOrDualImports.get(localOrOrigName)!;
              if (imp.isNamespace || !imp.module.startsWith('.') || imp.importedName === 'default') {
                symbols.add(exportedName);
              } else {
                const impFile = resolveDtsPath(path.dirname(dtsFile), imp.module);
                if (impFile && /\.(d\.[cm]?ts|[cm]?tsx?)$/.test(impFile)) {
                  if (extractExportsFromDts(impFile, cache, active).has(imp.importedName)) {
                    symbols.add(exportedName);
                  }
                } else {
                  symbols.add(exportedName);
                }
              }
            }
          } else if (targetTypedExports && localOrOrigName !== 'default') {
            if (targetTypedExports.has(localOrOrigName)) {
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

    if (
      (ts.isFunctionDeclaration(stmt) ||
        ts.isClassDeclaration(stmt) ||
        ts.isEnumDeclaration(stmt)) &&
      stmt.name
    ) {
      symbols.add(stmt.name.text);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          symbols.add(decl.name.text);
        }
      }
    }
  }

  active.delete(dtsFile);
  cache.set(dtsFile, symbols);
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

const KNOWN_REACT_COMPONENT_WRAPPERS = new Set<string>([
  'FC',
  'FunctionComponent',
  'VFC',
  'ComponentType',
  'ExoticComponent',
  'NamedExoticComponent',
  'ForwardRefExoticComponent',
  'MemoExoticComponent',
]);

function isKnownReactComponentWrapper(
  rawName: string,
  reactNamespaces?: ReadonlySet<string>,
): boolean {
  const cleaned = rawName.trim();
  const parts = cleaned.split('.');
  const last = parts[parts.length - 1] ?? '';
  if (!KNOWN_REACT_COMPONENT_WRAPPERS.has(last)) return false;
  if (parts.length === 1) return true;
  if (parts.length === 2) {
    const ns = parts[0]!;
    if (ns === 'React' || reactNamespaces?.has(ns)) return true;
  }
  return false;
}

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

  return { props, allowsHtmlProps, omittedHtmlProps };
}

function extractStringLiteralUnion(node: ts.TypeNode): Set<string> {
  const out = new Set<string>();
  if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) {
    out.add(node.literal.text);
  } else if (ts.isUnionTypeNode(node)) {
    for (const part of node.types) {
      for (const item of extractStringLiteralUnion(part)) {
        out.add(item);
      }
    }
  } else if (ts.isParenthesizedTypeNode(node)) {
    return extractStringLiteralUnion(node.type);
  }
  return out;
}

function buildTypeParamBindings(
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
    const omitted = extractStringLiteralUnion(typeArguments[1]);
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
    const picked = extractStringLiteralUnion(typeArguments[1]);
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
}

function parseTypesFromFile(filePath: string): ParsedDtsFile {
  const declMap = new Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>();
  const imports = new Map<string, { module: string; importedName: string }>();
  const namespaceImports = new Map<string, string>();
  const reactNamespaces = new Set<string>();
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
    }
  }

  return { sourceFile, declMap, imports, namespaceImports, reactNamespaces };
}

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
        if (!namespaceModule.startsWith('.')) {
          return { props: [], allowsHtmlProps: false, omittedHtmlProps: [] };
        }
        const nextFile = resolveDtsPath(path.dirname(filePath), namespaceModule);
        if (!nextFile) return { props: [], allowsHtmlProps: false, omittedHtmlProps: [] };
        return resolveTypeFromFile(nextFile, importedName, activeStack, resolvedTypeArgs);
      }
      const imp = imports.get(importedName);
      if (!imp || !imp.module.startsWith('.')) {
        return { props: [], allowsHtmlProps: false, omittedHtmlProps: [] };
      }
      const nextFile = resolveDtsPath(path.dirname(filePath), imp.module);
      if (!nextFile) return { props: [], allowsHtmlProps: false, omittedHtmlProps: [] };
      return resolveTypeFromFile(nextFile, imp.importedName, activeStack, resolvedTypeArgs);
    };

  const resolveTypeDeclTarget = (
    filePath: string,
    typeName: string,
    activeStack: Set<string>,
  ): { filePath: string; decl: ts.InterfaceDeclaration | ts.TypeAliasDeclaration } | null => {
    const stackKey = `decl::${filePath}::${typeName}`;
    if (activeStack.has(stackKey)) return null;
    const nextStack = new Set(activeStack);
    nextStack.add(stackKey);

    const parsed = getParsed(filePath);
    const trimmed = typeName.trim();
    if (trimmed.includes('.')) {
      const parts = trimmed.split('.');
      if (parts.length === 2 && parsed.namespaceImports.has(parts[0]!)) {
        const mod = parsed.namespaceImports.get(parts[0]!)!;
        if (mod.startsWith('.')) {
          const nextFile = resolveDtsPath(path.dirname(filePath), mod);
          if (nextFile) return resolveTypeDeclTarget(nextFile, parts[1]!, nextStack);
        }
      }
      return null;
    }

    const local = parsed.declMap.get(trimmed);
    if (local) return { filePath, decl: local };

    const imp = parsed.imports.get(trimmed);
    if (imp && imp.module.startsWith('.')) {
      const nextFile = resolveDtsPath(path.dirname(filePath), imp.module);
      if (nextFile) {
        return resolveTypeDeclTarget(nextFile, imp.importedName, nextStack);
      }
    }
    return null;
  };

  const resolveTypeFromFile = (
    filePath: string,
    typeName: string,
    activeStack: Set<string>,
    resolvedTypeArgs?: CollectedProps[],
  ): { props: string[]; allowsHtmlProps: boolean; omittedHtmlProps: string[] } => {
    const stackKey = `${filePath}::${typeName}`;
    if (activeStack.has(stackKey)) {
      return { props: [], allowsHtmlProps: false, omittedHtmlProps: [] };
    }
    const nextStack = new Set(activeStack);
    nextStack.add(stackKey);

    const { declMap, imports, namespaceImports, reactNamespaces } = getParsed(filePath);
    const local = declMap.get(typeName);
    if (local) {
      const resolver = makeFileImportResolver(filePath, nextStack);
      const baseOptions: CollectPropsOptions = { reactNamespaces, namespaceImports };
      const typeParamMap = buildTypeParamBindings(
        local.typeParameters,
        resolvedTypeArgs,
        declMap,
        resolver,
        new Set([typeName]),
        baseOptions,
      );
      const res = collectPropsFromDeclaration(local, declMap, resolver, new Set([typeName]), {
        ...baseOptions,
        typeParamMap,
      });
      return {
        props: [...res.props],
        allowsHtmlProps: res.allowsHtmlProps,
        omittedHtmlProps: [...res.omittedHtmlProps],
      };
    }

    const imp = imports.get(typeName);
    if (imp && imp.module.startsWith('.')) {
      const nextFile = resolveDtsPath(path.dirname(filePath), imp.module);
      if (nextFile) {
        return resolveTypeFromFile(nextFile, imp.importedName, nextStack, resolvedTypeArgs);
      }
    }
    return { props: [], allowsHtmlProps: false, omittedHtmlProps: [] };
  };

  const collectCallableBranchesFromTypeNode = (
    filePath: string,
    typeNode: ts.TypeNode,
    activeStack: Set<string>,
    typeParamMap?: ReadonlyMap<string, CollectedProps>,
  ): CollectedProps[] => {
    const { declMap, namespaceImports, reactNamespaces } = getParsed(filePath);
    const resolver = makeFileImportResolver(filePath, activeStack);
    const opts: CollectPropsOptions = { reactNamespaces, namespaceImports, typeParamMap };

    if (ts.isParenthesizedTypeNode(typeNode)) {
      return collectCallableBranchesFromTypeNode(filePath, typeNode.type, activeStack, typeParamMap);
    }
    if (ts.isFunctionTypeNode(typeNode)) {
      const firstParam = typeNode.parameters[0];
      return firstParam?.type
        ? [collectPropsFromTypeNode(firstParam.type, declMap, resolver, new Set(), opts)]
        : [];
    }
    if (ts.isTypeLiteralNode(typeNode)) {
      const out: CollectedProps[] = [];
      for (const member of typeNode.members) {
        if (ts.isCallSignatureDeclaration(member) && member.parameters[0]?.type) {
          out.push(
            collectPropsFromTypeNode(member.parameters[0].type, declMap, resolver, new Set(), opts),
          );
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
      const rawName = typeNode.typeName.getText();
      // Only extract typeArguments[0] directly for known React component wrapper types
      if (isKnownReactComponentWrapper(rawName, reactNamespaces)) {
        const arg0 = typeNode.typeArguments?.[0];
        return arg0 ? [collectPropsFromTypeNode(arg0, declMap, resolver, new Set(), opts)] : [];
      }

      // Otherwise resolve the callable type declaration and substitute its type parameters
      const target = resolveTypeDeclTarget(filePath, rawName, activeStack);
      if (!target) return [];

      const callKey = `call::${target.filePath}::${target.decl.name.text}`;
      if (activeStack.has(callKey)) return [];
      const nextStack = new Set(activeStack);
      nextStack.add(callKey);

      const resolvedArgs = typeNode.typeArguments?.map((arg) =>
        collectPropsFromTypeNode(arg, declMap, resolver, new Set(), opts),
      );
      const targetParsed = getParsed(target.filePath);
      const targetResolver = makeFileImportResolver(target.filePath, nextStack);
      const targetBaseOpts: CollectPropsOptions = {
        reactNamespaces: targetParsed.reactNamespaces,
        namespaceImports: targetParsed.namespaceImports,
      };
      const nextTypeParamMap = buildTypeParamBindings(
        target.decl.typeParameters,
        resolvedArgs,
        targetParsed.declMap,
        targetResolver,
        new Set([target.decl.name.text]),
        targetBaseOpts,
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
      const targetOpts: CollectPropsOptions = {
        ...targetBaseOpts,
        typeParamMap: nextTypeParamMap,
      };
      for (const member of target.decl.members) {
        if (ts.isCallSignatureDeclaration(member) && member.parameters[0]?.type) {
          out.push(
            collectPropsFromTypeNode(
              member.parameters[0].type,
              targetParsed.declMap,
              targetResolver,
              new Set(),
              targetOpts,
            ),
          );
        }
      }
      return out;
    }
    return [];
  };

  const collectLocalValueBindingBranches = (
    filePath: string,
    localName: string,
    activeStack: Set<string>,
  ): CollectedProps[] => {
    const key = `localval::${filePath}::${localName}`;
    if (activeStack.has(key)) return [];
    const nextStack = new Set(activeStack);
    nextStack.add(key);

    const parsed = getParsed(filePath);
    const resolver = makeFileImportResolver(filePath, nextStack);
    const opts: CollectPropsOptions = {
      reactNamespaces: parsed.reactNamespaces,
      namespaceImports: parsed.namespaceImports,
    };
    const out: CollectedProps[] = [];

    for (const stmt of parsed.sourceFile.statements) {
      if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === localName) {
        const firstParam = stmt.parameters[0];
        if (firstParam?.type) {
          out.push(
            collectPropsFromTypeNode(firstParam.type, parsed.declMap, resolver, new Set(), opts),
          );
        }
      } else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && decl.name.text === localName && decl.type) {
            out.push(...collectCallableBranchesFromTypeNode(filePath, decl.type, nextStack));
          }
        }
      }
    }

    if (out.length > 0) return out;

    const imp = parsed.imports.get(localName);
    if (imp && imp.module.startsWith('.')) {
      const nextFile = resolveDtsPath(path.dirname(filePath), imp.module);
      if (nextFile) {
        return collectExportedValueBindingBranches(nextFile, imp.importedName, nextStack);
      }
    }
    return out;
  };

  const collectExportedValueBindingBranches = (
    filePath: string,
    exportedName: string,
    activeStack: Set<string>,
  ): CollectedProps[] => {
    const key = `exportval::${filePath}::${exportedName}`;
    if (activeStack.has(key)) return [];
    const nextStack = new Set(activeStack);
    nextStack.add(key);

    const parsed = getParsed(filePath);
    const resolver = makeFileImportResolver(filePath, nextStack);
    const opts: CollectPropsOptions = {
      reactNamespaces: parsed.reactNamespaces,
      namespaceImports: parsed.namespaceImports,
    };
    const out: CollectedProps[] = [];

    for (const stmt of parsed.sourceFile.statements) {
      if (exportedName === 'default') {
        if (ts.isExportAssignment(stmt) && ts.isIdentifier(stmt.expression)) {
          out.push(...collectLocalValueBindingBranches(filePath, stmt.expression.text, nextStack));
        } else if (
          ts.isFunctionDeclaration(stmt) &&
          hasExportKeyword(stmt) &&
          hasDefaultKeyword(stmt)
        ) {
          const firstParam = stmt.parameters[0];
          if (firstParam?.type) {
            out.push(
              collectPropsFromTypeNode(firstParam.type, parsed.declMap, resolver, new Set(), opts),
            );
          }
        }
        continue;
      }

      if (ts.isExportDeclaration(stmt) && !stmt.isTypeOnly) {
        const spec =
          stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
            ? stmt.moduleSpecifier.text
            : null;
        if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
          for (const el of stmt.exportClause.elements) {
            if (el.isTypeOnly) continue;
            if (el.name.text !== exportedName) continue;
            const localOrOrig = el.propertyName ? el.propertyName.text : el.name.text;
            if (!spec) {
              out.push(...collectLocalValueBindingBranches(filePath, localOrOrig, nextStack));
            } else if (spec.startsWith('.')) {
              const nextFile = resolveDtsPath(path.dirname(filePath), spec);
              if (nextFile) {
                out.push(...collectExportedValueBindingBranches(nextFile, localOrOrig, nextStack));
              }
            }
          }
        }
        continue;
      }

      if (!hasExportKeyword(stmt) || hasDefaultKeyword(stmt)) continue;

      if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === exportedName) {
        const firstParam = stmt.parameters[0];
        if (firstParam?.type) {
          out.push(
            collectPropsFromTypeNode(firstParam.type, parsed.declMap, resolver, new Set(), opts),
          );
        }
      } else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && decl.name.text === exportedName && decl.type) {
            out.push(...collectCallableBranchesFromTypeNode(filePath, decl.type, nextStack));
          }
        }
      }
    }

    if (out.length > 0) return out;

    // Follow star re-exports only if no direct export matched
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
            if (starFound.length > 0) return starFound;
          }
        }
      }
    }

    return out;
  };

  // Start strictly from the publicly exported `Button` binding's own signature(s),
  // falling back ONLY to `ButtonProps` (never private local helpers or unrelated file text).
  const branches = collectExportedValueBindingBranches(buttonDts, 'Button', new Set());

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
        for (const sym of extractExportsFromDts(dts)) {
          allExports.add(sym);
        }
      }
    } else {
      const dts =
        resolveDtsPath(pkgDir, pkgJson.types ?? pkgJson.typings) ??
        resolveDtsPath(pkgDir, pkgJson.module) ??
        resolveDtsPath(pkgDir, pkgJson.main) ??
        resolveDtsPath(pkgDir, 'index.d.ts');
      for (const sym of extractExportsFromDts(dts)) {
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
