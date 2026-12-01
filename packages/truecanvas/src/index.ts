import { createRequire } from 'node:module';

const manifest = createRequire(import.meta.url)('../package.json') as {
  name: string;
  version: string;
};

export const PACKAGE_NAME = manifest.name;
export const PACKAGE_VERSION = manifest.version;

// Keep root exports strictly React-free so Node/CLI callers work when optional peer `react`
// is absent. Import React UI components from `/provider` and `/overlay`.
export * from './version/index.js';
export * from './audit/index.js';
export * from './cli/index.js';
export * from './overlay/constants.js';
export * from './starter/index.js';
export * from './watch/index.js';
