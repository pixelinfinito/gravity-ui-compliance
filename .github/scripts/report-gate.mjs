import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';

const [directory, ...reports] = process.argv.slice(2);
const escapeData = (value) =>
  String(value).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
const escapeProperty = (value) => escapeData(value).replaceAll(':', '%3A').replaceAll(',', '%2C');
const escapeTable = (value) =>
  String(value)
    .replace(/[&<>`|\\*_[\]]/g, (character) => `&#${character.charCodeAt(0)};`)
    .replace(/\r?\n|\r/g, ' ');

let failed = false;
const failures = [];
const violations = [];
for (let i = 0; i < reports.length; i += 2) {
  const [command, status] = reports.slice(i, i + 2);
  failed ||= status !== '0';
  try {
    const report = JSON.parse(readFileSync(path.join(directory, `${command}.json`), 'utf8'));
    if (!Array.isArray(report.violations) || typeof report.ok !== 'boolean') {
      throw new Error('Missing report fields');
    }
    failed ||= !report.ok;
    violations.push(...report.violations);
  } catch {
    failed = true;
    const stderr = readFileSync(path.join(directory, `${command}.stderr`), 'utf8').trim();
    const message = `gravity-ui-lint ${command} produced no valid JSON report (exit ${status}). ${stderr}`;
    console.log(`::error::${escapeData(message.trim())}`);
    failures.push(command);
  }
}

const gateCount = violations.filter(({ severity }) => severity === 'error').length;
const summary = [
  '### Gravity UI compliance',
  '',
  `Violations: **${violations.length}** (${gateCount} gate, ${violations.length - gateCount} warning)`,
  '',
  '| Severity | Rule | File | Line | Message |',
  '| --- | --- | --- | ---: | --- |',
];

for (const { severity, ruleId, file, line, column, message } of violations) {
  const annotation = severity === 'error' ? 'error' : 'warning';
  const annotationFile = /^<.+>$/.test(file)
    ? file
    : path.relative(process.env.GITHUB_WORKSPACE, path.resolve(file)).split(path.sep).join('/');
  const location = `file=${escapeProperty(annotationFile)},line=${Number(line) || 1},col=${Number(column) || 1}`;
  console.log(
    `::${annotation} ${location},title=${escapeProperty(ruleId)}::${escapeData(message)}`,
  );
  summary.push(
    `| ${[severity, ruleId, annotationFile, line, message].map(escapeTable).join(' | ')} |`,
  );
}
if (failures.length > 0) {
  summary.push('', `No valid JSON report from: ${failures.map(escapeTable).join(', ')}.`);
}

appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join('\n') + '\n');
appendFileSync(process.env.GITHUB_OUTPUT, `gate-violations=${gateCount}\n`);
if (failed || gateCount > 0) process.exitCode = 1;
