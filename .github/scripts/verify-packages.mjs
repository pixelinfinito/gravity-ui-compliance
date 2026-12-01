import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const destination = path.resolve(process.argv[2]);
const sandbox = mkdtempSync(path.join(tmpdir(), 'gravity-package-consumer-'));
const project = fileURLToPath(new URL('../../', import.meta.url));
const forbidden = /(?:^|\/)(?:src|tests?|__tests__|spikes|[^/]*\.env(?:[._-][^/]*|rc)?)(?:\/|$)/i;
const allowed = /^(?:dist\/.+|package\.json|README\.md|LICENSE)$/;

function pack(directory) {
  const cwd = path.join(project, 'packages', directory);
  const packArgs = ['pack', '--json', '--ignore-scripts'];
  const runPack = (...flags) => {
    const result = JSON.parse(execFileSync('npm', [...packArgs, ...flags], { cwd }));
    // npm 12 keys the result by package name. Earlier versions use an array.
    const reports = Object.values(result);
    assert.equal(reports.length, 1, `Expected one pack report for ${directory}`);
    return reports[0];
  };
  const report = runPack('--dry-run');
  const files = new Set(report.files.map(({ path: file }) => file));

  for (const file of files) {
    assert(
      allowed.test(file) && !forbidden.test(file),
      `Unexpected file in ${report.name}: ${file}`,
    );
  }

  const manifest = JSON.parse(readFileSync(path.join(cwd, 'package.json')));
  assert.equal(report.name, manifest.name);
  assert.equal(report.version, manifest.version);
  const targets = Object.values(manifest.exports).flatMap((entry) =>
    typeof entry === 'string' ? [entry] : Object.values(entry),
  );
  const templates =
    directory === 'truecanvas'
      ? ['gitignore.snippet', 'starter.canvas.tsx', 'truecanvas.config.json'].map(
          (file) => `dist/templates/truecanvas/${file}`,
        )
      : [];
  const required = [
    'README.md',
    'LICENSE',
    manifest.types,
    ...targets,
    ...Object.values(manifest.bin ?? {}),
    ...templates,
  ];
  for (const file of required) {
    assert(files.has(file.replace(/^\.\//, '')), `Missing file in ${report.name}: ${file}`);
  }

  const packed = runPack('--pack-destination', destination);
  assert.deepEqual(packed.files, report.files);
  assert.equal(packed.unpackedSize, report.unpackedSize);

  console.log(
    `\n### \`${report.name}@${report.version}\`\n\nUnpacked size **${report.unpackedSize.toLocaleString('en-US')} bytes**\n\n\`\`\`text`,
  );
  console.log([...files].sort().join('\n'));
  console.log('\`\`\`');
  return path.join(destination, packed.filename);
}

function smokeTest(directory, tarballs, manifests, extraDependencies = []) {
  const cwd = path.join(sandbox, directory);
  mkdirSync(cwd);
  writeFileSync(path.join(cwd, 'package.json'), '{"private":true}\n');
  execFileSync(
    'npm',
    ['install', '--ignore-scripts', '--no-audit', '--no-fund', ...tarballs, ...extraDependencies],
    { cwd },
  );
  const help = execFileSync('npx', ['--no-install', 'gravity-ui-lint', '--help'], {
    cwd,
    encoding: 'utf8',
  });
  assert.match(help, /Policy-driven Gravity UI compliance gate/);
  if (manifests.length === 2) assert.match(help, /audit-build/);

  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import assert from 'node:assert/strict';
    import { existsSync, readFileSync } from 'node:fs';
    for (const name of process.argv.slice(1)) {
      const manifest = JSON.parse(readFileSync(new URL(import.meta.resolve(name + '/package.json'))));
      for (const [subpath, target] of Object.entries(manifest.exports)) {
        const specifier = name + (subpath === '.' ? '' : subpath.slice(1));
        const resolved = new URL(import.meta.resolve(specifier));
        assert(existsSync(resolved), 'Missing export: ' + specifier);
        if (typeof target !== 'string') await import(specifier);
      }
    }
  `,
      ...manifests,
    ],
    { cwd },
  );
}

try {
  mkdirSync(destination, { recursive: true });
  const core = pack('core');
  const truecanvas = pack('truecanvas');
  const coreName = '@pixelinfinito/gravity-ui-compliance';
  const companionName = '@pixelinfinito/gravity-ui-compliance-truecanvas';
  smokeTest('core', [core], [coreName]);
  smokeTest('truecanvas', [core, truecanvas], [coreName, companionName], ['react@19']);
  console.log('\nBoth isolated installs passed the CLI help and export checks.');
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
