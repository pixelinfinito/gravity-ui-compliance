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

export function isRecognizedDomHtmlType(rawName: string): boolean {
  const cleaned = rawName.trim();
  const parts = cleaned.split('.');
  const last = parts[parts.length - 1] ?? '';
  if (!RECOGNIZED_DOM_HTML_TYPES.has(last)) return false;
  if (parts.length === 1) return true;
  if (parts.length === 2 && (parts[0] === 'React' || parts[0] === 'JSX')) return true;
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
  const tries = [
    abs,
    abs.replace(/\.(m|c)?js$/, '.d.ts'),
    abs.replace(/\.(m|c)?js$/, '.d.mts'),
    abs.replace(/\.(m|c)?js$/, '.d.cts'),
    path.join(abs, 'index.d.ts'),
    `${abs}.d.ts`,
    `${abs}.ts`,
    `${abs}.tsx`,
    path.join(abs, 'index.ts'),
    path.join(abs, 'index.tsx'),
  ];
  for (const t of tries) {
    if (fs.existsSync(t) && fs.statSync(t).isFile()) return t;
  }
  return null;
}

function hasExportKeyword(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  return Boolean(ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

/**
 * Extracts top-level value/component exports from a declaration file using the TypeScript AST
 * (ignoring comments and declarations nested inside namespaces). Cycles are guarded by `visited`.
 */
function extractExportsFromDts(dtsFile: string | null, visited = new Set<string>()): Set<string> {
  const symbols = new Set<string>();
  if (!dtsFile || visited.has(dtsFile) || !fs.existsSync(dtsFile)) {
    return symbols;
  }
  visited.add(dtsFile);

  let content: string;
  try {
    content = fs.readFileSync(dtsFile, 'utf8');
  } catch (err) {
    throw new Error(`Failed to read declaration file "${dtsFile}": ${(err as Error).message}`);
  }

  const sf = ts.createSourceFile(dtsFile, content, ts.ScriptTarget.Latest, true);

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
            for (const s of extractExportsFromDts(nextFile, visited)) {
              symbols.add(s);
            }
          }
        }
      } else if (ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          if (el.isTypeOnly) continue;
          const exportedName = el.name.text;
          if (exportedName && exportedName !== 'default') {
            symbols.add(exportedName);
          }
        }
      }
      continue;
    }

    if (!hasExportKeyword(stmt)) continue;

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

export type ImportedTypeResolver = (typeName: string) => {
  props: string[];
  allowsHtmlProps: boolean;
  omittedHtmlProps?: string[];
};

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

function resolveNamedTypeReference(
  rawName: string,
  typeArguments: readonly ts.TypeNode[] | undefined,
  declMap: Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>,
  resolveImportedType: ImportedTypeResolver,
  ancestors: Set<string>,
): CollectedProps {
  const shortName = rawName.includes('.') ? rawName.split('.').pop()! : rawName;

  if (
    (shortName === 'Partial' || shortName === 'Required' || shortName === 'Readonly') &&
    typeArguments?.[0]
  ) {
    return collectPropsFromTypeNode(typeArguments[0], declMap, resolveImportedType, ancestors);
  }

  if (shortName === 'Omit' && typeArguments?.[0] && typeArguments?.[1]) {
    const base = collectPropsFromTypeNode(typeArguments[0], declMap, resolveImportedType, ancestors);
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

  if (shortName === 'Pick' && typeArguments?.[0] && typeArguments?.[1]) {
    const base = collectPropsFromTypeNode(typeArguments[0], declMap, resolveImportedType, ancestors);
    const picked = extractStringLiteralUnion(typeArguments[1]);
    const props = new Set<string>();
    for (const p of picked) props.add(p);
    for (const p of base.props) {
      if (picked.has(p)) props.add(p);
    }
    return { props, allowsHtmlProps: false, omittedHtmlProps: new Set() };
  }

  // Prefer resolving a locally declared type before checking DOM type names
  if (!ancestors.has(shortName)) {
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(shortName);

    const localDecl = declMap.get(shortName);
    if (localDecl) {
      return collectPropsFromDeclaration(localDecl, declMap, resolveImportedType, nextAncestors);
    }

    if (isRecognizedDomHtmlType(rawName)) {
      return { props: new Set(), allowsHtmlProps: true, omittedHtmlProps: new Set() };
    }

    const imported = resolveImportedType(shortName);
    return {
      props: new Set(imported.props),
      allowsHtmlProps: imported.allowsHtmlProps,
      omittedHtmlProps: new Set(imported.omittedHtmlProps ?? []),
    };
  }

  return { props: new Set(), allowsHtmlProps: false, omittedHtmlProps: new Set() };
}

export function collectPropsFromTypeNode(
  typeNode: ts.TypeNode,
  declMap: Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>,
  resolveImportedType: ImportedTypeResolver,
  ancestors = new Set<string>(),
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
      collectPropsFromTypeNode(part, declMap, resolveImportedType, new Set(ancestors)),
    );
    return mergeBranchResults(branches);
  }

  if (ts.isParenthesizedTypeNode(typeNode)) {
    return collectPropsFromTypeNode(typeNode.type, declMap, resolveImportedType, ancestors);
  }

  if (ts.isTypeReferenceNode(typeNode)) {
    return resolveNamedTypeReference(
      typeNode.typeName.getText(),
      typeNode.typeArguments,
      declMap,
      resolveImportedType,
      ancestors,
    );
  }

  return { props: new Set(), allowsHtmlProps: false, omittedHtmlProps: new Set() };
}

export function collectPropsFromDeclaration(
  decl: ts.InterfaceDeclaration | ts.TypeAliasDeclaration,
  declMap: Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>,
  resolveImportedType: ImportedTypeResolver,
  ancestors = new Set<string>(),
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
            ),
          );
        }
      }
    }

    return mergeBranchResults(branches);
  }

  return collectPropsFromTypeNode(decl.type, declMap, resolveImportedType, ancestors);
}

interface ParsedDtsFile {
  sourceFile: ts.SourceFile;
  declMap: Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>;
  imports: Map<string, { module: string; importedName: string }>;
}

function parseTypesFromFile(filePath: string): ParsedDtsFile {
  const declMap = new Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>();
  const imports = new Map<string, { module: string; importedName: string }>();
  const text = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true);

  for (const stmt of sourceFile.statements) {
    if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
      declMap.set(stmt.name.text, stmt);
    } else if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const mod = stmt.moduleSpecifier.text;
      const clause = stmt.importClause;
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) {
          const importedName = el.propertyName ? el.propertyName.text : el.name.text;
          imports.set(el.name.text, { module: mod, importedName });
        }
      }
    }
  }

  return { sourceFile, declMap, imports };
}

function findButtonPropsTypeNodes(sourceFile: ts.SourceFile): ts.TypeNode[] {
  const found: ts.TypeNode[] = [];

  for (const stmt of sourceFile.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === 'Button') {
      const firstParam = stmt.parameters[0];
      if (firstParam?.type) found.push(firstParam.type);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || decl.name.text !== 'Button') continue;
        if (!decl.type) continue;
        if (ts.isFunctionTypeNode(decl.type)) {
          const firstParam = decl.type.parameters[0];
          if (firstParam?.type) found.push(firstParam.type);
        } else if (ts.isTypeLiteralNode(decl.type)) {
          for (const member of decl.type.members) {
            if (ts.isCallSignatureDeclaration(member)) {
              const firstParam = member.parameters[0];
              if (firstParam?.type) found.push(firstParam.type);
            }
          }
        } else if (ts.isTypeReferenceNode(decl.type)) {
          if (decl.type.typeArguments?.[0]) {
            found.push(decl.type.typeArguments[0]);
          }
        }
      }
    }
  }

  return found;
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

  const resolveFromFile = (
    filePath: string,
    typeName: string,
    activeStack: Set<string>,
  ): { props: string[]; allowsHtmlProps: boolean; omittedHtmlProps: string[] } => {
    const stackKey = `${filePath}::${typeName}`;
    if (activeStack.has(stackKey)) {
      return { props: [], allowsHtmlProps: false, omittedHtmlProps: [] };
    }
    const nextStack = new Set(activeStack);
    nextStack.add(stackKey);

    const { declMap, imports } = getParsed(filePath);
    const local = declMap.get(typeName);
    if (local) {
      const res = collectPropsFromDeclaration(
        local,
        declMap,
        (importedName) => {
          const imp = imports.get(importedName);
          if (!imp || !imp.module.startsWith('.')) {
            return { props: [], allowsHtmlProps: false, omittedHtmlProps: [] };
          }
          const nextFile = resolveDtsPath(path.dirname(filePath), imp.module);
          if (!nextFile) return { props: [], allowsHtmlProps: false, omittedHtmlProps: [] };
          return resolveFromFile(nextFile, imp.importedName, nextStack);
        },
        new Set([typeName]),
      );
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
        return resolveFromFile(nextFile, imp.importedName, nextStack);
      }
    }
    return { props: [], allowsHtmlProps: false, omittedHtmlProps: [] };
  };

  const parsed = getParsed(buttonDts);
  const { sourceFile, declMap, imports } = parsed;

  // Start strictly from the exported `Button` declaration's own parameter type(s),
  // falling back ONLY to exact `ButtonProps` (never unrelated `ButtonGroupProps`).
  const buttonParamTypes = findButtonPropsTypeNodes(sourceFile);
  const branches: CollectedProps[] = [];

  const fileImportResolver: ImportedTypeResolver = (importedName) => {
    const imp = imports.get(importedName);
    if (!imp || !imp.module.startsWith('.')) {
      return { props: [], allowsHtmlProps: false, omittedHtmlProps: [] };
    }
    const nextFile = resolveDtsPath(path.dirname(buttonDts!), imp.module);
    if (!nextFile) return { props: [], allowsHtmlProps: false, omittedHtmlProps: [] };
    return resolveFromFile(nextFile, imp.importedName, new Set());
  };

  if (buttonParamTypes.length > 0) {
    for (const typeNode of buttonParamTypes) {
      // Unwrap PolymorphicOverloadProps<T, P, ...> if present by inspecting type arguments
      if (
        ts.isTypeReferenceNode(typeNode) &&
        /Polymorphic/i.test(typeNode.typeName.getText()) &&
        typeNode.typeArguments
      ) {
        for (const arg of typeNode.typeArguments) {
          branches.push(collectPropsFromTypeNode(arg, declMap, fileImportResolver));
        }
      } else {
        branches.push(collectPropsFromTypeNode(typeNode, declMap, fileImportResolver));
      }
    }
  } else if (declMap.has('ButtonProps')) {
    const res = resolveFromFile(buttonDts, 'ButtonProps', new Set());
    branches.push({
      props: new Set(res.props),
      allowsHtmlProps: res.allowsHtmlProps,
      omittedHtmlProps: new Set(res.omittedHtmlProps),
    });
  } else {
    return null;
  }

  const merged = mergeBranchResults(branches);

  // If ButtonProps uses polymorphic overload or extends DOMProps/QAProps in Button.d.ts
  const raw = fs.readFileSync(buttonDts, 'utf8');
  if (/\bPolymorphic/.test(raw) || /\bcomponent\??\s*:/.test(raw)) {
    merged.props.add('component');
  }
  if (/\bQAProps\b/.test(raw) && !merged.omittedHtmlProps.has('qa')) {
    merged.props.add('qa');
  }
  if (/\bDOMProps\b/.test(raw)) {
    if (!merged.omittedHtmlProps.has('className')) merged.props.add('className');
    if (!merged.omittedHtmlProps.has('style')) merged.props.add('style');
  }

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
