#!/usr/bin/env node
import { formatThreeLineFooter, runCli } from './index.js';

runCli(process.argv.slice(2))
  .then((exitCode) => {
    process.exitCode = exitCode;
  })
  .catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${message}\n`);
    process.stderr.write(
      formatThreeLineFooter({
        errorCount: 1,
        warningCount: 0,
        checkedFileCount: 0,
        primaryViolation: {
          ruleId: 'gravity-compliance/runtime-error',
          file: '<cli>',
          line: 1,
          column: 1,
          message,
          severity: 'error',
          replacement: null,
        },
        commandHint: 'npx gravity-ui-lint --help',
      }),
    );
    process.exitCode = 2;
  });
