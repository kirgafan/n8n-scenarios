import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftMocks, findTrigger, transformWorkflow } from '../src/transform.js';

const node = (name, type) => ({ id: name, name, type, typeVersion: 1, parameters: {}, position: [0, 0] });
const edge = (name, type = 'main', index = 0) => ({ node: name, type, index });
const mock = [{ json: { category: 'unknown' } }];
const scenario = { trigger: [{ json: { message: 'Hello' } }], mocks: { Classify: mock } };

function workflow() {
  return {
    name: 'Triage', active: true, pinData: { Classify: [{ json: { old: true } }] }, staticData: { stale: true },
    nodes: [
      node('Inbox', 'n8n-nodes-base.webhook'),
      { ...node('Classify', 'n8n-nodes-base.httpRequest'), credentials: { example: { id: 'secret-ref' } },
        parameters: { url: 'https://example.org' }, alwaysOutputData: true, retryOnFail: true },
      { ...node('Route', 'n8n-nodes-base.if'), parameters: { value: "={{ $('Inbox').first().json.message }}" } },
      node('Fallback', 'n8n-nodes-base.noOp'),
      node('Send', 'n8n-nodes-base.noOp'),
    ],
    connections: {
      Inbox: { main: [[edge('Classify')]] },
      Classify: { main: [[edge('Route')]] },
      Route: { main: [[edge('Send')], [edge('Fallback')]] },
    },
  };
}

test('runs the trigger and mocks under their original names and preserves routing and references', () => {
  const source = workflow();
  source.nodes.push(node('Scenario Manual Trigger', 'n8n-nodes-base.stickyNote'));
  const before = structuredClone(source);
  const result = transformWorkflow(source, scenario);
  const start = findTrigger(result);
  assert.equal(start.type, 'n8n-nodes-base.manualTrigger');
  assert.equal(start.name, 'Scenario Manual Trigger 2');
  assert.deepEqual(result.connections[start.name], { main: [[edge('Inbox')]] });
  const nodes = new Map(result.nodes.map(n => [n.name, n]));
  for (const [name, fixture] of [['Inbox', scenario.trigger], ['Classify', mock]]) {
    const replacement = nodes.get(name);
    assert.equal(replacement.type, 'n8n-nodes-base.code');
    assert.equal(replacement.id, name);
    assert.deepEqual(Function(replacement.parameters.jsCode)(), fixture);
    for (const prop of ['credentials', 'alwaysOutputData', 'retryOnFail', 'disabled']) {
      assert.ok(!Object.hasOwn(replacement, prop));
    }
  }
  for (const [name, connections] of Object.entries(source.connections)) {
    assert.deepEqual(result.connections[name], connections);
  }
  assert.deepEqual(nodes.get('Route'), source.nodes.find(n => n.name === 'Route'));
  assert.equal(result.active, false);
  assert.equal(result.pinData, undefined);
  assert.equal(result.staticData, undefined);
  assert.deepEqual(source, before);
});

test('treats fixture strings, unusual keys and empty batches as data', () => {
  const payload = JSON.parse('[{"json":{"__proto__":{"x":1},"template":"${7*9}","line":"a\\nb","quote":"\\""}}]');
  const transformed = transformWorkflow(workflow(), { trigger: payload, mocks: { Classify: [] } });
  const run = name => Function(transformed.nodes.find(n => n.name === name).parameters.jsCode)();
  assert.deepEqual(run('Inbox'), payload);
  assert.deepEqual(run('Classify'), []);
});

test('removes nested and shared AI providers only when all consuming nodes are mocked', () => {
  const source = workflow();
  const aiType = '@n8n/n8n-nodes-langchain.';
  source.nodes.find(n => n.name === 'Classify').type = aiType + 'agent';
  source.nodes.push(node('Review', aiType + 'agent'), node('Model', aiType + 'lmChatOpenAi'),
    node('Tool', aiType + 'agentTool'), node('Memory', aiType + 'memoryBufferWindow'));
  source.connections.Model = { ai_languageModel: [[edge('Classify', 'ai_languageModel'),
    edge('Tool', 'ai_languageModel'), edge('Review', 'ai_languageModel')]] };
  source.connections.Tool = { ai_tool: [[edge('Classify', 'ai_tool')]] };
  source.connections.Memory = { ai_memory: [[edge('Tool', 'ai_memory')]] };
  assert.throws(() => transformWorkflow(source, scenario), /Mock the whole AI node "Review"/);
  const mocks = { Classify: mock, Review: [] };
  const result = transformWorkflow(source, { trigger: [], mocks });
  for (const provider of ['Model', 'Tool', 'Memory']) {
    assert.ok(!result.nodes.some(n => n.name === provider));
    assert.ok(!Object.hasOwn(result.connections, provider));
  }
  assert.deepEqual(result.connections.Classify, source.connections.Classify);
  assert.throws(() => transformWorkflow(source, { trigger: [], mocks: { ...mocks, Model: [] } }), /AI provider/);
  source.connections.Inbox.main[0].push(edge('Model'));
  assert.throws(() => transformWorkflow(source, { trigger: [], mocks }), /AI provider used by main connection/);
});

test('reports unknown names, ambiguous triggers, malformed fixtures and dangling edges', () => {
  const source = workflow();
  assert.throws(() => transformWorkflow(source, { trigger: [], mocks: { Typo: [] } }), /Unknown mock node "Typo"/);
  assert.throws(() => transformWorkflow(source, { trigger: [], mocks: { Inbox: [] } }), /instead of mocking "Inbox"/);
  assert.throws(() => transformWorkflow(source, { trigger: [{}] }), /"Inbox".*json object/);
  source.nodes.push(node('Inbox', 'n8n-nodes-base.noOp'));
  assert.throws(() => transformWorkflow(source, scenario), /Duplicate node name "Inbox"/);
  source.nodes.pop();
  source.nodes.push(node('Timer', 'n8n-nodes-base.scheduleTrigger'));
  assert.throws(() => findTrigger(source), /found 2 \(Inbox, Timer\)/);
  source.nodes.at(-1).disabled = true;
  assert.equal(findTrigger(source).name, 'Inbox');
  source.connections.Inbox.main[0].push(edge('Missing'));
  assert.throws(() => transformWorkflow(source, scenario), /Unknown connection target "Missing"/);
});

test('rejects mocked ports that a Code node cannot preserve', () => {
  const source = workflow();
  source.connections.Classify.main.push([edge('Fallback')]);
  assert.throws(() => transformWorkflow(source, scenario), /"Classify".*output 1/);
  source.connections.Classify.main.pop();
  source.connections.Inbox.main[0][0].index = 1;
  assert.throws(() => transformWorkflow(source, scenario), /"Classify".*input 1/);
});

test('keeps disabled nodes bypassed and directs explicit mocks of them back to the author', () => {
  const source = workflow();
  source.nodes.push({ ...node('Dormant start', 'n8n-nodes-base.executeWorkflowTrigger'), disabled: true });
  source.nodes.find(n => n.name === 'Classify').disabled = true;
  assert.throws(() => transformWorkflow(source, scenario), /Cannot mock disabled node "Classify"/);
  const result = transformWorkflow(source, { trigger: [] });
  assert.equal(findTrigger(result).type, 'n8n-nodes-base.manualTrigger');
  assert.equal(result.nodes.find(n => n.name === 'Classify').disabled, true);
  assert.equal(result.nodes.find(n => n.name === 'Dormant start').disabled, true);
});

test('imports the transformed draft without published graphs or instance relationships', () => {
  const source = workflow();
  source.activeVersion = { nodes: source.nodes, connections: source.connections };
  source.activeVersionId = 'published-uuid';
  source.parentFolder = { id: 'folder' };
  source.tags = [{ id: 'tag', name: 'Inbox' }];
  source.settings = { executionOrder: 'v1', timezone: 'Europe/Berlin' };
  const result = transformWorkflow(source, scenario);
  assert.deepEqual(result.settings, source.settings);
  for (const prop of ['activeVersion', 'activeVersionId', 'tags', 'parentFolder']) {
    assert.ok(!Object.hasOwn(result, prop));
  }
  assert.equal(result.nodes.find(n => n.name === 'Classify').type, 'n8n-nodes-base.code');
});

test('reports disconnected AI cycles instead of silently removing unmocked components', () => {
  const source = workflow();
  source.nodes.push(node('Tool A', '@n8n/n8n-nodes-langchain.agentTool'),
    node('Tool B', '@n8n/n8n-nodes-langchain.agentTool'));
  source.connections['Tool A'] = { ai_tool: [[edge('Tool B', 'ai_tool')]] };
  source.connections['Tool B'] = { ai_tool: [[edge('Tool A', 'ai_tool')]] };
  assert.throws(() => transformWorkflow(source, scenario), /no path to a mocked agent/);
});

test('drafts supported HTTP, credential-backed and whole-agent fixtures from their exact node names', () => {
  const source = workflow();
  source.nodes.push(node('Agent', '@n8n/n8n-nodes-langchain.agent'),
    { ...node('Model', '@n8n/n8n-nodes-langchain.lmChatOpenAi'), credentials: { openAiApi: { id: 'mock' } } },
    { ...node('Mail', 'n8n-nodes-base.gmail'), credentials: { gmailOAuth2: { id: 'fake' } } },
    { ...node('Inactive', 'n8n-nodes-base.httpRequest'), disabled: true });
  source.connections.Model = { ai_languageModel: [[edge('Agent', 'ai_languageModel')]] };
  const mocks = draftMocks(source);
  assert.deepEqual(mocks, { Classify: [{ json: {} }], Agent: [{ json: {} }], Mail: [{ json: {} }] });
  assert.doesNotThrow(() => transformWorkflow(source, { trigger: [], mocks }));
  source.connections.Classify.main.push([edge('Fallback')]);
  assert.ok(!Object.hasOwn(draftMocks(source), 'Classify'));
  source.connections.Agent = { main: [[], [edge('Send')]] };
  assert.throws(() => draftMocks(source), /"Agent".*output 1/);
});

test('a chat trigger with memory is already replaced, and disabled consumers of shared AI providers bypass', () => {
  const source = workflow();
  const ai = '@n8n/n8n-nodes-langchain.';
  source.nodes[0].type = ai + 'chatTrigger';
  source.nodes[1].type = ai + 'agent';
  source.nodes.push(node('Memory', ai + 'memoryBufferWindow'),
    { ...node('Inactive agent', ai + 'agent'), disabled: true });
  source.connections.Memory = { ai_memory: [[edge('Classify', 'ai_memory'), edge('Inbox', 'ai_memory'),
    edge('Inactive agent', 'ai_memory')]] };
  source.connections.Classify = { main: [[edge('Inactive agent')]] };
  source.connections['Inactive agent'] = { main: [[edge('Route')]] };
  assert.deepEqual(draftMocks(source), { Classify: [{ json: {} }] });
  const result = transformWorkflow(source, scenario);
  assert.equal(result.nodes.find(n => n.name === 'Inbox').type, 'n8n-nodes-base.code');
  assert.equal(result.nodes.find(n => n.name === 'Inactive agent').disabled, true);
  assert.ok(!result.nodes.some(n => n.name === 'Memory'));
  assert.deepEqual(result.connections['Inactive agent'], source.connections['Inactive agent']);
});
