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

function resolveExportTarget(entry: unknown): { types: string | null; js: string | null } {
  if (!entry) return { types: null, js: null };
  if (typeof entry === 'string') {
    return {
      types: entry.endsWith('.d.ts') || entry.endsWith('.d.mts') ? entry : null,
      js: entry.endsWith('.js') || entry.endsWith('.mjs') || entry.endsWith('.cjs') ? entry : null,
    };
  }
  if (typeof entry === 'object' && entry !== null) {
    const obj = entry as Record<string, unknown>;
    const imp = obj.import && typeof obj.import === 'object' ? (obj.import as Record<string, unknown>) : null;
    const req = obj.require && typeof obj.require === 'object' ? (obj.require as Record<string, unknown>) : null;
    const def = obj.default && typeof obj.default === 'object' ? (obj.default as Record<string, unknown>) : null;
    const types =
      (typeof obj.types === 'string' && obj.types) ||
      (imp && typeof imp.types === 'string' && imp.types) ||
      (req && typeof req.types === 'string' && req.types) ||
      (def && typeof def.types === 'string' && def.types) ||
      null;
    const js =
      (typeof obj.import === 'string' && obj.import) ||
      (imp && typeof imp.default === 'string' && imp.default) ||
      (typeof obj.default === 'string' && obj.default) ||
      (typeof obj.require === 'string' && obj.require) ||
      (req && typeof req.default === 'string' && req.default) ||
      null;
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

function extractExportsFromDts(
  dtsFile: string | null,
  visited = new Set<string>(),
  depth = 0,
): Set<string> {
  const symbols = new Set<string>();
  if (!dtsFile || visited.has(dtsFile) || depth > 6 || !fs.existsSync(dtsFile)) {
    return symbols;
  }
  visited.add(dtsFile);

  let content: string;
  try {
    content = fs.readFileSync(dtsFile, 'utf8');
  } catch {
    return symbols;
  }

  const declRe =
    /export\s+(?:declare\s+)?(?:const|let|var|function|class|abstract\s+class|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g;
  let m: RegExpExecArray | null;
  while ((m = declRe.exec(content)) !== null) {
    if (m[1]) symbols.add(m[1]);
  }

  const namedRe = /export\s+(?!type\s*\{)\{([^}]+)\}(?:\s*from\s*['"]([^'"]+)['"])?/g;
  while ((m = namedRe.exec(content)) !== null) {
    const items = (m[1] ?? '').split(',');
    for (const raw of items) {
      const trimmed = raw.trim();
      if (!trimmed || trimmed.startsWith('type ')) continue;
      const parts = trimmed.split(/\s+as\s+/);
      const exportedName = (parts[1] ?? parts[0] ?? '').trim();
      if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(exportedName) && exportedName !== 'default') {
        symbols.add(exportedName);
      }
    }
  }

  const starRe = /export\s+\*\s+from\s+['"]([^'"]+)['"]/g;
  while ((m = starRe.exec(content)) !== null) {
    const rel = m[1];
    if (!rel || !rel.startsWith('.')) continue;
    const nextFile = resolveDtsPath(path.dirname(dtsFile), rel);
    if (nextFile) {
      for (const s of extractExportsFromDts(nextFile, visited, depth + 1)) {
        symbols.add(s);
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

export function collectPropsFromTypeNode(
  typeNode: ts.TypeNode,
  declMap: Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>,
  resolveImportedType: (typeName: string) => { props: string[]; allowsHtmlProps: boolean },
  visited = new Set<string>(),
): { props: Set<string>; allowsHtmlProps: boolean } {
  const props = new Set<string>();
  let allowsHtmlProps = false;

  if (ts.isTypeLiteralNode(typeNode)) {
    for (const member of typeNode.members) {
      if (ts.isPropertySignature(member) || ts.isMethodSignature(member)) {
        const name = getPropertyNameText(member.name);
        if (name) props.add(name);
      }
    }
  } else if (ts.isIntersectionTypeNode(typeNode) || ts.isUnionTypeNode(typeNode)) {
    for (const part of typeNode.types) {
      const sub = collectPropsFromTypeNode(part, declMap, resolveImportedType, visited);
      for (const p of sub.props) props.add(p);
      if (sub.allowsHtmlProps) allowsHtmlProps = true;
    }
  } else if (ts.isParenthesizedTypeNode(typeNode)) {
    return collectPropsFromTypeNode(typeNode.type, declMap, resolveImportedType, visited);
  } else if (ts.isTypeReferenceNode(typeNode)) {
    const rawName = typeNode.typeName.getText();
    const shortName = rawName.includes('.') ? rawName.split('.').pop()! : rawName;

    if (
      /HTMLAttributes|ButtonHTMLAttributes|AnchorHTMLAttributes|InputHTMLAttributes|TextareaHTMLAttributes|SelectHTMLAttributes|Attributes|ComponentProps|DOMAttributes/.test(
        rawName,
      )
    ) {
      allowsHtmlProps = true;
    }

    if ((shortName === 'Partial' || shortName === 'Required' || shortName === 'Readonly') && typeNode.typeArguments?.[0]) {
      return collectPropsFromTypeNode(typeNode.typeArguments[0], declMap, resolveImportedType, visited);
    }

    if (shortName === 'Omit' && typeNode.typeArguments?.[0] && typeNode.typeArguments?.[1]) {
      const base = collectPropsFromTypeNode(typeNode.typeArguments[0], declMap, resolveImportedType, visited);
      const omitted = extractStringLiteralUnion(typeNode.typeArguments[1]);
      for (const p of base.props) {
        if (!omitted.has(p)) props.add(p);
      }
      allowsHtmlProps = base.allowsHtmlProps;
      return { props, allowsHtmlProps };
    }

    if (shortName === 'Pick' && typeNode.typeArguments?.[0] && typeNode.typeArguments?.[1]) {
      const base = collectPropsFromTypeNode(typeNode.typeArguments[0], declMap, resolveImportedType, visited);
      const picked = extractStringLiteralUnion(typeNode.typeArguments[1]);
      for (const p of picked) {
        props.add(p);
      }
      // Also include any matching props from base
      for (const p of base.props) {
        if (picked.has(p)) props.add(p);
      }
      return { props, allowsHtmlProps: false };
    }

    if (!visited.has(shortName)) {
      visited.add(shortName);
      const localDecl = declMap.get(shortName);
      if (localDecl) {
        const sub = collectPropsFromDeclaration(localDecl, declMap, resolveImportedType, visited);
        for (const p of sub.props) props.add(p);
        if (sub.allowsHtmlProps) allowsHtmlProps = true;
      } else {
        const imported = resolveImportedType(shortName);
        for (const p of imported.props) props.add(p);
        if (imported.allowsHtmlProps) allowsHtmlProps = true;
      }
    }
  }

  return { props, allowsHtmlProps };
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

export function collectPropsFromDeclaration(
  decl: ts.InterfaceDeclaration | ts.TypeAliasDeclaration,
  declMap: Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>,
  resolveImportedType: (typeName: string) => { props: string[]; allowsHtmlProps: boolean },
  visited = new Set<string>(),
): { props: Set<string>; allowsHtmlProps: boolean } {
  const props = new Set<string>();
  let allowsHtmlProps = false;

  if (ts.isInterfaceDeclaration(decl)) {
    for (const member of decl.members) {
      if (ts.isPropertySignature(member) || ts.isMethodSignature(member)) {
        const name = getPropertyNameText(member.name);
        if (name) props.add(name);
      }
    }
    if (decl.heritageClauses) {
      for (const clause of decl.heritageClauses) {
        for (const expr of clause.types) {
          const text = expr.expression.getText();
          const shortName = text.includes('.') ? text.split('.').pop()! : text;
          if (
            /HTMLAttributes|ButtonHTMLAttributes|AnchorHTMLAttributes|Attributes|ComponentProps|DOMAttributes/.test(
              text,
            )
          ) {
            allowsHtmlProps = true;
          }
          if (!visited.has(shortName)) {
            visited.add(shortName);
            const target = declMap.get(shortName);
            if (target) {
              const sub = collectPropsFromDeclaration(target, declMap, resolveImportedType, visited);
              for (const p of sub.props) props.add(p);
              if (sub.allowsHtmlProps) allowsHtmlProps = true;
            } else {
              const imported = resolveImportedType(shortName);
              for (const p of imported.props) props.add(p);
              if (imported.allowsHtmlProps) allowsHtmlProps = true;
            }
          }
        }
      }
    }
  } else if (ts.isTypeAliasDeclaration(decl)) {
    const sub = collectPropsFromTypeNode(decl.type, declMap, resolveImportedType, visited);
    for (const p of sub.props) props.add(p);
    if (sub.allowsHtmlProps) allowsHtmlProps = true;
  }

  return { props, allowsHtmlProps };
}

function parseTypesFromFile(filePath: string): {
  declMap: Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>;
  imports: Map<string, string>;
} {
  const declMap = new Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>();
  const imports = new Map<string, string>();
  if (!fs.existsSync(filePath)) return { declMap, imports };
  const text = fs.readFileSync(filePath, 'utf8');
  const sf = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true);

  for (const stmt of sf.statements) {
    if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
      declMap.set(stmt.name.text, stmt);
    } else if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const mod = stmt.moduleSpecifier.text;
      const clause = stmt.importClause;
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) {
          imports.set(el.name.text, mod);
        }
      }
    }
  }

  return { declMap, imports };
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
    const found = walkFilesSorted(pkgDir, (f, name) => name === 'Button.d.ts', 5);
    buttonDts = found[0] ?? null;
  }
  if (!buttonDts) {
    // Fallback: check root index.d.ts for inline ButtonProps (e.g. minimal fixture stubs)
    const rootIdx = path.join(pkgDir, 'index.d.ts');
    if (fs.existsSync(rootIdx)) {
      buttonDts = rootIdx;
    } else {
      return null;
    }
  }

  const parsedCache = new Map<string, ReturnType<typeof parseTypesFromFile>>();
  const getParsed = (fp: string) => {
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
    depth: number,
  ): { props: string[]; allowsHtmlProps: boolean } => {
    if (depth > 4) return { props: [], allowsHtmlProps: false };
    const { declMap, imports } = getParsed(filePath);
    const local = declMap.get(typeName);
    if (local) {
      const res = collectPropsFromDeclaration(
        local,
        declMap,
        (importedName) => {
          const mod = imports.get(importedName);
          if (!mod || !mod.startsWith('.')) return { props: [], allowsHtmlProps: false };
          const nextFile = resolveDtsPath(path.dirname(filePath), mod);
          if (!nextFile) return { props: [], allowsHtmlProps: false };
          return resolveFromFile(nextFile, importedName, depth + 1);
        },
        new Set([typeName]),
      );
      return { props: [...res.props], allowsHtmlProps: res.allowsHtmlProps };
    }
    const mod = imports.get(typeName);
    if (mod && mod.startsWith('.')) {
      const nextFile = resolveDtsPath(path.dirname(filePath), mod);
      if (nextFile) {
        return resolveFromFile(nextFile, typeName, depth + 1);
      }
    }
    return { props: [], allowsHtmlProps: false };
  };

  const { declMap } = getParsed(buttonDts);
  const propSet = new Set<string>();
  let allowsHtmlProps = false;

  // Gather all Button*Props declarations in Button.d.ts
  const buttonTypeNames = [...declMap.keys()].filter(
    (name) => name === 'ButtonProps' || /^Button.*Props$/.test(name),
  );
  if (buttonTypeNames.length === 0) {
    return null;
  }

  for (const name of buttonTypeNames) {
    const res = resolveFromFile(buttonDts, name, 0);
    for (const p of res.props) propSet.add(p);
    if (res.allowsHtmlProps) allowsHtmlProps = true;
  }

  // Gravity polymorphic Button also accepts `component` prop in polymorphic overload
  if (declMap.has('ButtonProps')) {
    const raw = fs.readFileSync(buttonDts, 'utf8');
    if (/\bcomponent\??\s*:/.test(raw) || /Polymorphic/.test(raw)) {
      propSet.add('component');
    }
    if (/\bqa\??\s*:/.test(raw) || /QAProps/.test(raw)) {
      propSet.add('qa');
    }
    if (/\bDOMProps\b/.test(raw)) {
      propSet.add('className');
      propSet.add('style');
    }
  }

  return {
    componentName: 'Button',
    declaredProps: [...propSet].sort(),
    allowsHtmlProps,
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
