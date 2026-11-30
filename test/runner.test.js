import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { readResult, runWorkflow } from '../src/runner.js';

function record(status, finished, resultData) {
  return JSON.stringify({
    level: 'info',
    metadata: { file: 'base-command.js', function: 'log' },
    message: JSON.stringify({ mode: 'cli', status, finished, data: { resultData } }),
  });
}

test('incomplete and malformed executions cannot pass assertions', () => {
  assert.throws(() => readResult(record('waiting', false, { runData: {} }), '', 0), /waiting/);
  assert.throws(() => readResult(record('success', true, {}), '', 0), /runData/);
  assert.throws(() => readResult('{"partial"', '', 0), /Missing n8n CLI execution record/);
  assert.throws(() => readResult(record('success', true, { runData: {} }), 'daemon error', 125),
    /125: daemon error/);
});

test('Docker errors retain the cause when the CLI appends its help hint', () => {
  const stderr = "docker: image pull failed\n\nRun 'docker run --help' for more information";
  assert.throws(() => readResult('', stderr, 125), /125: docker: image pull failed/);
});

test('pre-aborted and invalid deadline runs fail before launching Docker', async () => {
  await assert.rejects(runWorkflow({}, { signal: AbortSignal.abort(new Error('already stopped')) }),
    /already stopped/);
  await assert.rejects(runWorkflow({}, { timeoutSeconds: -1 }), /timeoutSeconds/);
});

function workflow(jsCode) {
  return {
    name: 'Execution contract probe',
    settings: { executionOrder: 'v1' },
    nodes: [
      { id: 'start', name: 'Start', type: 'n8n-nodes-base.manualTrigger',
        typeVersion: 1, parameters: {}, position: [0, 0] },
      { id: 'fixture', name: 'Fixture', type: 'n8n-nodes-base.code',
        typeVersion: 2, parameters: { jsCode }, position: [200, 0] },
    ],
    connections: { Start: { main: [[{ node: 'Fixture', type: 'main', index: 0 }]] } },
    pinData: { Fixture: [{ json: { value: 99 } }] },
  };
}

const docker = { skip: process.env.N8N_SCENARIOS_DOCKER_TEST !== '1' && 'requires Docker opt-in' };

test('pinned CLI returns named node output and ignores editor pinData', docker, async () => {
  const data = await runWorkflow(workflow('return [{ json: { value: 17 } }];'));
  assert.deepEqual(Object.keys(data), ['Start', 'Fixture']);
  assert.deepEqual(data.Fixture[0].data.main[0][0].json, { value: 17 });
});

test('pinned CLI reports node and message for a thrown error', docker, async () => {
  await assert.rejects(runWorkflow(workflow("throw new Error('fixture probe failed');")),
    /Fixture: fixture probe failed/);
});

test('Docker enforces the in-container deadline', docker, async () => {
  await assert.rejects(runWorkflow(workflow('return [];'), { timeoutSeconds: 1 }),
    /container terminated .*deadline 1s/);
});

test('cancelling a live run removes its container', docker, async t => {
  const exec = promisify(execFile);
  const owner = `label=n8n-scenarios.owner-pid=${process.pid}`;
  const list = async flags => (await exec('docker', ['ps', flags, '--filter', owner])).stdout.trim();
  const controller = new AbortController();
  const stopped = runWorkflow(workflow('return [];'), { signal: controller.signal })
    .then(() => null, error => error);
  t.after(async () => {
    controller.abort(new Error('cancel integration probe'));
    await stopped;
  });
  // Poll for registration so cancellation exercises an existing container.
  let container = '';
  const deadline = Date.now() + 120_000;
  while (!container && Date.now() < deadline) {
    container = await list('-q');
    if (!container) await delay(100);
  }
  assert.match(container, /^[0-9a-f]+$/i, 'expected a single live container for this process');
  controller.abort(new Error('cancel integration probe'));
  assert.match((await stopped)?.message ?? '', /cancel integration probe/);
  assert.equal(await list('-aq'), '', 'interrupted run must have been removed before returning');
});
