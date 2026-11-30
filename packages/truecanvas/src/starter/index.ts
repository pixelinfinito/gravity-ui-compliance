import fs from 'node:fs';
import path from 'node:path';
import type { NormalizedPolicy } from '@pixelinfinito/gravity-ui-compliance';
import picomatch from 'picomatch';

export type TruecanvasFramework = 'vite' | 'next';

export interface StarterBundleOptions {
  /** Design-system wrapper package name (must match policy.designSystem.package; never @gravity-ui/*). */
  designSystemPackage: string;
  framework?: TruecanvasFramework;
  routeDir?: string;
  canvasDir?: string;
  appUrl?: string;
  port?: number;
  components?: string[];
  policyPath?: string;
}

export interface StarterTruecanvasConfig {
  appUrl: string;
  port: number;
  canvasDir: string;
  routeDir: string;
  components: string[];
  libraries: string[];
  darkMode: {
    strategy: 'attribute';
    attribute: 'data-theme';
    value: 'dark';
    lightValue: 'light';
  };
}

export interface StarterBundle {
  framework: TruecanvasFramework;
  truecanvasConfigPath: string;
  truecanvasConfig: StarterTruecanvasConfig;
  truecanvasConfigJson: string;
  starterCanvasPath: string;
  starterCanvasContent: string;
  gitignorePath: string;
  gitignorePattern: string;
  gitignoreEntry: string;
  packageScripts: {
    canvas: string;
  };
}

export interface WriteStarterBundleOptions {
  /** Allow overwriting existing config/canvas files with different content (default: false). */
  overwrite?: boolean;
}

const UNSAFE_SCRIPT_CHARS_RE = /[\r\n\0"$`\\;|&<>()!%]/;
const VALID_PACKAGE_SPECIFIER_RE =
  /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*(?:\/[a-zA-Z0-9._-]+)*$/;

function formatSafeNpmScriptArg(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`Invalid ${label}: value cannot be empty.`);
  }
  if (UNSAFE_SCRIPT_CHARS_RE.test(trimmed)) {
    throw new Error(
      `Invalid ${label} "${value}": contains shell metacharacters that cannot be safely represented across npm script shells.`,
    );
  }
  if (/^[A-Za-z0-9_./:@=-]+$/.test(trimmed)) {
    return trimmed;
  }
  return `"${trimmed}"`;
}

function assertRelativeSubpath(relPath: string, label: string): string {
  const normalized = relPath.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!normalized || path.isAbsolute(normalized) || path.posix.isAbsolute(normalized)) {
    throw new Error(`Invalid ${label} "${relPath}": must be a non-empty relative path.`);
  }
  const resolved = path.posix.normalize(normalized);
  if (resolved === '.' || resolved === '..' || resolved.startsWith('../')) {
    throw new Error(
      `Invalid ${label} "${relPath}": must not escape the target project root.`,
    );
  }
  return resolved;
}

function escapeGitignoreDirectory(canonicalRelDir: string): string {
  const escaped = canonicalRelDir.replace(/([\\*?[\]#!])/g, '\\$1');
  return `/${escaped}/`;
}

function pathsOverlap(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function assertValidDesignSystemPackage(pkg: string): string {
  const trimmed = pkg.trim();
  if (!trimmed) {
    throw new Error(
      'Starter bundle requires a non-empty "designSystemPackage" (from policy.designSystem.package).',
    );
  }
  if (!VALID_PACKAGE_SPECIFIER_RE.test(trimmed)) {
    throw new Error(
      `Invalid design-system package specifier "${pkg}": must be a valid npm package specifier without whitespace or quotes.`,
    );
  }
  if (trimmed === '@gravity-ui' || trimmed.startsWith('@gravity-ui/')) {
    throw new Error(
      `Truecanvas libraries must point at the policy's design-system wrapper package, not direct Gravity package "${trimmed}".`,
    );
  }
  return trimmed;
}

function inferCanvasDirFromGlobs(canvasGlobs: string[]): string | undefined {
  for (const glob of canvasGlobs) {
    const normalized = glob.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
    const match = /^([^*?[\]{}]+?)\/\*\*\/\*\.canvas\.tsx$/.exec(normalized);
    if (match?.[1]) {
      return match[1].replace(/\/+$/, '');
    }
    const flatMatch = /^([^*?[\]{}]+?)\/\*\.canvas\.tsx$/.exec(normalized);
    if (flatMatch?.[1]) {
      return flatMatch[1].replace(/\/+$/, '');
    }
  }
  return undefined;
}

export function createStarterBundle(options: StarterBundleOptions): StarterBundle {
  const designSystemPackage = assertValidDesignSystemPackage(options.designSystemPackage);
  const framework: TruecanvasFramework = options.framework ?? 'vite';
  const canvasDir = assertRelativeSubpath(options.canvasDir ?? 'canvas', 'canvasDir');
  const defaultRouteDir = framework === 'next' ? 'app/truecanvas' : '.truecanvas';
  const routeDir = assertRelativeSubpath(options.routeDir ?? defaultRouteDir, 'routeDir');

  if (pathsOverlap(canvasDir, routeDir)) {
    throw new Error(
      `Invalid starter configuration: canvasDir "${canvasDir}" must not equal or overlap with generated routeDir "${routeDir}".`,
    );
  }

  const appUrl =
    options.appUrl ?? (framework === 'next' ? 'http://localhost:3000' : 'http://localhost:5173');
  const port = options.port ?? 4817;
  const components =
    options.components ?? (framework === 'next' ? ['components/**/*.tsx'] : ['src/**/*.tsx']);

  const truecanvasConfig: StarterTruecanvasConfig = {
    appUrl,
    port,
    canvasDir,
    routeDir,
    components,
    libraries: [designSystemPackage],
    darkMode: {
      strategy: 'attribute',
      attribute: 'data-theme',
      value: 'dark',
      lightValue: 'light',
    },
  };

  // For Vite, wrap each frame with `<GravityCanvasProvider scoped>` (ADR 0006 Path b).
  // For Next.js, leave provider ownership to the dev-only root layout wrapper (ADR 0006 Path a).
  const starterCanvasContent =
    framework === 'vite'
      ? `'use client';

import { Canvas, Frame } from 'truecanvas';
import { Button, Card, Text, ThemeProvider } from '${designSystemPackage}';
import { GravityCanvasProvider } from '@pixelinfinito/gravity-ui-compliance-truecanvas/provider';

export default function StarterCanvas() {
  return (
    <Canvas>
      <Frame name="Light Preview" x={0} y={0} width={480} theme="light">
        <GravityCanvasProvider ThemeProvider={ThemeProvider} scoped>
          <Card view="outlined">
            <Text variant="header-1">Starter Canvas (Light)</Text>
            <Button view="action" size="m">
              Primary Action
            </Button>
          </Card>
        </GravityCanvasProvider>
      </Frame>
      <Frame name="Dark Preview" x={520} y={0} width={480} theme="dark">
        <GravityCanvasProvider ThemeProvider={ThemeProvider} scoped>
          <Card view="outlined">
            <Text variant="header-1">Starter Canvas (Dark)</Text>
            <Button view="action" size="m">
              Primary Action
            </Button>
          </Card>
        </GravityCanvasProvider>
      </Frame>
    </Canvas>
  );
}
`
      : `'use client';

import { Canvas, Frame } from 'truecanvas';
import { Button, Card, Text } from '${designSystemPackage}';

export default function StarterCanvas() {
  return (
    <Canvas>
      <Frame name="Light Preview" x={0} y={0} width={480} theme="light">
        <Card view="outlined">
          <Text variant="header-1">Starter Canvas (Light)</Text>
          <Button view="action" size="m">
            Primary Action
          </Button>
        </Card>
      </Frame>
      <Frame name="Dark Preview" x={520} y={0} width={480} theme="dark">
        <Card view="outlined">
          <Text variant="header-1">Starter Canvas (Dark)</Text>
          <Button view="action" size="m">
            Primary Action
          </Button>
        </Card>
      </Frame>
    </Canvas>
  );
}
`;

  const policyArg = options.policyPath
    ? ` --policy ${formatSafeNpmScriptArg(options.policyPath, 'policyPath')}`
    : '';
  const gitignorePattern = escapeGitignoreDirectory(routeDir);

  return {
    framework,
    truecanvasConfigPath: 'truecanvas.config.json',
    truecanvasConfig,
    truecanvasConfigJson: JSON.stringify(truecanvasConfig, null, 2) + '\n',
    starterCanvasPath: `${canvasDir}/starter.canvas.tsx`,
    starterCanvasContent,
    gitignorePath: '.gitignore',
    gitignorePattern,
    gitignoreEntry: `# Generated Truecanvas routes (dev-only)\n${gitignorePattern}\n`,
    packageScripts: {
      canvas: `gravity-ui-lint watch --with-truecanvas${policyArg}`,
    },
  };
}

export function createStarterBundleFromPolicy(
  policy: NormalizedPolicy,
  options: Omit<StarterBundleOptions, 'designSystemPackage'> = {},
): StarterBundle {
  if (policy.truecanvas?.enabled && policy.truecanvas.routeDir && options.routeDir) {
    const policyRoute = assertRelativeSubpath(policy.truecanvas.routeDir, 'policy.truecanvas.routeDir');
    const overrideRoute = assertRelativeSubpath(options.routeDir, 'routeDir');
    if (policyRoute !== overrideRoute) {
      throw new Error(
        `Conflicting routeDir "${options.routeDir}": enabled policy declares routeDir "${policyRoute}". Update the policy or omit the conflicting override.`,
      );
    }
  }

  const canvasGlobs = policy.truecanvas?.canvasGlobs ?? [];
  const inferredCanvasDir = options.canvasDir ?? inferCanvasDirFromGlobs(canvasGlobs);
  const bundle = createStarterBundle({
    ...options,
    designSystemPackage: policy.designSystem.package,
    routeDir: options.routeDir ?? policy.truecanvas?.routeDir,
    canvasDir: inferredCanvasDir,
  });

  if (canvasGlobs.length > 0) {
    const matchesCanvasGlobs = picomatch(canvasGlobs, { dot: true });
    if (!matchesCanvasGlobs(bundle.starterCanvasPath)) {
      throw new Error(
        `Starter canvas path "${bundle.starterCanvasPath}" does not match policy.truecanvas.canvasGlobs (${JSON.stringify(canvasGlobs)}). Pass a matching "canvasDir" or update policy.truecanvas.canvasGlobs.`,
      );
    }
  }

  return bundle;
}

function realpathOfDeepestExisting(targetPath: string): string {
  let current = path.resolve(targetPath);
  const remainder: string[] = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) return path.resolve(targetPath);
    remainder.unshift(path.basename(current));
    current = parent;
  }
  return path.join(fs.realpathSync(current), ...remainder);
}

function resolveContainedDestination(
  absRoot: string,
  realRoot: string,
  relPath: string,
  label: string,
): string {
  const absDest = path.resolve(absRoot, relPath);
  const rel = path.relative(absRoot, absDest).replace(/\\/g, '/');
  if (!rel || rel === '.' || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) {
    throw new Error(
      `writeStarterBundle refused destination "${relPath}" for ${label}: path escapes target directory "${absRoot}".`,
    );
  }

  // Enforce realpath containment against symlinked directories or symlinked target files
  const realParent = realpathOfDeepestExisting(path.dirname(absDest));
  const relParent = path.relative(realRoot, realParent).replace(/\\/g, '/');
  if (relParent === '..' || relParent.startsWith('../') || path.isAbsolute(relParent)) {
    throw new Error(
      `writeStarterBundle refused destination "${relPath}" for ${label}: symlinked ancestor resolves outside "${realRoot}".`,
    );
  }
  if (fs.existsSync(absDest)) {
    const stat = fs.lstatSync(absDest);
    if (stat.isSymbolicLink()) {
      const realDest = fs.realpathSync(absDest);
      const relReal = path.relative(realRoot, realDest).replace(/\\/g, '/');
      if (!relReal || relReal === '.' || relReal === '..' || relReal.startsWith('../') || path.isAbsolute(relReal)) {
        throw new Error(
          `writeStarterBundle refused symlinked destination "${relPath}" for ${label}: target resolves outside "${realRoot}".`,
        );
      }
    }
  }

  return absDest;
}

export function writeStarterBundle(
  targetDir: string,
  bundle: StarterBundle,
  options: WriteStarterBundleOptions = {},
): string[] {
  const absRoot = path.resolve(targetDir);
  const realRoot = fs.existsSync(absRoot) ? fs.realpathSync(absRoot) : absRoot;

  // Validate all destination paths (including realpath symlink checks) BEFORE any writes
  const configAbs = resolveContainedDestination(
    absRoot,
    realRoot,
    bundle.truecanvasConfigPath,
    'truecanvasConfigPath',
  );
  const canvasAbs = resolveContainedDestination(
    absRoot,
    realRoot,
    bundle.starterCanvasPath,
    'starterCanvasPath',
  );
  const gitignoreAbs = resolveContainedDestination(
    absRoot,
    realRoot,
    bundle.gitignorePath,
    'gitignorePath',
  );

  // Preflight overwrite protection before modifying any file
  if (!options.overwrite) {
    if (fs.existsSync(configAbs)) {
      const current = fs.readFileSync(configAbs, 'utf8');
      if (current !== bundle.truecanvasConfigJson) {
        throw new Error(
          `Refusing to overwrite existing "${bundle.truecanvasConfigPath}" with different content. Pass { overwrite: true } to replace it.`,
        );
      }
    }
    if (fs.existsSync(canvasAbs)) {
      const current = fs.readFileSync(canvasAbs, 'utf8');
      if (current !== bundle.starterCanvasContent) {
        throw new Error(
          `Refusing to overwrite existing "${bundle.starterCanvasPath}" with different content. Pass { overwrite: true } to replace it.`,
        );
      }
    }
  }

  const written: string[] = [];

  fs.mkdirSync(path.dirname(configAbs), { recursive: true });
  fs.writeFileSync(configAbs, bundle.truecanvasConfigJson, 'utf8');
  written.push(bundle.truecanvasConfigPath);

  fs.mkdirSync(path.dirname(canvasAbs), { recursive: true });
  fs.writeFileSync(canvasAbs, bundle.starterCanvasContent, 'utf8');
  written.push(bundle.starterCanvasPath);

  const existing = fs.existsSync(gitignoreAbs) ? fs.readFileSync(gitignoreAbs, 'utf8') : '';
  if (!existing.split(/\r?\n/).includes(bundle.gitignorePattern)) {
    const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
    fs.writeFileSync(gitignoreAbs, `${existing}${prefix}${bundle.gitignoreEntry}`, 'utf8');
    written.push(bundle.gitignorePath);
  }

  return written;
}
