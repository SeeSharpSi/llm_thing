'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var common = require('../../src/pkjs/settings');
var budget = require('../../src/pkjs/context_budget');
var adapters = require('../../src/pkjs/model_request');

function makeSettings(overrides) {
  var settings = common.extend(common.DEFAULT_SETTINGS, {
    Endpoint: 'https://api.example.test/v1/responses',
    ApiKey: 'test-key',
    Model: 'test-model',
    MaxToolCalls: 4,
    ContextWindow: 0,
    ModelCompatibility: 'auto',
    MaxOutputTokens: 0
  });
  Object.keys(overrides || {}).forEach(function(key) {
    settings[key] = overrides[key];
  });
  return settings;
}

function historyPair(index, chars) {
  return [
    { role: 'user', content: 'question ' + index },
    { role: 'assistant', content: String(index) + ':' + new Array(chars + 1).join('a') }
  ];
}

function baseConversation(pairs, chars) {
  var conversation = [{ role: 'system', content: 'Short system prompt.' }];
  var i;
  for (i = 1; i <= pairs; i += 1) {
    conversation = conversation.concat(historyPair(i, chars));
  }
  conversation.push({ role: 'user', content: 'Latest user request.' });
  return conversation;
}

function toolDefinitions(schemaChars) {
  return [
    {
      name: 'lookup',
      description: 'Lookup a value',
      parameters: {
        type: 'object',
        required: ['query'],
        additionalProperties: false,
        properties: {
          query: { type: 'string', maxLength: schemaChars },
          filter: { type: 'string', description: new Array(schemaChars + 1).join('d') }
        }
      }
    },
    {
      name: 'save',
      description: 'Save a value',
      parameters: {
        type: 'object',
        required: ['id', 'value'],
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          value: { type: 'string', description: new Array(schemaChars + 1).join('v') }
        }
      }
    }
  ];
}

test('fitRequestContext keeps a fitting request and does not mutate inputs', function() {
  var settings = makeSettings({ ContextWindow: 4096, ModelCompatibility: 'standard', MaxOutputTokens: 100 });
  var conversation = baseConversation(1, 40);
  var options = { nativeTools: false, allowStream: true };
  var originalConversation = JSON.parse(JSON.stringify(conversation));
  var result = budget.fitRequestContext(settings, conversation, options, false);

  assert.equal(result.error, '');
  assert.deepEqual(result.conversation, conversation);
  assert.notEqual(result.conversation, conversation, 'returns a new conversation array');
  assert.notEqual(result.options, options, 'returns a copied options object');
  assert.equal(result.options.allowStream, true);
  assert.deepEqual(conversation, originalConversation, 'input conversation unchanged');
  assert.deepEqual(options, { nativeTools: false, allowStream: true }, 'input options unchanged');
});

test('drops oldest whole history pairs and preserves the latest user message', function() {
  var settings = makeSettings({ ContextWindow: 1000, ModelCompatibility: 'standard', MaxOutputTokens: 100 });
  var conversation = baseConversation(4, 240);
  var full = budget.estimateRequestTokens(settings, conversation, {});
  settings.ContextWindow = full.inputTokens + 100 - 10;
  var result = budget.fitRequestContext(settings, conversation, {}, false);

  assert.equal(result.error, '');
  assert.equal(result.conversation.length, conversation.length - 2, 'oldest pair dropped');
  assert.equal(result.conversation[0].role, 'system');
  assert.equal(result.conversation[1].content, 'question 2');
  assert.equal(result.conversation[result.conversation.length - 1].content, 'Latest user request.');
});

test('never drops latest user or separates current-turn tools and results', function() {
  var settings = makeSettings({ ContextWindow: 100000, ModelCompatibility: 'standard', MaxOutputTokens: 100 });
  var conversation = [
    { role: 'system', content: 'Short system prompt.' },
    { role: 'user', content: 'Old question' },
    { role: 'assistant', content: new Array(500).join('o') },
    { role: 'user', content: 'Current question' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{}' } }]
    },
    { role: 'tool', tool_call_id: 'call_1', content: '{"result":"ok"}' }
  ];
  var protectedOnly = [conversation[0], conversation[3], conversation[4], conversation[5]];
  var protectedStats = budget.estimateRequestTokens(settings, protectedOnly, {});
  settings.ContextWindow = protectedStats.inputTokens + 100 + 5;

  var result = budget.fitRequestContext(settings, conversation, {}, false);

  assert.equal(result.error, '');
  assert.deepEqual(result.conversation, protectedOnly,
    'history pair dropped while latest user, assistant tool call, and tool result stay together');
});

test('Messages tool_result user turns are not mistaken for the latest user', function() {
  var settings = makeSettings({ ContextWindow: 100000, ModelCompatibility: 'standard', MaxOutputTokens: 100 });
  var conversation = [
    { role: 'system', content: 'Short system prompt.' },
    { role: 'user', content: 'Old question' },
    { role: 'assistant', content: new Array(500).join('o') },
    { role: 'user', content: 'Current question' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'lookup', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '{"result":"ok"}' }] }
  ];
  var protectedOnly = [conversation[0], conversation[3], conversation[4], conversation[5]];
  var protectedStats = budget.estimateRequestTokens(settings, protectedOnly, {});
  settings.ContextWindow = protectedStats.inputTokens + 100 + 5;

  var result = budget.fitRequestContext(settings, conversation, {}, false);

  assert.equal(result.error, '');
  assert.deepEqual(result.conversation, protectedOnly);
});

test('history turns containing tool calls and results are dropped whole', function() {
  var settings = makeSettings({ ContextWindow: 100000, ModelCompatibility: 'standard', MaxOutputTokens: 100 });
  var conversation = [
    { role: 'system', content: 'Short system prompt.' },
    { role: 'user', content: 'Old question 1' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: '{"result":"old"}' },
    { role: 'assistant', content: new Array(600).join('f') },
    { role: 'user', content: 'Old question 2' },
    { role: 'assistant', content: 'Old answer 2' },
    { role: 'user', content: 'Current question' }
  ];
  var expected = [
    conversation[0],
    conversation[5],
    conversation[6],
    conversation[7]
  ];
  var expectedStats = budget.estimateRequestTokens(settings, expected, {});
  settings.ContextWindow = expectedStats.inputTokens + 100 + 5;

  var result = budget.fitRequestContext(settings, conversation, {}, false);

  assert.equal(result.error, '');
  assert.deepEqual(result.conversation, expected,
    'assistant tool call and tool result disappear with their user turn, never orphaned');
});

test('output reserve and explicit context window can reject oversized input', function() {
  var conversation = baseConversation(0, 0);
  conversation.push({ role: 'assistant', content: 'answer' });
  conversation.push({ role: 'user', content: new Array(2000).join('x') });
  var tight = makeSettings({ ContextWindow: 700, ModelCompatibility: 'standard', MaxOutputTokens: 200 });
  var roomy = makeSettings({ ContextWindow: 700, ModelCompatibility: 'standard', MaxOutputTokens: 50 });

  assert.equal(budget.estimateRequestTokens(tight, conversation, {}).outputReserveTokens, 200);
  assert.notEqual(budget.fitRequestContext(tight, conversation, {}, false).error, '');
  assert.equal(budget.fitRequestContext(roomy, conversation, {}, false).error, '');
});

test('ContextWindow 0 uses a finite conservative default and trims huge history', function() {
  var settings = makeSettings({ ContextWindow: 0, ModelCompatibility: 'auto', MaxOutputTokens: 0 });
  var conversation = baseConversation(30, 1200);
  var full = budget.estimateRequestTokens(settings, conversation, {});
  var result = budget.fitRequestContext(settings, conversation, {}, false);

  assert.ok(full.windowTokens > 0, 'unknown window resolves to a finite conservative value');
  assert.ok(result.error === '' || /Context window exceeded/.test(result.error));
  if (!result.error) {
    assert.ok(result.conversation.length < conversation.length, 'huge history is trimmed');
    assert.equal(result.conversation[0].role, 'system');
    assert.equal(result.conversation[result.conversation.length - 1].content, 'Latest user request.');
  }
});

test('ModelCompatibility compact is more conservative than standard', function() {
  assert.equal(budget.getContextPolicy({ ModelCompatibility: 'compact', ContextWindow: 4096 }).mode, 'compact');
  assert.equal(budget.getContextPolicy({ ModelCompatibility: 'auto', ContextWindow: 2048 }).mode, 'compact');
  assert.equal(budget.getContextPolicy({ ModelCompatibility: 'auto', ContextWindow: 8192 }).mode, 'standard');
  assert.equal(budget.getContextPolicy({ ModelCompatibility: 'bogus', ContextWindow: 0 }).requested, 'auto');

  var conversation = baseConversation(0, 0);
  conversation.push({ role: 'user', content: new Array(1201).join('x') });
  var standard = makeSettings({ ContextWindow: 500, ModelCompatibility: 'standard', MaxOutputTokens: 100 });
  var compact = makeSettings({ ContextWindow: 500, ModelCompatibility: 'compact', MaxOutputTokens: 100 });
  var auto = makeSettings({ ContextWindow: 500, ModelCompatibility: 'auto', MaxOutputTokens: 100 });

  assert.ok(budget.estimateRequestTokens(compact, conversation, {}).inputTokens >
    budget.estimateRequestTokens(standard, conversation, {}).inputTokens);
  assert.equal(budget.fitRequestContext(standard, conversation, {}, false).error, '');
  assert.match(budget.fitRequestContext(compact, conversation, {}, false).error, /Context window exceeded/);
  assert.match(budget.fitRequestContext(auto, conversation, {}, false).error, /Context window exceeded/);
});

test('native tool schemas are aggregated and oversized tools fail clearly without exclusion', function() {
  var settings = makeSettings({ ContextWindow: 400, ModelCompatibility: 'standard', MaxOutputTokens: 50 });
  var conversation = baseConversation(0, 0);
  var smallTools = toolDefinitions(20);
  var largeTools = toolDefinitions(1600);
  var smallEstimate = budget.estimateRequestTokens(settings, conversation, {
    nativeTools: true,
    toolDefinitions: smallTools
  });
  var largeEstimate = budget.estimateRequestTokens(settings, conversation, {
    nativeTools: true,
    toolDefinitions: largeTools
  });
  var options = { nativeTools: true, toolDefinitions: largeTools, allowStream: false };
  var result = budget.fitRequestContext(settings, conversation, options, false);

  assert.ok(smallEstimate.fits, 'small tools fit');
  assert.ok(largeEstimate.toolTokens > smallEstimate.toolTokens, 'all schema payloads are aggregated');
  assert.notEqual(result.error, '');
  assert.match(result.error, /Context window exceeded/);
  assert.match(result.error, /2 enabled tool definitions/);
  assert.doesNotMatch(result.error, /increase Context Window/i);
  assert.equal(result.options.toolDefinitions, largeTools, 'tools are not silently removed from options');
  assert.equal(result.options.toolDefinitions.length, 2);
  assert.equal(result.options.nativeTools, true);
  assert.deepEqual(result.conversation, conversation);
});

test('text fallback tool instructions are budgeted when absent from the conversation', function() {
  var settings = makeSettings({ ContextWindow: 400, ModelCompatibility: 'standard', MaxOutputTokens: 50 });
  var conversation = baseConversation(0, 0);
  var tools = toolDefinitions(1600);
  var manual = budget.estimateRequestTokens(settings, conversation, {
    nativeTools: false,
    toolDefinitions: tools
  });
  var withoutTools = budget.estimateRequestTokens(settings, conversation, {});
  var result = budget.fitRequestContext(settings, conversation, {
    nativeTools: false,
    toolDefinitions: tools
  }, false);

  assert.ok(manual.toolTokens > 0, 'buildToolInstructions fallback text is counted');
  assert.ok(manual.inputTokens > withoutTools.inputTokens);
  assert.match(result.error, /Context window exceeded/);
  assert.equal(result.options.toolDefinitions.length, 2);
});

test('explicit _turnStart protects actual user and tools from appended user turns', function() {
  var variants = [
    { role: 'user', content: 'Tool results:\n[]' },
    { role: 'user', content: 'Recovery instruction: summarize recorded tool results.' }
  ];
  var i;

  for (i = 0; i < variants.length; i += 1) {
    (function(appended) {
      var settings = makeSettings({
        ContextWindow: 100000,
        ModelCompatibility: 'standard',
        MaxOutputTokens: 100,
        _turnStart: 3
      });
      var conversation = [
        { role: 'system', content: 'Short system prompt.' },
        { role: 'user', content: 'Old question' },
        { role: 'assistant', content: new Array(600).join('o') },
        { role: 'user', content: 'Actual current question' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{}' } }]
        },
        { role: 'tool', tool_call_id: 'call_1', content: '{"result":"ok"}' },
        appended
      ];
      var protectedOnly = [
        conversation[0],
        conversation[3],
        conversation[4],
        conversation[5],
        conversation[6]
      ];
      var protectedStats = budget.estimateRequestTokens(settings, protectedOnly, {});
      settings.ContextWindow = protectedStats.inputTokens + 100 + 5;
      var result = budget.fitRequestContext(settings, conversation, {}, false);

      assert.equal(result.error, '');
      assert.deepEqual(result.conversation, protectedOnly,
        i === 0 ? 'appended text tool results do not shift the protected turn start' :
          'appended recovery instruction does not expose the real user or tools');
    }(variants[i]));
  }

  var retrySettings = makeSettings({
    ContextWindow: 100000,
    ModelCompatibility: 'standard',
    MaxOutputTokens: 100,
    _turnStart: 3
  });
  var retryConversation = [
    { role: 'system', content: 'Short system prompt.' },
    { role: 'user', content: 'Older question' },
    { role: 'assistant', content: 'Older answer' },
    { role: 'user', content: 'Actual current question' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: '{"result":"ok"}' },
    { role: 'user', content: 'Recovery instruction' }
  ];
  var reduced = budget.fitRequestContext(retrySettings, retryConversation, {}, true);
  assert.equal(reduced.error, '');
  assert.deepEqual(reduced.conversation, [retryConversation[0]].concat(retryConversation.slice(3)));
});

test('native tool budgeting counts only native schemas and skips fallback text', function() {
  var settings = makeSettings({ ContextWindow: 4096, ModelCompatibility: 'standard', MaxOutputTokens: 100 });
  var conversation = baseConversation(0, 0);
  var tools = toolDefinitions(200);
  var original = adapters.buildToolInstructions;
  var fallbackCalls = 0;
  var originalNative = adapters.buildNativeTools;
  var nativeCalls = 0;
  var nativeEstimate;
  var textEstimate;

  adapters.buildToolInstructions = function() {
    fallbackCalls += 1;
    return original.apply(adapters, arguments);
  };
  adapters.buildNativeTools = function() {
    nativeCalls += 1;
    return originalNative.apply(adapters, arguments);
  };
  try {
    nativeEstimate = budget.estimateRequestTokens(settings, conversation, {
      nativeTools: true,
      toolDefinitions: tools
    });
    assert.equal(fallbackCalls, 0, 'native estimation does not build fallback string');
    assert.equal(nativeCalls, 1);
    textEstimate = budget.estimateRequestTokens(settings, conversation, {
      nativeTools: false,
      toolDefinitions: tools
    });
    assert.equal(fallbackCalls, 1);
    assert.ok(nativeEstimate.toolTokens > 0);
    assert.ok(nativeEstimate.toolTokens < textEstimate.toolTokens,
      'native cost is the native schemas only, not a max with fallback text');
  } finally {
    adapters.buildToolInstructions = original;
    adapters.buildNativeTools = originalNative;
  }
});

test('fitRequestContext calculates tool schemas once across multiple history drops', function() {
  var settings = makeSettings({ ContextWindow: 500, ModelCompatibility: 'standard', MaxOutputTokens: 100 });
  var conversation = baseConversation(5, 180);
  var tools = toolDefinitions(20);
  var original = adapters.buildNativeTools;
  var calls = 0;
  var result;

  adapters.buildNativeTools = function() {
    calls += 1;
    return original.apply(adapters, arguments);
  };
  try {
    result = budget.fitRequestContext(settings, conversation, {
      nativeTools: true,
      toolDefinitions: tools
    }, false);
  } finally {
    adapters.buildNativeTools = original;
  }

  assert.equal(result.error, '');
  assert.equal(calls, 1, 'tool schemas are serialized once before the reduction loop');
  assert.ok(result.conversation.length < conversation.length, 'history was reduced');
  assert.equal(result.conversation[result.conversation.length - 1].content, 'Latest user request.');
});

test('Messages default max_tokens matches reserve and clamps on explicitly small window', function() {
  var conversation = baseConversation(0, 0);
  var unknown = makeSettings({
    Endpoint: 'https://api.example.test/v1/messages',
    ApiMode: 'messages',
    ModelCompatibility: 'standard',
    ContextWindow: 0,
    MaxOutputTokens: 0
  });
  var small = makeSettings({
    Endpoint: 'https://api.example.test/v1/messages',
    ApiMode: 'messages',
    ModelCompatibility: 'standard',
    ContextWindow: 2048,
    MaxOutputTokens: 0
  });
  var large = makeSettings({
    Endpoint: 'https://api.example.test/v1/messages',
    ApiMode: 'messages',
    ModelCompatibility: 'standard',
    ContextWindow: 100000,
    MaxOutputTokens: 0
  });

  assert.equal(adapters.buildBody(unknown, conversation, {}).max_tokens, 4096);
  assert.equal(budget.estimateRequestTokens(unknown, conversation, {}).outputReserveTokens, 4096);
  assert.equal(adapters.buildBody(small, conversation, {}).max_tokens, 512);
  assert.ok(adapters.buildBody(small, conversation, {}).max_tokens <= Math.floor(2048 / 4));
  assert.equal(budget.estimateRequestTokens(small, conversation, {}).outputReserveTokens, 512);
  assert.equal(adapters.buildBody(large, conversation, {}).max_tokens, 4096);
  assert.equal(budget.estimateRequestTokens(large, conversation, {}).outputReserveTokens, 4096);
});

test('reduce true drops an extra oldest pair and fails clearly when no history exists', function() {
  var settings = makeSettings({ ContextWindow: 100000, ModelCompatibility: 'standard', MaxOutputTokens: 100 });
  var conversation = baseConversation(3, 30);
  var normal = budget.fitRequestContext(settings, conversation, {}, false);
  var reduced = budget.fitRequestContext(settings, conversation, {}, true);

  assert.equal(normal.error, '');
  assert.equal(normal.conversation.length, conversation.length);
  assert.equal(reduced.error, '');
  assert.equal(reduced.conversation.length, conversation.length - 2, 'oldest pair dropped on retry');
  assert.equal(reduced.conversation[1].content, 'question 2');
  assert.equal(reduced.conversation[reduced.conversation.length - 1].content, 'Latest user request.');

  var noHistory = baseConversation(0, 0);
  var failed = budget.fitRequestContext(settings, noHistory, {}, true);
  assert.match(failed.error, /Context window exceeded/);
  assert.match(failed.error, /no earlier history/i);
  assert.deepEqual(failed.conversation, noHistory);
});

test('fitRequestContext validates required input shapes', function() {
  var settings = makeSettings({});
  var result = budget.fitRequestContext(settings, null, undefined, false);

  assert.match(result.error, /Invalid conversation context/);
  assert.deepEqual(result.conversation, []);
  assert.deepEqual(result.options, {});
});

test('normalizeToolParameters preserves required validation without mutating input', function() {
  var raw = {
    required: ['id'],
    additionalProperties: false,
    properties: { id: { type: 'string' } }
  };
  var normalized = adapters.normalizeToolParameters(raw);

  assert.equal(normalized.type, 'object');
  assert.deepEqual(normalized.required, ['id']);
  assert.equal(normalized.additionalProperties, false);
  assert.equal(raw.type, undefined, 'input schema is not mutated');
  assert.deepEqual(adapters.normalizeToolParameters(null), { type: 'object', properties: {} });

  var tools = adapters.buildNativeTools([{ name: 'lookup', description: 'Lookup', parameters: raw }], 'messages');
  assert.deepEqual(tools[0].input_schema.required, ['id']);
  assert.equal(tools[0].input_schema.type, 'object');
});

test('request body adapters keep required schemas for chat, responses, and messages', function() {
  var schema = {
    type: 'object',
    required: ['query'],
    additionalProperties: false,
    properties: { query: { type: 'string' } }
  };
  var definitions = [{ name: 'lookup', description: 'Lookup', parameters: schema }];
  var conversation = [
    { role: 'system', content: 'System' },
    { role: 'user', content: 'Question' }
  ];
  var responses = makeSettings({ Endpoint: 'https://api.example.test/v1/responses', Model: 'm' });
  var chat = makeSettings({ Endpoint: 'https://api.example.test/v1/chat/completions', Model: 'm' });
  var messages = makeSettings({ Endpoint: 'https://api.example.test/v1/messages', Model: 'm' });
  var options = { nativeTools: true, toolDefinitions: definitions };
  var body;

  body = adapters.buildBody(responses, conversation, options);
  assert.equal(body.tools[0].name, 'lookup');
  assert.deepEqual(body.tools[0].parameters.required, ['query']);
  assert.ok(Array.isArray(body.input));

  body = adapters.buildBody(chat, conversation, options);
  assert.equal(body.tools[0].function.name, 'lookup');
  assert.deepEqual(body.tools[0].function.parameters.required, ['query']);
  assert.ok(Array.isArray(body.messages));

  body = adapters.buildBody(messages, conversation, options);
  assert.equal(body.tools[0].name, 'lookup');
  assert.deepEqual(body.tools[0].input_schema.required, ['query']);
  assert.equal(body.system, 'System');
  assert.deepEqual(body.messages, [conversation[1]]);
});

test('timeline guidance is simplified while preserving required constraints', function() {
  var definitions = [
    { name: 'pebble_timeline_create_pin', description: 'Create pin', parameters: { type: 'object', properties: {} } },
    { name: 'pebble_timeline_create_reminder', description: 'Create reminder', parameters: { type: 'object', properties: {} } },
    { name: 'pebble_timeline_list_pins', description: 'List pins', parameters: { type: 'object', properties: {} } },
    { name: 'pebble_timeline_edit_pin', description: 'Edit pin', parameters: { type: 'object', properties: {} } }
  ];
  var guidance = adapters.buildToolGuidance(definitions, 5);
  var textInstructions = adapters.buildToolInstructions(definitions, 5, false);
  var nativeInstructions = adapters.buildToolInstructions(definitions, 5, true);

  assert.ok(guidance.length < 1200, 'timeline guidance is compact');
  assert.match(guidance, /pebble_timeline_create_reminder/);
  assert.match(guidance, /scheduled Pebble Timeline reminder notification attached to a pin, not an OS\/system alarm/i);
  assert.match(guidance, /alarm request.*explain this limitation/i);
  assert.match(guidance, /pebble_timeline_create_pin/);
  assert.match(guidance, /never supply an id when creating/);
  assert.match(guidance, /pebble_timeline_edit_pin/);
  assert.match(guidance, /Only supplied fields change/);
  assert.match(guidance, /integer\/enum fields cannot be cleared with empty string/);
  assert.match(guidance, /clearReminder:true/);
  assert.match(guidance, /Local acceptance does not confirm watch delivery/i);
  assert.match(guidance, /returned pin id/);
  assert.match(guidance, /one concise clarification/);
  assert.doesNotMatch(guidance, /pebble_timeline_create_or_update_pin/);
  assert.doesNotMatch(guidance, /watch delivery (?:is )?confirmed/i);
  assert.match(textInstructions, /Available tools:/);
  assert.match(textInstructions, /pebble_timeline_edit_pin/);
  assert.equal(nativeInstructions.indexOf('Available tools:'), -1);

  var system = adapters.buildSystemPrompt(makeSettings({}), textInstructions);
  assert.ok(system.indexOf(textInstructions) !== -1);
});
