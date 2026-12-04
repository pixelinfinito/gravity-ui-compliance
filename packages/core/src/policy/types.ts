export const SUPPORTED_POLICY_SCHEMA_VERSION = 1 as const;
export const DEFAULT_POLICY_FILENAME = 'gravity-ui-compliance.policy.json';

export const COLOR_LITERAL_KINDS = [
  'hex',
  'rgb',
  'rgba',
  'hsl',
  'hsla',
  'named',
  'hwb',
  'lab',
  'lch',
  'oklab',
  'oklch',
  'color',
] as const;

export type ColorLiteralKind = (typeof COLOR_LITERAL_KINDS)[number];

export type SelectorCondition =
  | { kind: 'none' }
  | { kind: 'has-attr'; attr: string }
  | { kind: 'attr-equals'; attr: string; value: string }
  | { kind: 'not-has-attr'; attr: string }
  | { kind: 'not-attr-equals'; attr: string; value: string };

export interface ParsedIntrinsicSelector {
  raw: string;
  tag: string;
  condition: SelectorCondition;
}

export interface ForbiddenIntrinsicElementInput {
  selector: string;
  replacement?: string;
  reason?: string;
}

export interface NormalizedForbiddenIntrinsicElement {
  selector: ParsedIntrinsicSelector;
  replacement?: string;
  reason?: string;
}

export type RestrictedEntryPointLoading = 'route';

export interface RestrictedEntryPointPolicy {
  entryPoint: string;
  allowedApps: string[];
  deniedApps: string[];
  loading?: RestrictedEntryPointLoading;
  package?: string;
  reason?: string;
}

export interface DeniedLibraryPolicy {
  package: string;
  reason?: string;
}

export interface DeniedImportSpecifierPolicy {
  specifier: string;
  reason?: string;
}

export interface AccessibilityExceptionPolicy {
  path: string;
  allowedIntrinsicElements: string[];
  allowedIntrinsicProps: string[];
  reason?: string;
}

export interface TruecanvasAcknowledgedExcludePolicy {
  pattern: string;
  reason?: string;
}

export interface TruecanvasPolicy {
  enabled: boolean;
  canvasGlobs: string[];
  routeDir: string;
  acknowledgedExcludes?: TruecanvasAcknowledgedExcludePolicy[];
}

export interface RawCompliancePolicy {
  schemaVersion: number;
  designSystem: {
    package: string;
    path: string;
    entryPoints?: string[];
    enforceIntrinsicProps?: boolean;
  };
  gravityAllowlist: Record<string, string>;
  sources: {
    include: string[];
    exclude?: string[];
  };
  forbiddenIntrinsicElements: Array<string | ForbiddenIntrinsicElementInput>;
  forbiddenIntrinsicProps: string[];
  noRestyle?: {
    enabled?: boolean;
    forbiddenProps?: string[];
  };
  forbiddenClassPrefixes: string[];
  forbiddenCustomPropertyPrefixes?: string[];
  forbiddenCssTypeSelectors?: string[];
  allowedThemeRoots?: string[];
  forbiddenColorLiterals: ColorLiteralKind[];
  restrictedEntryPoints?: Array<{
    entryPoint: string;
    allowedApps?: string[];
    deniedApps?: string[];
    loading?: RestrictedEntryPointLoading;
    package?: string;
    reason?: string;
  }>;
  deniedLibraries?: Array<string | { package: string; reason?: string }>;
  deniedImportSpecifiers?: Array<string | { specifier: string; reason?: string }>;
  accessibilityException?: {
    path: string;
    allowedIntrinsicElements?: string[];
    allowedIntrinsicProps?: string[];
    reason?: string;
  } | null;
  truecanvas?: {
    enabled: boolean;
    canvasGlobs?: string[];
    routeDir: string;
    acknowledgedExcludes?: Array<string | { pattern: string; reason?: string }>;
  };
}

export interface NormalizedPolicy {
  schemaVersion: 1;
  designSystem: {
    package: string;
    path: string;
    entryPoints: string[];
    enforceIntrinsicProps: boolean;
  };
  gravityAllowlist: Record<string, string>;
  sources: {
    include: string[];
    exclude: string[];
  };
  forbiddenIntrinsicElements: NormalizedForbiddenIntrinsicElement[];
  forbiddenIntrinsicProps: string[];
  noRestyle: {
    enabled: boolean;
    forbiddenProps: string[];
  };
  forbiddenClassPrefixes: string[];
  forbiddenCustomPropertyPrefixes: string[];
  forbiddenCssTypeSelectors: string[];
  allowedThemeRoots: string[];
  forbiddenColorLiterals: ColorLiteralKind[];
  restrictedEntryPoints: RestrictedEntryPointPolicy[];
  deniedLibraries: DeniedLibraryPolicy[];
  deniedImportSpecifiers: DeniedImportSpecifierPolicy[];
  accessibilityException: AccessibilityExceptionPolicy | null;
  truecanvas: TruecanvasPolicy | null;
}

export interface PolicyValidationIssue {
  path: string;
  code: string;
  message: string;
}

export class PolicyValidationError extends Error {
  public readonly issues: PolicyValidationIssue[];

  constructor(message: string, issues: PolicyValidationIssue[]) {
    super(message);
    this.name = 'PolicyValidationError';
    this.issues = issues;
  }
}

export interface LoadedPolicy {
  policy: NormalizedPolicy;
  rawPolicy: Record<string, unknown>;
  policyPath: string;
  policyHash: string;
}
