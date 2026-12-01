import { copyFileSync, cpSync } from 'node:fs';

copyFileSync(new URL('../LICENSE', import.meta.url), 'LICENSE');

if (process.argv.includes('--truecanvas')) {
  cpSync(new URL('../templates/truecanvas/', import.meta.url), 'dist/templates/truecanvas', {
    recursive: true,
  });
}
