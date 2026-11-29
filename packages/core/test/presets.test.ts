import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ESLint } from 'eslint';
import stylelint from 'stylelint';
import { describe, expect, it } from 'vitest';
import createEslintConfig from '../src/eslint/index.js';
import createStylelintConfig from '../src/stylelint/index.js';

describe('preset integration (Task 3.5)', () => {
  it('loads /eslint and /stylelint presets strictly from a policy file, with automatic JSX runtime and jsx-a11y', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guc-presets-'));
    try {
      fs.writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify({ name: 'preset-consumer', private: true }),
      );
      fs.writeFileSync(
        path.join(root, 'package-lock.json'),
        JSON.stringify({ name: 'preset-consumer', lockfileVersion: 3 }),
      );
      const uiSrc = path.join(root, 'packages/ui/src');
      fs.mkdirSync(uiSrc, { recursive: true });
      fs.writeFileSync(
        path.join(uiSrc, 'index.ts'),
        `export const Button = () => null;\n`,
      );

      const policyPath = path.join(root, 'policy.json');
      fs.writeFileSync(
        policyPath,
        JSON.stringify(
          {
            schemaVersion: 1,
            designSystem: { package: '@example/ui', path: 'packages/ui' },
            gravityAllowlist: { '@gravity-ui/uikit': '7.51.1' },
            sources: { include: ['apps/**/*.{ts,tsx,css}'] },
            forbiddenIntrinsicElements: [{ selector: 'button', replacement: 'Button' }],
            forbiddenIntrinsicProps: ['on*'],
            forbiddenClassPrefixes: ['.g-'],
            allowedThemeRoots: ['.g-root_theme_dark'],
            forbiddenColorLiterals: ['hex'],
          },
          null,
          2,
        ),
      );

      const eslintConfig = createEslintConfig({ policyPath, cwd: root });
      const eslint = new ESLint({
        cwd: root,
        overrideConfigFile: true,
        overrideConfig: eslintConfig,
      });

      // Automatic JSX runtime: NO `import React` needed; catches jsx-a11y/alt-text AND raw <button>
      const [res] = await eslint.lintText(
        `export function View() {
  return (
    <div>
      <img src="/logo.png" />
      <button type="button">Go</button>
    </div>
  );
}
`,
        { filePath: path.join(root, 'apps/web/src/View.tsx') },
      );

      const ruleIds = (res?.messages ?? []).map((m) => m.ruleId);
      expect(ruleIds).not.toContain('react/react-in-jsx-scope');
      expect(ruleIds).toContain('jsx-a11y/alt-text');
      expect(ruleIds).toContain('gravity-compliance/no-forbidden-intrinsic-elements');

      // Stylelint preset reads policy file cleanly and only flags configured color literal kinds (hex only, not named)
      const stylelintConfig = createStylelintConfig({ policyPath, cwd: root });
      const sl = await stylelint.lint({
        code: `.card { color: #123456; background: red; }\n.g-button { padding: 4px; }\n`,
        codeFilename: path.join(root, 'apps/web/src/view.css'),
        config: stylelintConfig,
        ignoreDisables: true,
      });
      const slWarnings = sl.results[0]?.warnings ?? [];
      expect(slWarnings.some((w) => w.rule === 'gravity-compliance/no-hardcoded-colors' && w.text.includes('#123456'))).toBe(true);
      expect(slWarnings.some((w) => w.text.includes('red'))).toBe(false);
      expect(slWarnings.some((w) => w.rule === 'gravity-compliance/no-unsafe-overrides')).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
