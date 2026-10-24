import { isDeepStrictEqual } from 'node:util';

export function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function checkKeys(value, allowed, label) {
  if (!isObject(value)) throw new Error(`${label} must be an object`);
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(`Unknown key in ${label}: ${key}`);
  }
}

export function validateExpect(expect, nodeNames) {
  checkKeys(expect, ['ran', 'notRan', 'output'], 'expect');
  const checkName = name => {
    if (!nodeNames.has(name)) throw new Error(`Unknown node in expect: ${JSON.stringify(name)}`);
  };
  let checks = 0;
  for (const key of ['ran', 'notRan']) {
    if (!Object.hasOwn(expect, key)) continue;
    if (!Array.isArray(expect[key])) throw new Error(`expect.${key} must be an array of node names`);
    expect[key].forEach(checkName);
    checks += expect[key].length;
  }
  if (Object.hasOwn(expect, 'output')) {
    if (!isObject(expect.output)) throw new Error('expect.output must be an object keyed by node name');
    for (const [name, rule] of Object.entries(expect.output)) {
      checkName(name);
      checkKeys(rule, ['count', 'fields'], `expect.output[${JSON.stringify(name)}]`);
      const hasCount = Object.hasOwn(rule, 'count');
      if (hasCount && !(Number.isSafeInteger(rule.count) && rule.count >= 0)) {
        throw new Error(`Expected a nonnegative integer count for ${name}`);
      }
      if (Object.hasOwn(rule, 'fields')) {
        if (!isObject(rule.fields)) throw new Error(`Expected fields object for ${name}`);
        if (Object.keys(rule.fields).some(path => path.split('.').includes(''))) {
          throw new Error(`Empty field path or segment for ${name}`);
        }
      }
      if (!hasCount && !Object.keys(rule.fields ?? {}).length) {
        throw new Error(`Specify count or fields for ${name}`);
      }
      checks++;
    }
  }
  const skipped = new Set(expect.notRan);
  for (const name of [...(expect.ran ?? []), ...Object.keys(expect.output ?? {})]) {
    if (skipped.has(name)) throw new Error(`Conflicting expectations: "${name}" must both run and be skipped`);
  }
  if (!checks) throw new Error('Specify at least one expectation');
}

function fieldValue(item, path) {
  let value = item;
  for (const key of path.split('.')) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
    // Array length is a JavaScript property, not a field in the JSON output.
    if (Array.isArray(value) && key === 'length') return undefined;
    value = value[key];
  }
  return value;
}

export function evaluate(expect, runData) {
  const failures = [];
  const ran = name => Object.hasOwn(runData, name) && runData[name].length > 0;
  for (const key of ['ran', 'notRan']) {
    const expected = key === 'ran';
    for (const node of expect[key] ?? []) {
      const actual = ran(node);
      if (actual !== expected) failures.push({ assertion: key, node, expected, actual });
    }
  }
  for (const [node, rule] of Object.entries(expect.output ?? {})) {
    if (!ran(node)) {
      failures.push({ assertion: 'output.nodeRan', node, expected: true, actual: false });
      continue;
    }
    const items = runData[node].flatMap(run => (run.data?.main ?? []).flatMap(port => port ?? []));
    if (rule.count !== undefined && rule.count !== items.length) {
      failures.push({ assertion: 'output.count', node, expected: rule.count, actual: items.length });
    }
    for (const [path, expected] of Object.entries(rule.fields ?? {})) {
      if (!items.length) {
        failures.push({ assertion: 'output.fields', node, path, expected, actual: null, reason: 'no items' });
      }
      items.forEach((item, index) => {
        const value = fieldValue(item, path);
        if (!isDeepStrictEqual(value, expected)) {
          const failure = { assertion: 'output.fields', node, item: index, path, expected, actual: value ?? null };
          if (value === undefined) failure.reason = 'missing field';
          failures.push(failure);
        }
      });
    }
  }
  return failures;
}
