import { relative, resolve, sep } from 'node:path';

function describe(failure) {
  if (['ran', 'notRan', 'output.nodeRan'].includes(failure.assertion)) {
    const status = ran => ran ? 'ran' : 'skipped';
    return `${failure.assertion} · ${failure.node} - expected ${status(failure.expected)}, actual ${status(failure.actual)}`;
  }
  let location = failure.node;
  if (failure.item !== undefined) location += ` [item ${failure.item}]`;
  if (failure.path) location += ` ${failure.path}`;
  const actual = failure.reason ?? JSON.stringify(failure.actual);
  return `${failure.assertion} · ${location} - expected ${JSON.stringify(failure.expected)}, actual ${actual}`;
}

export function singleLine(text) {
  return text.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, char => {
    const escaped = JSON.stringify(char).slice(1, -1);
    return escaped === char ? '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0') : escaped;
  });
}

function annotation(file, message) {
  const escape = value => value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
  if (!file) return `::error::${escape(message)}`;
  const source = relative(process.env.GITHUB_WORKSPACE || process.cwd(), resolve(file)).split(sep).join('/');
  const property = escape(source).replaceAll(':', '%3A').replaceAll(',', '%2C');
  return `::error file=${property}::${escape(message)}`;
}

export function renderScenario(scenario, format, file) {
  const lines = [`${scenario.passed ? 'PASS' : 'FAIL'}  ${singleLine(scenario.name)}`];
  const details = scenario.error ? [scenario.error] : scenario.failures.map(describe);
  for (const detail of details) {
    lines.push(`  ${singleLine(detail)}`);
    if (format === 'github') lines.push(annotation(file, `${scenario.name}: ${detail}`));
  }
  return lines.join('\n');
}

export function renderSummary(report, format, file) {
  const lines = [];
  if (report.error) {
    lines.push(`ERROR  ${singleLine(report.error)}`);
    if (format === 'github') lines.push(annotation(file, report.error));
  }
  if (!report.error || report.scenarios.length > 0) lines.push(`${report.passed} passed, ${report.failed} failed`);
  return lines.join('\n');
}

export function render(report, format, file) {
  if (format === 'json') return JSON.stringify(report, null, 2);
  return [
    ...report.scenarios.map(scenario => renderScenario(scenario, format, file)),
    renderSummary(report, format, file),
  ].join('\n');
}
