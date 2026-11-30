export const PACKAGE_NAME = '@pixelinfinito/gravity-ui-compliance-truecanvas';
export const PACKAGE_VERSION = '0.1.0';

// Keep root exports strictly React-free so Node/CLI callers work when optional peer `react`
// is absent. Import React UI components from `/provider` and `/overlay`.
export * from './version/index.js';
export * from './audit/index.js';
export * from './cli/index.js';
export * from './overlay/constants.js';
export * from './starter/index.js';
export * from './watch/index.js';
