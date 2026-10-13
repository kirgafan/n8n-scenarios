import { randomUUID } from 'node:crypto';

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const legacyTriggers = new Set(['webhook', 'cron', 'interval', 'start', 'emailReadImap']);

export function findTrigger(workflow) {
  if (!Array.isArray(workflow?.nodes)) throw new Error('Expected a workflow export with a nodes array');
  const triggers = workflow.nodes.filter(node => {
    if (node?.disabled || typeof node?.type !== 'string') return false;
    return /trigger$/i.test(node.type) ||
      (node.type.startsWith('n8n-nodes-base.') && legacyTriggers.has(node.type.slice('n8n-nodes-base.'.length)));
  });
  if (triggers.length !== 1) {
    const names = triggers.map(node => node.name).join(', ');
    throw new Error(`Expected one enabled trigger, found ${triggers.length}${names ? ' (' + names + ')' : ''}`);
  }
  return triggers[0];
}

function fixtureNode(original, items) {
  if (original.disabled) {
    throw new Error(`Cannot mock disabled node "${original.name}". Remove the mock to keep its n8n bypass behavior`);
  }
  if (!Array.isArray(items) || items.some(item => !record(item) || !record(item.json))) {
    throw new Error(`Fixture for "${original.name}" must be an array of items with a json object`);
  }
  // Parse serialized JSON at execution time: names like __proto__ and quotes stay literal data.
  const jsCode = `return JSON.parse(${JSON.stringify(JSON.stringify(items))});`;
  return {
    id: original.id ?? randomUUID(),
    name: original.name,
    position: original.position ?? [0, 0],
    type: 'n8n-nodes-base.code',
    typeVersion: 2,
    parameters: { mode: 'runOnceForAllItems', jsCode },
  };
}

function connectionEdges(connections, nodeNames) {
  if (!record(connections)) throw new Error('Expected a workflow connections object');
  const edges = [];
  for (const [source, ports] of Object.entries(connections)) {
    if (!nodeNames.has(source)) throw new Error(`Unknown connection source "${source}"`);
    if (!record(ports)) throw new Error(`Invalid connections from "${source}"`);
    for (const [type, branches] of Object.entries(ports)) {
      if (type !== 'main' && !type.startsWith('ai_')) {
        throw new Error(`Unsupported connection type "${type}" on "${source}"`);
      }
      if (!Array.isArray(branches)) throw new Error(`Invalid ${type} outputs on "${source}"`);
      for (const [output, branch] of branches.entries()) {
        if (branch === null) continue; // n8n can export an unwired branch as null.
        if (!Array.isArray(branch)) throw new Error(`Invalid output ${output} on "${source}"`);
        for (const target of branch) {
          if (!record(target) || !nodeNames.has(target.node)) {
            throw new Error(`Unknown connection target "${target?.node}" from "${source}"`);
          }
          if (target.type !== type || !Number.isInteger(target.index) || target.index < 0) {
            throw new Error(`Invalid ${type} connection from "${source}" to "${target.node}"`);
          }
          edges.push({ source, type, output, target: target.node, input: target.index });
        }
      }
    }
  }
  return edges;
}

function aiBoundary(edges) {
  const providers = new Set();
  const upstream = new Map();
  for (const { source, target, type } of edges) {
    if (!type.startsWith('ai_')) continue;
    providers.add(source);
    if (!upstream.has(target)) upstream.set(target, []);
    upstream.get(target).push(source);
  }
  const consumers = new Set([...upstream.keys()].filter(name => !providers.has(name)));
  // A disconnected provider cycle has no consuming node to replace or bypass.
  const reached = new Set(consumers);
  for (const consumer of reached) {
    for (const provider of upstream.get(consumer) ?? []) reached.add(provider);
  }
  for (const name of providers) {
    if (!reached.has(name)) throw new Error(`AI provider "${name}" has no path to a mocked agent or chain`);
  }
  return { consumers, providers };
}

function inspectGraph(workflow) {
  const trigger = findTrigger(workflow);
  const nodesByName = new Map();
  for (const node of workflow.nodes) {
    if (typeof node?.name !== 'string' || !node.name.trim()) throw new Error('Workflow has an unnamed node');
    if (nodesByName.has(node.name)) throw new Error(`Duplicate node name "${node.name}"`);
    nodesByName.set(node.name, node);
  }
  const edges = connectionEdges(workflow.connections, nodesByName);
  const { consumers, providers } = aiBoundary(edges);
  const unsupportedPorts = new Map();
  for (const { source, type, output, target, input } of edges) {
    if (type !== 'main') continue;
    if (providers.has(source) || providers.has(target)) {
      throw new Error(`Cannot detach an AI provider used by main connection "${source}" → "${target}"`);
    }
    if (output !== 0) unsupportedPorts.set(source, `main output ${output}`);
    if (input !== 0) unsupportedPorts.set(target, `main input ${input}`);
  }
  for (const name of [trigger.name, ...consumers]) {
    if (!nodesByName.get(name).disabled && unsupportedPorts.has(name)) unsupportedPort(name, unsupportedPorts);
  }
  return { trigger, nodesByName, consumers, providers, unsupportedPorts };
}

function unsupportedPort(name, ports) {
  throw new Error(`Cannot replace "${name}" with a single-port fixture: ${ports.get(name)} is connected`);
}

export function draftMocks(workflow) {
  const { trigger, consumers, providers, unsupportedPorts } = inspectGraph(workflow);
  const fixtures = [];
  for (const node of workflow.nodes) {
    if (node === trigger || node.disabled || providers.has(node.name) || unsupportedPorts.has(node.name)) continue;
    if (consumers.has(node.name) || node.type === 'n8n-nodes-base.httpRequest' ||
        node.type === '@n8n/n8n-nodes-langchain.agent' || Object.keys(node.credentials ?? {}).length) {
      fixtures.push([node.name, [{ json: {} }]]);
    }
  }
  return Object.fromEntries(fixtures);
}

export function transformWorkflow(workflow, scenario) {
  const copy = structuredClone(workflow);
  const { trigger, nodesByName, consumers, providers, unsupportedPorts } = inspectGraph(copy);
  const { trigger: items, mocks = {} } = scenario;
  if (!record(mocks)) throw new Error('mocks must be an object keyed by node name');
  for (const name of Object.keys(mocks)) {
    if (!nodesByName.has(name)) throw new Error(`Unknown mock node "${name}"`);
    if (name === trigger.name) throw new Error(`Set trigger items in "trigger" instead of mocking "${name}"`);
    if (providers.has(name)) throw new Error(`"${name}" is an AI provider. Mock the whole consuming agent or chain`);
    if (unsupportedPorts.has(name)) unsupportedPort(name, unsupportedPorts);
  }
  for (const name of consumers) {
    if (name !== trigger.name && !nodesByName.get(name).disabled && !Object.hasOwn(mocks, name)) {
      throw new Error(`Mock the whole AI node "${name}" to replace its providers`);
    }
  }

  let startName = 'Scenario Manual Trigger';
  for (let suffix = 2; nodesByName.has(startName); suffix++) startName = `Scenario Manual Trigger ${suffix}`;
  const [x, y] = trigger.position ?? [0, 0];
  const start = {
    id: randomUUID(), name: startName, type: 'n8n-nodes-base.manualTrigger', typeVersion: 1,
    parameters: {}, position: [x - 240, y],
  };
  const nodes = [start, ...copy.nodes.filter(node => !providers.has(node.name)).map(node => {
    if (node === trigger) return fixtureNode(node, items);
    if (Object.hasOwn(mocks, node.name)) return fixtureNode(node, mocks[node.name]);
    return node;
  })];
  for (const name of providers) delete copy.connections[name];
  copy.connections[startName] = { main: [[{ node: trigger.name, type: 'main', index: 0 }]] };
  // Import the tested graph alone. Published versions, folders, sharing and
  // other instance relations belong to the database the export came from.
  return {
    id: copy.id,
    name: copy.name || 'Scenario workflow',
    active: false,
    nodes,
    connections: copy.connections,
    settings: copy.settings ?? {},
  };
}
