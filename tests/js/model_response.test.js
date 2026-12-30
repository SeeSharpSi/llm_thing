'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var path = require('node:path');
var common = require('../../src/pkjs/settings');
var FakeXMLHttpRequest = require('./helpers/fake_xhr');
var load = require('./helpers/load_with_stubs');
var opencodeSession = require('../../src/pkjs/opencode_session');
var response = require('../../src/pkjs/model_response');

var modelPath = path.resolve(__dirname, '../../src/pkjs/model');
var originalSetTimeout = global.setTimeout;
var originalClearTimeout = global.clearTimeout;

function createHarness(overrides) {
  overrides = overrides || {};
  FakeXMLHttpRequest.reset();
  opencodeSession.resetForTests();
  global.XMLHttpRequest = FakeXMLHttpRequest;
  global.setTimeout = function(callback) { callback(); };

  var settings = common.extend(common.DEFAULT_SETTINGS, {
    Endpoint: 'https://api.example.test/v1/responses',
    ApiKey: 'test-key',
    Model: 'test-model',
    MaxToolCalls: 0
  });
  Object.keys(overrides.settings || {}).forEach(function(key) {
    settings[key] = overrides.settings[key];
  });

  var commonStub = {};
  Object.keys(common).forEach(function(key) { commonStub[key] = common[key]; });
  commonStub.loadSettings = function() { return settings; };
  commonStub.logDebug = function() {};

  var currentRequest = null;
  var trackedXhrs = {};
  var watch = {
    errors: [],
    responses: [],
    progress: [],
    beginRequestLifecycle: function(id) { currentRequest = id; trackedXhrs[id] = trackedXhrs[id] || []; },
    finishRequestLifecycle: function() {},
    cancelRequestLifecycle: function(id) { if (id !== currentRequest) { return false; } currentRequest = null; return true; },
    isCurrentRequest: function(id) { return currentRequest !== null && id === currentRequest; },
    trackXhr: function(id, request) {
      if (id !== currentRequest) { request.abort(); return false; }
      trackedXhrs[id] = trackedXhrs[id] || [];
      trackedXhrs[id].push(request);
      return true;
    },
    untrackXhr: function(id, request) {
      var requests = trackedXhrs[id] || [];
      var index = requests.indexOf(request);
      if (index !== -1) { requests.splice(index, 1); }
    },
    syncWatchSettings: function() {},
    progressStart: function() {},
    progressSet: function(id, title, detail) { watch.progress.push([title, detail]); },
    progressDone: function() {},
    progressToolStart: function() {},
    progressSetContextSizes: function() {},
    sendError: function(id, message, callback) {
      watch.errors.push(message);
      if (callback) { callback(null); }
    },
    sendResponse: function(id, currentSettings, text, callback) {
      watch.responses.push(text);
      if (callback) { callback(); }
    },
    sendPreparedResponse: function(id, text, callback) {
      watch.responses.push(text);
      if (callback) { callback(null); }
    }
  };

  var tools = overrides.tools || {
    discoverPhoneTools: function(currentSettings, id, callback) { callback(null, [], {}); },
    runToolCalls: function(id, calls, map, callback) { callback([]); },
    formatToolCallLabel: function(call) { return call.name || 'tool'; }
  };
  var chatStore = overrides.chatStore || {
    saved: [],
    listChats: function() { return []; },
    getChat: function() { return null; },
    deleteChat: function() { return false; },
    deleteAllChats: function() {},
    saveChatHistory: function(id, messages) { this.saved.push(messages); return { id: id || 'saved-1', title: 'Saved' }; }
  };
  var endpointCache = {
    getCalls: [],
    rememberCalls: [],
    memory: {},
    get: function(endpoint, model) { return ''; },
    remember: function() { return true; }
  };

  var model = load.loadWithStubs(modelPath, {
    './settings': commonStub,
    './watch': watch,
    './tools': tools,
    './chat_store': chatStore,
    './endpoint_cache': endpointCache
  });
  return { model: model, settings: settings, watch: watch, tools: tools, chatStore: chatStore };
}

test.afterEach(function() {
  delete global.XMLHttpRequest;
  global.setTimeout = originalSetTimeout;
  global.clearTimeout = originalClearTimeout;
  opencodeSession.resetForTests();
  load.clearModule(modelPath);
});

test('validateModelResponse tolerates compatible common, audio, refusal, and tool-only shapes', function() {
  assert.equal(response.validateModelResponse({ choices: [{ message: { content: 'ok' } }] }, 'chat'), '');
  assert.equal(response.validateModelResponse({ output_text: 'ok' }, 'responses'), '');
  assert.equal(response.validateModelResponse({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }] }, 'responses'), '');
  assert.equal(response.validateModelResponse({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }, 'messages'), '');
  assert.equal(response.validateModelResponse({ choices: [{ message: { content: null, audio: { id: 'a', data: 'eA==' } } }] }, 'chat'), '');
  assert.equal(response.validateModelResponse({ choices: [{ message: { content: null, refusal: 'No' } }] }, 'chat'), '');
  assert.equal(response.validateModelResponse({ output: [{ type: 'message', content: [{ type: 'refusal', text: 'No' }] }] }, 'responses'), '');
  assert.equal(response.validateModelResponse({ content: [{ type: 'refusal', text: 'No' }] }, 'messages'), '');
  assert.equal(response.validateModelResponse({ choices: [{ message: { tool_calls: [{ id: 'c', type: 'function', function: { name: 'lookup', arguments: '{}' } }] } }] }, 'chat'), '');
  assert.equal(response.validateModelResponse({ output: [{ type: 'function_call', call_id: 'c', name: 'lookup', arguments: '{}' }] }, 'responses'), '');
  assert.equal(response.validateModelResponse({ content: [{ type: 'tool_use', id: 'c', name: 'lookup', input: {} }] }, 'messages'), '');
  assert.equal(response.validateModelResponse({ output: [] }, 'responses'), '');
  assert.equal(response.validateModelResponse({ choices: [] }, 'chat'), '');
  assert.equal(response.validateModelResponse({ content: [] }, 'messages'), '');
});

test('validateModelResponse rejects null, provider errors, and nested malformed fields', function() {
  assert.match(response.validateModelResponse(null, 'chat'), /Malformed/);
  assert.match(response.validateModelResponse('text', 'responses'), /Malformed/);
  assert.match(response.validateModelResponse([], 'messages'), /Malformed/);
  assert.match(response.validateModelResponse({ error: { message: 'bad key' } }, 'chat'), /Provider error: bad key/);
  assert.match(response.validateModelResponse({ error: 'denied' }, 'responses'), /Provider error: denied/);
  assert.match(response.validateModelResponse({ status: 'failed' }, 'responses'), /Provider error/);
  assert.match(response.validateModelResponse({}, 'responses'), /Malformed/);
  assert.match(response.validateModelResponse({ choices: 'bad' }, 'chat'), /choices/);
  assert.match(response.validateModelResponse({ choices: [null] }, 'chat'), /choices\[0\]/);
  assert.match(response.validateModelResponse({ choices: [{ message: 'bad' }] }, 'chat'), /message/);
  assert.match(response.validateModelResponse({ choices: [{ message: { content: [null] } }] }, 'chat'), /content\[0\]/);
  assert.match(response.validateModelResponse({ choices: [{ message: { content: [{ type: 'text', text: 4 }] } }] }, 'chat'), /text/);
  assert.match(response.validateModelResponse({ output: 'bad' }, 'responses'), /output/);
  assert.match(response.validateModelResponse({ output: [null] }, 'responses'), /output\[0\]/);
  assert.match(response.validateModelResponse({ output: [{ type: 'message', content: [{ type: 'output_text', text: 4 }] }] }, 'responses'), /text/);
  assert.match(response.validateModelResponse({ content: [{ type: 'text', text: 4 }] }, 'messages'), /text/);
  assert.match(response.validateModelResponse({ choices: [{ message: { tool_calls: [null] } }] }, 'chat'), /tool_calls\[0\]/);
  assert.match(response.validateModelResponse({ output_text: 4 }, 'responses'), /output_text/);
  assert.match(response.validateModelResponse({ choices: [] }, 'unknown'), /Unsupported response protocol/);
});

test('extraction normalizes chat, responses, and messages including refusal and thinking', function() {
  assert.equal(response.extractResponseText({ choices: [{ message: { content: 'chat text' } }] }), 'chat text');
  assert.equal(response.extractResponseText({ output: [{ type: 'reasoning', summary: [{ type: 'summary_text', text: 'r' }] }, { type: 'message', content: [{ type: 'output_text', text: 'response text' }] }] }), 'response text');
  assert.equal(response.extractResponseText({ content: [{ type: 'thinking', thinking: 'r' }, { type: 'text', text: 'messages text' }] }), 'messages text');
  assert.equal(response.extractRefusal({ output: [{ type: 'message', content: [{ type: 'refusal', text: 'Cannot.' }] }] }), 'Cannot.');
  assert.equal(response.extractRefusal({ content: [{ type: 'refusal', text: 'Messages no.' }] }), 'Messages no.');
  assert.equal(response.extractRefusal({ choices: [{ message: { refusal: 'Chat no.' } }] }), 'Chat no.');
  assert.equal(response.extractResponseThinking({ content: [{ type: 'thinking', thinking: 'Deep' }, { type: 'text', text: 'Answer' }] }), 'Deep');
  assert.equal(response.extractIncompleteReason({ choices: [{ finish_reason: 'length' }] }), 'length');
  assert.equal(response.extractIncompleteReason({ content: [], stop_reason: 'max_tokens' }), 'max_tokens');
  assert.equal(response.extractIncompleteReason({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }), 'max_output_tokens');
});

test('recovery predicates identify token exhaustion, content filters, audio, and tool calls', function() {
  assert.equal(response.isTokenExhausted({ choices: [{ finish_reason: 'length' }] }), true);
  assert.equal(response.isTokenExhausted({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }), true);
  assert.equal(response.isTokenExhausted({ stop_reason: 'max_tokens' }), true);
  assert.equal(response.isTokenExhausted({ status: 'incomplete' }), false);
  assert.equal(response.hasContentFilter({ choices: [{ finish_reason: 'content_filter' }] }), true);
  assert.equal(response.hasContentFilter({ status: 'incomplete', incomplete_details: { reason: 'content_filter' } }), true);
  assert.equal(response.hasContentFilter({ stop_reason: 'refusal' }), true);
  assert.equal(response.hasAudioResponse({ choices: [{ message: { audio: { data: 'x' } } }] }), true);
  assert.equal(response.hasAudioResponse({ output: [{ type: 'audio' }] }), true);
  assert.equal(response.findToolCalls({ choices: [{ message: { tool_calls: [{ function: { name: 'x' } }] } }] }), true);
  assert.equal(response.findToolCalls({ output: [{ type: 'function_call', name: 'x', arguments: '{}' }] }), true);
  assert.equal(response.findToolCalls({ content: [{ type: 'tool_use', name: 'x', input: {} }] }), true);
  assert.equal(response.findToolCalls({ output_text: '{"tool_calls":[{"name":"x","arguments":{}}]}' }), true);
  assert.equal(response.findToolCalls({ output_text: 'plain answer' }), false);
});

test('storableAssistantText removes partial marker and rejects empty or placeholder turns', function() {
  assert.equal(response.storableAssistantText('real answer'), 'real answer');
  assert.equal(response.storableAssistantText('partial answer\n\nResponse incomplete: continuation failed.'), 'partial answer');
  assert.equal(response.storableAssistantText(''), '');
  assert.equal(response.storableAssistantText('   '), '');
  assert.equal(response.storableAssistantText('No response text.'), '');
  assert.equal(response.storableAssistantText('Response incomplete: max_output_tokens'), '');
});

test('empty response performs one tool-free recovery and uses its answer', function() {
  var harness = createHarness();
  var recoveryBody;

  harness.model.requestCompletion(801, 'Hello');
  assert.equal(FakeXMLHttpRequest.instances.length, 1);
  FakeXMLHttpRequest.instances[0].respond(200, { output: [] });
  assert.equal(FakeXMLHttpRequest.instances.length, 2, 'empty response triggers one recovery request');
  recoveryBody = JSON.parse(FakeXMLHttpRequest.last().body);
  assert.equal(recoveryBody.tools, undefined, 'recovery sends no tool definitions');
  assert.match(common.safeJson(recoveryBody.input), /FINAL-ANSWER-ONLY RECOVERY/);

  FakeXMLHttpRequest.last().respond(200, { output_text: 'Recovered answer' });
  assert.deepEqual(harness.watch.responses, ['Recovered answer']);
  assert.equal(FakeXMLHttpRequest.instances.length, 2, 'only one recovery attempt is made');
});

test('token exhaustion preserves partial text, continues once, and combines answers', function() {
  var harness = createHarness({ settings: { Endpoint: 'https://api.example.test/v1/chat/completions', ApiMode: 'chat-completions' } });
  var recoveryBody;

  harness.model.requestCompletion(802, 'Long answer');
  FakeXMLHttpRequest.last().respond(200, {
    choices: [{ message: { content: 'Partial answer' }, finish_reason: 'length' }]
  });
  assert.equal(FakeXMLHttpRequest.instances.length, 2);
  recoveryBody = JSON.parse(FakeXMLHttpRequest.last().body);
  assert.equal(recoveryBody.tools, undefined);
  assert.ok(recoveryBody.messages.some(function(message) {
    return message.role === 'assistant' && message.content === 'Partial answer';
  }), 'partial assistant text is preserved in recovery conversation');
  assert.match(common.safeJson(recoveryBody.messages), /CONTINUE-ONLY RECOVERY/);
  assert.match(common.safeJson(recoveryBody.messages), /Do not call or request any tools/);

  FakeXMLHttpRequest.last().respond(200, { choices: [{ message: { content: ' continued' }, finish_reason: 'stop' }] });
  assert.deepEqual(harness.watch.responses, ['Partial answer continued']);
  assert.equal(FakeXMLHttpRequest.instances.length, 2);
});

test('failed continuation marks partial response and stores no placeholder history', function() {
  var harness = createHarness({ settings: { Endpoint: 'https://api.example.test/v1/chat/completions', ApiMode: 'chat-completions' } });
  var nextBody;

  harness.model.requestCompletion(803, 'Question');
  FakeXMLHttpRequest.last().respond(200, {
    choices: [{ message: { content: 'Partial only' }, finish_reason: 'length' }]
  });
  FakeXMLHttpRequest.last().respond(401, 'continuation rejected');
  assert.equal(harness.watch.responses.length, 1);
  assert.ok(harness.watch.responses[0].indexOf('Partial only') === 0);
  assert.match(harness.watch.responses[0], /Response incomplete: continuation failed/);

  harness.model.requestCompletion(804, 'Next');
  nextBody = JSON.parse(FakeXMLHttpRequest.last().body);
  assert.deepEqual(nextBody.messages.slice(1), [
    { role: 'user', content: 'Question' },
    { role: 'assistant', content: 'Partial only' },
    { role: 'user', content: 'Next' }
  ]);
});

test('recovery never triggers tools when continuation requests one', function() {
  var calls = [];
  var tools = {
    discoverPhoneTools: function(currentSettings, id, callback) {
      callback(null, [{ name: 'pebble_timeline_create_pin', description: 'Create', parameters: { type: 'object', properties: {} } }], {
        pebble_timeline_create_pin: { kind: 'builtin', parameters: { type: 'object', properties: {} } }
      });
    },
    runToolCalls: function(id, toolCalls, map, callback) {
      calls.push(toolCalls);
      callback(toolCalls.map(function(call) {
        return { id: call.id, call_id: call.call_id, name: call.name, result: '{}' };
      }));
    },
    formatToolCallLabel: function(call) { return call.name; }
  };
  var harness = createHarness({
    settings: { MaxToolCalls: 2 },
    tools: tools
  });
  var recoveryBody;

  harness.model.requestCompletion(805, 'Do thing');
  FakeXMLHttpRequest.last().respond(200, { output: [] });
  recoveryBody = JSON.parse(FakeXMLHttpRequest.last().body);
  assert.equal(recoveryBody.tools, undefined, 'recovery request has no tool definitions');
  FakeXMLHttpRequest.last().respond(200, {
    output: [{ type: 'function_call', call_id: 'call-1', name: 'pebble_timeline_create_pin', arguments: '{}' }]
  });
  assert.equal(calls.length, 0, 'continuation tool request never executes');
  assert.match(harness.watch.responses[0], /No additional actions were run/);
  assert.equal(FakeXMLHttpRequest.instances.length, 2);
});

test('recovery after trimmed history keeps the adjusted turn boundary and refuses to drop the question', function() {
  var harness = createHarness({
    settings: {
      Endpoint: 'https://api.example.test/v1/chat/completions',
      ApiMode: 'chat-completions',
      ModelCompatibility: 'standard',
      ContextWindow: 200,
      MaxOutputTokens: 20
    }
  });
  var question = 'QUESTION ' + new Array(300).join('q');
  var partial = new Array(200).join('p');
  var firstBody;

  harness.model.requestCompletion(811, 'Warm one');
  FakeXMLHttpRequest.last().respond(200, {
    choices: [{ message: { content: new Array(200).join('a') }, finish_reason: 'stop' }]
  });
  harness.model.requestCompletion(812, 'Warm two');
  FakeXMLHttpRequest.last().respond(200, {
    choices: [{ message: { content: new Array(200).join('b') }, finish_reason: 'stop' }]
  });

  FakeXMLHttpRequest.reset();
  harness.watch.responses = [];
  harness.model.requestCompletion(813, question);
  firstBody = JSON.parse(FakeXMLHttpRequest.last().body);
  assert.equal(firstBody.messages.length, 2, 'history is trimmed before the first request');
  assert.equal(firstBody.messages[1].content, question);

  FakeXMLHttpRequest.last().respond(200, {
    choices: [{ message: { content: partial }, finish_reason: 'length' }]
  });
  assert.equal(FakeXMLHttpRequest.instances.length, 1,
    'recovery is not sent when the protected question and partial answer cannot fit');
  assert.equal(harness.watch.responses.length, 1);
  assert.ok(harness.watch.responses[0].indexOf(partial) === 0);
  assert.match(harness.watch.responses[0], /Response incomplete: continuation failed/);
  assert.equal(harness.settings._turnStart, undefined, 'boundary adjustment does not mutate original settings');
});

test('refusal, content filter, tool calls, audio, and context audio skip recovery', function() {
  var harness = createHarness();

  harness.model.requestCompletion(806, 'Refuse');
  FakeXMLHttpRequest.last().respond(200, {
    output: [{ type: 'message', content: [{ type: 'refusal', text: 'No.' }] }]
  });
  assert.equal(FakeXMLHttpRequest.instances.length, 1);
  assert.deepEqual(harness.watch.responses, ['No.']);

  harness = createHarness();
  harness.model.requestCompletion(807, 'Filter');
  FakeXMLHttpRequest.last().respond(200, {
    choices: [{ message: { content: '' }, finish_reason: 'content_filter' }]
  });
  assert.equal(FakeXMLHttpRequest.instances.length, 1);
  assert.deepEqual(harness.watch.responses, ['No response text.']);

  harness = createHarness({ settings: { Endpoint: 'https://api.example.test/v1/chat/completions', ApiMode: 'chat-completions' } });
  harness.model.requestCompletion(808, 'Audio');
  FakeXMLHttpRequest.last().respond(200, {
    choices: [{ message: { content: null, audio: { id: 'a1', data: 'eA==' } }, finish_reason: 'stop' }]
  });
  assert.equal(FakeXMLHttpRequest.instances.length, 1);
});

test('empty recovery continuation without text uses fallback exactly once and skips empty history', function() {
  var harness = createHarness();

  harness.model.requestCompletion(809, 'Empty');
  FakeXMLHttpRequest.last().respond(200, { output: [] });
  FakeXMLHttpRequest.last().respond(200, { output: [] });
  assert.equal(FakeXMLHttpRequest.instances.length, 2, 'no recursive recovery');
  assert.deepEqual(harness.watch.responses, ['No response text.']);

  harness.model.requestCompletion(810, 'Fresh');
  var body = JSON.parse(FakeXMLHttpRequest.last().body);
  assert.deepEqual(body.input.slice(1), [
    { role: 'user', content: [{ type: 'input_text', text: 'Fresh' }] }
  ], 'placeholder reply is not stored in history');
});
