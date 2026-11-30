import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, resolve } from 'node:path';
import { checkKeys, evaluate, validateExpect } from './assertions.js';
import { draftMocks, findTrigger, transformWorkflow } from './transform.js';
import { runWorkflow } from './runner.js';

async function readJson(path, kind) {
  let contents;
  try {
    contents = await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`${kind} file not found: ${path}`);
    if (error.code === 'EISDIR') throw new Error(`Expected a ${kind.toLowerCase()} JSON file, got a directory: ${path}`);
    throw error;
  }
  try {
    return JSON.parse(contents.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`Invalid JSON in ${path}: ${error.message}`);
  }
}

async function readWorkflow(path) {
  let workflow = await readJson(path, 'Workflow');
  if (Array.isArray(workflow?.scenarios)) throw new Error(`Expected a workflow export. To run this suite, use n8n-scenarios run "${path}"`);
  if (Array.isArray(workflow)) {
    if (workflow.length !== 1) throw new Error('Expected an export of exactly one workflow');
    [workflow] = workflow;
  }
  if (!Array.isArray(workflow?.nodes)) throw new Error(`Workflow export must contain a nodes array: ${path}`);
  for (const [index, node] of workflow.nodes.entries()) {
    if (typeof node?.name !== 'string' || !node.name.trim() || typeof node.type !== 'string' || !node.type.trim()) {
      throw new Error(`Workflow node #${index + 1} must have a name and type: ${path}`);
    }
  }
  return workflow;
}

export async function initSuite(path) {
  if (extname(path).toLowerCase() !== '.json') throw new Error('Expected a workflow .json file');
  const workflow = await readWorkflow(path);
  const trigger = findTrigger(workflow);
  const draft = {
    workflow: basename(path),
    scenarios: [{
      name: 'first scenario',
      trigger: [{ json: {} }],
      mocks: draftMocks(workflow),
      expect: { ran: [trigger.name] },
    }],
  };
  const target = path.slice(0, -5) + '.scenarios.json';
  try {
    await writeFile(target, JSON.stringify(draft, null, 2) + '\n', { flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Scenario file already exists: ${target}`);
    throw error;
  }
  return target;
}

export async function runSuite(path, execute = runWorkflow, { scenarioName, signal, onStart, onResult } = {}) {
  const suite = await readJson(path, 'Scenario');
  if (Array.isArray(suite?.nodes) || (Array.isArray(suite) && Array.isArray(suite[0]?.nodes))) {
    throw new Error(`Expected a scenarios file. Create one with n8n-scenarios init "${path}", or pass its existing .scenarios.json file.`);
  }
  checkKeys(suite, ['workflow', 'scenarios'], 'suite');
  if (typeof suite.workflow !== 'string' || !suite.workflow.trim()) throw new Error('Missing workflow filename');
  if (!Array.isArray(suite.scenarios) || !suite.scenarios.length) throw new Error('Expected a nonempty scenarios array');
  let cases = suite.scenarios.map((scenario, index) => ({ scenario, index }));
  if (scenarioName !== undefined) {
    cases = cases.filter(({ scenario }) => scenario?.name === scenarioName);
    if (cases.length === 0) {
      const names = suite.scenarios.filter(s => typeof s?.name === 'string').map(s => JSON.stringify(s.name));
      throw new Error(`Unknown scenario ${JSON.stringify(scenarioName)}. Available: ${names.join(', ') || '(none named)'}`);
    }
    if (cases.length > 1) throw new Error(`Duplicate scenario name: ${scenarioName}`);
  }
  const workflow = await readWorkflow(resolve(dirname(path), suite.workflow));
  const nodeNames = new Set(workflow.nodes.map(node => node.name));
  const seen = new Set();
  const scenarios = [];
  for (const { index, scenario } of cases) {
    if (signal?.aborted) break;
    const name = typeof scenario?.name === 'string' && scenario.name.trim() ? scenario.name : null;
    const result = { name: name ?? `Scenario #${index + 1}`, passed: false, failures: [] };
    onStart?.(result.name, scenarios.length + 1, cases.length);
    try {
      checkKeys(scenario, ['name', 'trigger', 'mocks', 'expect'], 'scenario');
      if (!name) throw new Error('Scenario needs a nonempty name');
      if (seen.has(name)) throw new Error(`Duplicate scenario name: ${name}`);
      seen.add(name);
      validateExpect(scenario.expect, nodeNames);
      const transformed = transformWorkflow(workflow, scenario);
      signal?.throwIfAborted();
      result.failures = evaluate(scenario.expect, await execute(transformed, { signal }));
      result.passed = result.failures.length === 0;
    } catch (error) {
      result.error = error.message;
    }
    if (signal?.aborted) break;
    scenarios.push(result);
    onResult?.(result);
  }
  const passed = scenarios.filter(scenario => scenario.passed).length;
  const report = { workflow: suite.workflow, passed, failed: scenarios.length - passed, scenarios };
  if (signal?.aborted) report.error = signal.reason?.message || 'Run interrupted';
  return report;
}
