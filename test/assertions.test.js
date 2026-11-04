import test from 'node:test';
import assert from 'node:assert/strict';
import { basename, dirname, join } from 'node:path';
import { evaluate, validateExpect } from '../src/assertions.js';
import { render, renderScenario, renderSummary, singleLine } from '../src/report.js';

const item = value => ({ json: { values: [value] } });
const runs = {
  Split: [
    { data: { main: [[item('de')], null, [item('de')]] } },
    { data: { main: [[item('en')]] } },
  ],
  Empty: [{ data: { main: [[]] } }],
};

test('fields compare every item across output ports and repeated runs', () => {
  const rule = { count: 3, fields: { 'json.values.0': 'de' } };
  const result = evaluate({ output: { Split: rule } }, runs);
  assert.deepEqual(result, [{
    assertion: 'output.fields', node: 'Split', item: 2, path: 'json.values.0', expected: 'de', actual: 'en',
  }]);
  assert.deepEqual(evaluate({ output: { Split: { count: 2 } } }, runs),
    [{ assertion: 'output.count', node: 'Split', expected: 2, actual: 3 }]);
});

test('zero items, skipped nodes and missing fields have different outcomes', () => {
  assert.deepEqual(evaluate({ ran: ['Empty'], notRan: ['Skipped'], output: { Empty: { count: 0 } } }, runs), []);
  const results = evaluate({
    ran: ['Skipped'], notRan: ['Empty'], output: {
      Skipped: { count: 0 }, Empty: { fields: { 'json.key': null } },
      Split: { fields: { 'json.absent': null } },
    },
  }, runs);
  assert.deepEqual(results.map(row => row.assertion), [
    'ran', 'notRan', 'output.nodeRan', 'output.fields', 'output.fields', 'output.fields', 'output.fields',
  ]);
  assert.equal(results[3].reason, 'no items');
  assert.equal(results[4].reason, 'missing field');
});

test('bad configuration cannot pass as an empty set of assertions', () => {
  const names = new Set(['A']);
  for (const expect of [
    {}, { notRan: ['Typo'] }, { outpt: {} }, { ran: 'A' }, { output: null },
    { output: { A: { count: -1 } } }, { output: { A: { fields: {} } } },
  ]) assert.throws(() => validateExpect(expect, names));
});

test('a skipped node cannot also be required to run or emit output', () => {
  for (const required of [{ ran: ['A'] }, { output: { A: { count: 0 } } }]) {
    assert.throws(() => validateExpect({ ...required, notRan: ['A'] }, new Set(['A'])), /Conflicting.*A/);
  }
});

test('field equality respects JSON types and object contents, including a literal dot', () => {
  const json = { 'with.dot': null, nested: [true, 0] };
  const runs = { A: [{ data: { main: [[{ json }]] } }] };
  const expected = { nested: [true, 0], 'with.dot': null };
  assert.deepEqual(evaluate({ output: { A: { fields: { json: expected } } } }, runs), []);
  assert.deepEqual(evaluate({ output: { A: { fields: {
    'json.nested.0': 'true', 'json.nested.length': 2,
  } } } }, runs).map(({ actual, expected, reason }) => ({ actual, expected, reason })), [
    { actual: true, expected: 'true', reason: undefined },
    { actual: null, expected: 2, reason: 'missing field' },
  ]);
});

test('GitHub annotations escape filenames and multiline assertion text', () => {
  const report = { passed: 0, failed: 1, scenarios: [{
    name: 'with % and\nnewline', passed: false, failures: [
      { node: 'Split', assertion: 'ran', expected: true, actual: false },
    ],
  }] };
  const file = join(process.env.GITHUB_WORKSPACE || process.cwd(), 'a,b.json');
  const output = render(report, 'github', file);
  assert.match(output, /::error file=a%2Cb.json::with %25 and%0Anewline/);
  assert.match(output, /expected ran, actual skipped/);
  assert.deepEqual(JSON.parse(render(report, 'json', 'case.json')), report);
});

test('annotations use repository-relative paths when the CLI runs in a package subdirectory', t => {
  const original = process.env.GITHUB_WORKSPACE;
  t.after(() => {
    if (original === undefined) delete process.env.GITHUB_WORKSPACE;
    else process.env.GITHUB_WORKSPACE = original;
  });
  process.env.GITHUB_WORKSPACE = dirname(process.cwd());
  const report = { passed: 0, failed: 0, scenarios: [], error: 'Invalid JSON\r\nnear line 5' };
  const file = 'suites/50%,.json';
  assert.equal(renderSummary(report, 'github', file), [
    'ERROR  Invalid JSON\\r\\nnear line 5',
    `::error file=${basename(process.cwd())}/suites/50%25%2C.json::Invalid JSON%0D%0Anear line 5`,
  ].join('\n'));
});

test('setup errors without a suite file still produce a GitHub annotation', () => {
  const report = { passed: 0, failed: 0, scenarios: [], error: 'Missing suite file' };
  assert.equal(render(report, 'github'), 'ERROR  Missing suite file\n::error::Missing suite file');
});

test('human output can stream individual outcomes and summarize a partial run', () => {
  const good = { name: 'good', passed: true, failures: [] };
  const bad = { name: 'bad', passed: false, error: 'Check labels: unknown node', failures: [] };
  const report = { passed: 1, failed: 1, scenarios: [good, bad], error: 'Interrupted' };
  for (const format of ['terminal', 'github']) {
    const file = 'demo.json';
    const output = [renderScenario(good, format, file), renderScenario(bad, format, file), renderSummary(report, format, file)].join('\n');
    assert.equal(render(report, format, file), output);
    assert.match(output, /^PASS  good\nFAIL  bad\n  Check labels: unknown node/);
    assert.match(output, /1 passed, 1 failed$/);
  }
  assert.equal(singleLine('one\ntwo\t·\u2028three'), 'one\\ntwo\\t·\\u2028three');
});
