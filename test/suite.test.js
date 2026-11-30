import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import { runSuite } from '../src/suite.js';

const cli = fileURLToPath(new URL('../bin/n8n-scenarios.js', import.meta.url));

test('init writes a sibling once, and run continues after a broken scenario', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'scenario suite-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const workflow = { nodes: [{ name: 'Start', type: 'n8n-nodes-base.manualTrigger' }], connections: {} };
  await writeFile(join(dir, 'work.json'), JSON.stringify([workflow]));
  const init = () => execFileSync(process.execPath, [cli, 'init', 'work.json'], {
    cwd: dir, encoding: 'utf8', stdio: 'pipe',
  });
  assert.match(init(), /work.scenarios.json/);
  const path = join(dir, 'work.scenarios.json');
  const suite = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(suite.workflow, 'work.json');
  const [valid] = suite.scenarios;
  suite.scenarios = [
    { ...valid, name: 'typo', expect: { notRan: ['Strat'] } },
    { ...valid, name: 'engine error' }, valid,
  ];
  const contents = JSON.stringify(suite);
  await writeFile(path, contents);
  assert.throws(init, /already exists/);
  assert.equal(await readFile(path, 'utf8'), contents);
  let executions = 0;
  const report = await runSuite(path, async transformed => {
    if (++executions === 1) throw new Error('example execution error');
    assert.equal(transformed.nodes.find(node => node.name === 'Start').type, 'n8n-nodes-base.code');
    return { Start: [{ data: { main: [[{ json: {} }]] } }] };
  });
  assert.equal(executions, 2);
  assert.deepEqual([report.passed, report.failed], [1, 2]);
  assert.match(report.scenarios[0].error, /Strat/);
  assert.match(report.scenarios[1].error, /execution error/);
  assert.equal(report.scenarios[2].passed, true);
});

test('CLI returns parseable JSON and a failing exit code when suite is missing', () => {
  assert.throws(() => execFileSync(process.execPath, [cli, 'run', 'missing-test-file', '--format', 'json'],
    { stdio: 'pipe', encoding: 'utf8' }), error => {
    assert.equal(error.status, 1);
    assert.match(JSON.parse(error.stdout).error, /missing-test-file/);
    return true;
  });
});

test('selection runs only the exact case and reports available names on a typo', async () => {
  const demo = fileURLToPath(new URL('../workflows/02-process-message.scenarios.json', import.meta.url));
  const name = 'classifier returns zero items';
  const suite = JSON.parse(await readFile(demo, 'utf8'));
  const work = suite.scenarios.find(s => s.name === name);
  let executions = 0;
  const starts = [];
  const completed = [];
  const execute = async () => {
    executions++;
    return Object.fromEntries(work.expect.ran.map(node => [node, [{ data: { main: [[]] } }]]));
  };
  const report = await runSuite(demo, execute, {
    scenarioName: name,
    onStart: (...args) => starts.push(args),
    onResult: result => completed.push(result),
  });
  assert.deepEqual(starts, [[name, 1, 1]]);
  assert.deepEqual(report.scenarios, completed);
  assert.equal(report.passed, 1);
  await assert.rejects(runSuite(demo, execute, { scenarioName: 'missing' }), /Unknown scenario "missing".*zero items/);
  assert.equal(executions, 1);
});

test('an interruption preserves completed results and skips remaining cases', async () => {
  const demo = fileURLToPath(new URL('../workflows/02-process-message.scenarios.json', import.meta.url));
  const stop = new AbortController();
  let executions = 0;
  const execute = async (workflow, { signal }) => {
    assert.equal(signal, stop.signal);
    if (++executions === 2) stop.abort(new Error('Run interrupted (SIGINT)'));
    signal.throwIfAborted();
    throw new Error('first case deliberately failed');
  };
  const report = await runSuite(demo, execute, { signal: stop.signal });
  assert.equal(executions, 2);
  assert.equal(report.error, 'Run interrupted (SIGINT)');
  assert.equal(report.failed, 1);
  assert.equal(report.scenarios.length, 1);
  assert.equal(report.scenarios[0].error, 'first case deliberately failed');
});

test('wrong input and missing file arguments explain the fix in machine-readable formats', () => {
  const workflow = fileURLToPath(new URL('../workflows/02-process-message.json', import.meta.url));
  const run = (...args) => execFileSync(process.execPath, [cli, 'run', ...args], { stdio: 'pipe', encoding: 'utf8' });
  assert.throws(() => run(workflow, '-f', 'json'), error =>
    error.status === 1 && JSON.parse(error.stdout).error.includes('n8n-scenarios init'));
  assert.throws(() => run('-f', 'github'), error =>
    error.status === 1 && error.stdout.includes('::error::run expects one scenarios file'));
});
