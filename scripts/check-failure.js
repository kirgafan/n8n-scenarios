import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Run one intentionally failing case through the public CLI, including Docker.
const cli = fileURLToPath(new URL('../bin/n8n-scenarios.js', import.meta.url));
const demo = new URL('../workflows/02-process-message.scenarios.json', import.meta.url);
const { workflow, scenarios } = JSON.parse(await readFile(demo, 'utf8'));
const scenario = scenarios.find(({ name }) => name === 'hot lead gets a reply draft');
scenario.expect.output['Prepare CRM row'].fields['json.hot'] = false;

const directory = await mkdtemp(join(tmpdir(), 'n8n scenario failure-'));
try {
  const suite = join(directory, 'mismatch.scenarios.json');
  await copyFile(new URL(workflow, demo), join(directory, workflow));
  await writeFile(suite, JSON.stringify({ workflow, scenarios: [scenario] }));
  const run = spawnSync(process.execPath, [cli, 'run', suite, '--format', 'json'], {
    cwd: directory,
    encoding: 'utf8',
  });
  if (run.error) throw run.error;
  assert.equal(run.status, 1, run.stderr || run.stdout);
  const report = JSON.parse(run.stdout);
  assert.equal(report.passed, 0);
  assert.equal(report.failed, 1);
  assert.equal(report.scenarios.length, 1);
  const [result] = report.scenarios;
  assert.equal(result.name, scenario.name);
  assert.equal(result.passed, false);
  assert.equal(result.failures.length, 1, JSON.stringify(result.failures));
  const [failure] = result.failures;
  assert.equal(failure.assertion, 'output.fields');
  assert.equal(failure.node, 'Prepare CRM row');
  assert.equal(failure.path, 'json.hot');
  assert.equal(failure.expected, false);
  assert.equal(failure.actual, true);
  console.log('Assertion mismatch reported with exit 1 and expected/actual values.');
} finally {
  await rm(directory, { recursive: true, force: true });
}
