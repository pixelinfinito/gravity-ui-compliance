export const REGISTRY_SCHEMA_VERSION = '1.0.0' as const;
export const REGISTRY_EXTRACTOR_VERSION = '1.2.0' as const;

export interface CssVariableClassification {
  publicSemanticTokens: string[];
  componentVars: string[];
  privatePaletteTokens: string[];
  internalCalcVars: string[];
}

export interface PackageCssMetadata {
  styleSource: 'css' | 'scss-fallback' | 'none';
  cssFileCount: number;
  declaredCssVariables: string[];
  variablePrefixes: string[];
  internalClassPrefixes: string[];
  classification: CssVariableClassification;
}

export interface PolymorphicComponentContract {
  componentName: string;
  declaredProps: string[];
  allowsHtmlProps: boolean;
  omittedHtmlProps?: string[];
  sourceFile: string | null;
}

export interface GravityPackageMetadata {
  name: string;
  expectedVersion: string;
  installed: boolean;
  installedVersion: string | null;
  extractionStrategy: 'exports-map' | 'main-types-fallback' | 'icons-metadata' | 'missing';
  exports: string[];
  components: string[];
  polymorphicComponents: Record<string, PolymorphicComponentContract>;
  css: PackageCssMetadata;
}

export interface DesignSystemComponentContract {
  name: string;
  kind: 'transparent-gravity-reexport' | 'custom-wrapper' | 'local';
  gravitySource?: {
    package: string;
    importName: string;
  };
  declaredProps: string[] | null;
  allowsHtmlProps: boolean;
  omittedHtmlProps?: string[];
  sourceFile: string | null;
}

export interface DesignSystemMetadata {
  package: string;
  path: string;
  found: boolean;
  exports: string[];
  components: Record<string, DesignSystemComponentContract>;
}

export interface ComplianceRegistry {
  schemaVersion: typeof REGISTRY_SCHEMA_VERSION;
  extractorVersion: typeof REGISTRY_EXTRACTOR_VERSION;
  cacheKey: string;
  lockfile: string;
  lockfileHash: string;
  policyHash: string;
  designSystemHash: string;
  installedStateHash: string;
  gravityPackages: Record<string, GravityPackageMetadata>;
  designSystem: DesignSystemMetadata;
  allDeclaredCssVariables: string[];
  allOwnedTokenPrefixes: string[];
  allInternalClassPrefixes: string[];
}

export interface LoadRegistryOptions {
  bypassCache?: boolean;
  writeCache?: boolean;
  /**
   * When provided (e.g. in `--staged` mode), maps workspace-relative POSIX paths of
   * Git-indexed `package.json` files to their staged contents so registry extraction
   * and cache hashing read the design-system manifest strictly from the Git index.
   */
  stagedManifests?: ReadonlyMap<string, string>;
  /**
   * Optional map of workspace-relative POSIX paths of Git-indexed `package.json` files
   * that failed resolution (e.g. dangling or escaping symlinks), reported only if
   * the design-system manifest itself is among them.
   */
  stagedManifestErrors?: ReadonlyMap<string, string>;
}

export interface LoadRegistryResult {
  cacheHit: boolean;
  cachePath: string;
  cacheKey: string;
  registry: ComplianceRegistry;
}
