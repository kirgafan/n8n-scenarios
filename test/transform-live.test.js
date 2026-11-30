import assert from 'node:assert/strict';
import test from 'node:test';
import { runWorkflow } from '../src/runner.js';
import { transformWorkflow } from '../src/transform.js';

const docker = { skip: process.env.N8N_SCENARIOS_DOCKER_TEST !== '1' && 'requires Docker opt-in' };

test('chat and agent share providers while named item links survive both routes', docker, async () => {
  const ai = '@n8n/n8n-nodes-langchain.';
  const base = 'n8n-nodes-base.';
  const node = (name, type, parameters = {}, typeVersion = 1) =>
    ({ name, type, parameters, typeVersion, position: [0, 0] });
  const edge = (node, type = 'main') => ({ node, type, index: 0 });
  const main = target => ({ main: [[edge(target)]] });
  const workflow = {
    name: 'Route chat decisions',
    nodes: [
      node('Chat', ai + 'chatTrigger'), node('Agent', ai + 'agent'),
      { ...node('Dormant agent', ai + 'agent'), disabled: true },
      node('Model', ai + 'lmChatOpenAi'), node('Memory', ai + 'memoryBufferWindow'),
      node('Read links', base + 'code', {
        mode: 'runOnceForEachItem',
        jsCode: "return {json:{owner: $('Chat').item.json.owner, accept: $('Agent').item.json.accept}};",
      }, 2),
      node('Decision', base + 'if', {
        conditions: {
          options: { caseSensitive: true, typeValidation: 'strict', version: 3 },
          conditions: [{ leftValue: '={{ $json.accept }}', rightValue: '',
            operator: { type: 'boolean', operation: 'true', singleValue: true } }],
          combinator: 'and',
        },
        options: {},
      }, 2.3),
      node('Accepted', base + 'noOp'), node('Review', base + 'noOp'),
    ],
    connections: {
      Chat: main('Agent'), Agent: main('Dormant agent'), 'Dormant agent': main('Read links'),
      'Read links': main('Decision'), Decision: { main: [[edge('Accepted')], [edge('Review')]] },
      Model: { ai_languageModel: [[edge('Agent', 'ai_languageModel'), edge('Dormant agent', 'ai_languageModel')]] },
      Memory: { ai_memory: [[edge('Chat', 'ai_memory'), edge('Agent', 'ai_memory')]] },
    },
  };
  const scenario = {
    trigger: [{ json: { owner: 'Ada' } }, { json: { owner: 'Bo' } }],
    mocks: { Agent: [
      { json: { accept: true }, pairedItem: { item: 1 } },
      { json: { accept: false }, pairedItem: { item: 0 } },
    ] },
  };
  const data = await runWorkflow(transformWorkflow(workflow, scenario));
  const rows = name => data[name][0].data.main[0].map(item => item.json);
  assert.deepEqual(rows('Accepted'), [{ owner: 'Bo', accept: true }]);
  assert.deepEqual(rows('Review'), [{ owner: 'Ada', accept: false }]);
  assert.ok(!Object.hasOwn(data, 'Model') && !Object.hasOwn(data, 'Memory'));
});
