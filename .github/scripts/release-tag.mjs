import { appendFileSync, readFileSync } from 'node:fs';
import semver from 'semver';

const readManifest = (directory) =>
  JSON.parse(readFileSync(new URL(`../../packages/${directory}/package.json`, import.meta.url)));
const core = readManifest('core');
const truecanvas = readManifest('truecanvas');

const { DRY_RUN, GITHUB_EVENT_NAME, GITHUB_REF_NAME, GITHUB_REF_TYPE, GITHUB_OUTPUT } = process.env;
if (GITHUB_EVENT_NAME === 'workflow_dispatch' && DRY_RUN !== 'true') {
  throw new Error('Manual runs require dry_run: true. Push a version tag to publish.');
}
if (GITHUB_EVENT_NAME === 'push' && GITHUB_REF_TYPE !== 'tag') {
  throw new Error('Publishing requires a version tag.');
}

const { version } = core;
const expectedTag = `v${version}`;
const tag = GITHUB_REF_TYPE === 'tag' ? GITHUB_REF_NAME : expectedTag;
if (semver.valid(version) !== version || tag !== expectedTag || tag !== `v${truecanvas.version}`) {
  throw new Error(
    `Tag ${tag} must match both package versions (core ${version}, Truecanvas ${truecanvas.version}).`,
  );
}

const peerRange = truecanvas.peerDependencies[core.name];
if (!semver.satisfies(version, peerRange)) {
  throw new Error(`Truecanvas peer range "${peerRange}" does not accept core ${version}.`);
}

console.log(`Validated ${tag} and core peer range "${peerRange}".`);
appendFileSync(GITHUB_OUTPUT, `tag=${tag}\nversion=${version}\n`);
