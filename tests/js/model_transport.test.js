'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var path = require('node:path');
var common = require('../../src/pkjs/settings');
var modelTransport = require('../../src/pkjs/model_transport');
var responseStream = require('../../src/pkjs/response_stream');
var FakeXMLHttpRequest = require('./helpers/fake_xhr');
var installFakeTimers = require('./helpers/fake_timers');
var load = require('./helpers/load_with_stubs');
var opencodeSession = require('../../src/pkjs/opencode_session');

var modelPath = path.resolve(__dirname, '../../src/pkjs/model');
var originalSetTimeout = global.setTimeout;
var originalClearTimeout = global.clearTimeout;

function createHarness(overrides) {
  overrides = overrides || {};
  FakeXMLHttpRequest.reset();
  opencodeSession.resetForTests();
  global.XMLHttpRequest = FakeXMLHttpRequest;
  if (!overrides.useGlobalTimers) {
    global.setTimeout = function(callback) { callback(); };
  }

  var settings = common.extend(common.DEFAULT_SETTINGS, {
    Endpoint: 'https://api.example.test/v1/responses',
    ApiKey: 'test-key',
    Model: 'test-model',
    MaxToolCalls: 0
  });
  Object.keys(overrides.settings || {}).forEach(function(key) {
    settings[key] = overrides.settings[key];
  });

  var logs = [];
  var commonStub = {};
  Object.keys(common).forEach(function(key) { commonStub[key] = common[key]; });
  commonStub.loadSettings = function() { return settings; };
  commonStub.logDebug = function(message) { logs.push(String(message)); };

  var currentRequest = null;
  var trackedXhrs = {};
  var watch = {
    errors: [],
    retryAvailableErrors: [],
    responses: [],
    preparedResponses: [],
    progress: [],
    previews: [],
    canceledRequestIds: [],
    finishedRequestIds: [],
    beginRequestLifecycle: function(id) { currentRequest = id; trackedXhrs[id] = trackedXhrs[id] || []; },
    finishRequestLifecycle: function(id) { watch.finishedRequestIds.push(id); },
    cancelRequestLifecycle: function(id) {
      var requests;
      var i;
      if (id !== currentRequest) { return false; }
      currentRequest = null;
      watch.canceledRequestIds.push(id);
      requests = (trackedXhrs[id] || []).slice();
      delete trackedXhrs[id];
      for (i = 0; i < requests.length; i += 1) { requests[i].abort(); }
      return true;
    },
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
    progressSet: function() {},
    progressDone: function() {},
    progressToolStart: function() {},
    progressSetContextSizes: function() {},
    startMetrics: function() {},
    previewResponse: function(id, currentSettings, text) { watch.previews.push(text); },
    sendError: function(id, message, callback, retryAvailable) {
      watch.errors.push(message);
      watch.retryAvailableErrors.push(retryAvailable === true);
      if (callback) { callback(null); }
    },
    sendResponse: function(id, currentSettings, text, callback) {
      watch.responses.push(text);
      if (callback) { callback(); }
    },
    sendPreparedResponse: function(id, text, callback) {
      watch.preparedResponses.push(text);
      watch.responses.push(text);
      if (callback) { callback(null); }
    }
  };

  var tools = overrides.tools || (overrides.createTools && overrides.createTools(watch)) || {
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
    saveChatHistory: function(id, messages) {
      this.saved.push(messages);
      return { id: id || 'saved-1', title: 'Saved' };
    }
  };
  var endpointCache = overrides.endpointCache || {
    getCalls: [],
    rememberCalls: [],
    memory: {},
    get: function(endpoint, model) {
      this.getCalls.push({ endpoint: endpoint, model: model });
      return Object.prototype.hasOwnProperty.call(this.memory, model) ? this.memory[model] : '';
    },
    remember: function(endpoint, model, protocol) {
      this.rememberCalls.push({ endpoint: endpoint, model: model, protocol: protocol });
      this.memory[model] = protocol;
      return true;
    }
  };

  var model = load.loadWithStubs(modelPath, {
    './settings': commonStub,
    './watch': watch,
    './tools': tools,
    './chat_store': chatStore,
    './endpoint_cache': endpointCache
  });

  return {
    model: model,
    settings: settings,
    watch: watch,
    tools: tools,
    chatStore: chatStore,
    endpointCache: endpointCache,
    logs: logs
  };
}

test.afterEach(function() {
  delete global.XMLHttpRequest;
  delete global.validateModelResponse;
  delete global.recoverModelResponse;
  delete global.fitRequestContext;
  global.setTimeout = originalSetTimeout;
  global.clearTimeout = originalClearTimeout;
});

test('UTF-8 byte length, finish sanitization, metrics formatting, and usage extraction', function() {
  assert.equal(modelTransport.utf8ByteLength('a'), 1);
  assert.equal(modelTransport.utf8ByteLength('\u00e9'), 2);
  assert.equal(modelTransport.utf8ByteLength('\u4f60'), 3);
  assert.equal(modelTransport.utf8ByteLength('\ud83d\ude00'), 4);
  assert.equal(modelTransport.utf8ByteLength('a\ud83d\ude00\u4f60'), 8);

  assert.equal(modelTransport.sanitizeFinishReason('stop\nsecret\u0000value'), 'stop_secret_value');
  assert.equal(modelTransport.sanitizeFinishReason(' tool_calls '), 'tool_calls');

  var usage = modelTransport.extractUsage({
    usage: {
      input_tokens: 12,
      output_tokens: 5,
      input_tokens_details: { cached_tokens: 3 }
    }
  });
  assert.deepEqual(usage, { inputTokens: 12, outputTokens: 5, cachedTokens: 3 });
  assert.deepEqual(modelTransport.extractUsage({
    usage: { prompt_tokens: 9, completion_tokens: 4 }
  }), { inputTokens: 9, outputTokens: 4, cachedTokens: 0 });

  var line = modelTransport.formatMetrics({
    modelMs: 42,
    status: 200,
    finish: 'stop\ninjected',
    bytes: 17,
    responseBytes: 23,
    inputTokens: 12,
    outputTokens: 5,
    cachedTokens: 3,
    retries: 2
  });
  assert.match(line, /^performance modelMs=42 /);
  assert.match(line, /finish=stop_injected/);
  assert.doesNotMatch(line, /\n/);
  assert.match(line, /bytes=17/);
  assert.match(line, /responseBytes=23/);
  assert.match(line, /inputTokens=12/);
  assert.match(line, /outputTokens=5/);
  assert.match(line, /cachedTokens=3/);
  assert.match(line, /retries=2/);
});

test('stream and max-token capability caches are scoped per provider and model with TTL', function() {
  var runtime = modelTransport.createRuntime();
  var now = 100000;
  var providerA = { Endpoint: 'https://a.example.test/v1/responses', Model: 'model-one', MainProviderId: 'p1' };
  var providerASame = { Endpoint: 'https://a.example.test/v1/chat/completions', Model: 'model-one', MainProviderId: 'p1' };
  var providerAOtherModel = { Endpoint: 'https://a.example.test/v1/responses', Model: 'model-two', MainProviderId: 'p1' };
  var providerB = { Endpoint: 'https://b.example.test/v1/responses', Model: 'model-one', MainProviderId: 'p2' };

  runtime.markStreamUnsupported(providerA, now);
  assert.equal(runtime.streamUnsupported(providerA, now + 1000), true);
  assert.equal(runtime.streamUnsupported(providerASame, now + 1000), true);
  assert.equal(runtime.streamUnsupported(providerAOtherModel, now + 1000), false);
  assert.equal(runtime.streamUnsupported(providerB, now + 1000), false);
  assert.equal(runtime.streamUnsupported(providerA, now + modelTransport.STREAM_SUPPORT_TTL_MS + 1), false);

  runtime.markMaxTokensFallback(providerA, now);
  assert.equal(runtime.maxTokensFallback(providerASame, now + 1000), true);
  assert.equal(runtime.maxTokensFallback(providerAOtherModel, now + 1000), false);
  assert.equal(runtime.maxTokensFallback(providerB, now + 1000), false);
  assert.equal(runtime.maxTokensFallback(providerA, now + modelTransport.MAX_TOKENS_FALLBACK_TTL_MS + 1), false);
});

test('error classifiers distinguish transient, protocol, tools, reasoning, context, and token errors', function() {
  assert.equal(modelTransport.isTransientStatus(500), true);
  assert.equal(modelTransport.isTransientStatus(429), true);
  assert.equal(modelTransport.isTransientStatus(400), false);

  assert.equal(modelTransport.isProtocolEndpointUnsupported(404, 'not found'), false);
  assert.equal(modelTransport.isProtocolEndpointUnsupported(404, 'model not found'), false);
  assert.equal(modelTransport.isProtocolEndpointUnsupported(404, 'unknown endpoint /chat/completions'), true);
  assert.equal(modelTransport.isProtocolEndpointUnsupported(404, 'endpoint not found'), true);
  assert.equal(modelTransport.isProtocolEndpointUnsupported(405, ''), true);
  assert.equal(modelTransport.isProtocolEndpointUnsupported(400, 'unsupported endpoint /responses'), true);
  assert.equal(modelTransport.isProtocolEndpointUnsupported(500, 'internal server error'), false);
  assert.equal(modelTransport.isProtocolEndpointUnsupported(500, 'unsupported endpoint /responses'), false);
  assert.equal(modelTransport.isProtocolEndpointUnsupported(400, 'native tools unsupported'), false);
  assert.equal(modelTransport.isProtocolEndpointUnsupported(404, 'unknown endpoint /v1/responses'), true);
  assert.equal(modelTransport.isProtocolEndpointUnsupported(404, 'Cannot POST /v1/messages'), true);
  assert.equal(modelTransport.isProtocolEndpointUnsupported(400, 'POST /v1/responses not supported'), true);
  assert.equal(modelTransport.isProtocolEndpointUnsupported(404, JSON.stringify({
    error: 'model not found',
    path: '/v1/responses'
  })), false);
  assert.equal(modelTransport.isProtocolEndpointUnsupported(404, JSON.stringify({
    path: '/v1/responses',
    error: 'model not found'
  })), false);
  assert.equal(modelTransport.isProtocolEndpointUnsupported(404,
    'endpoint /v1/responses: model not found'), false);
  assert.equal(modelTransport.isProtocolEndpointUnsupported(400, 'invalid tool arguments for /v1/messages'), false);
  assert.equal(modelTransport.isProtocolEndpointUnsupported(422, 'invalid image_url'), false);
  assert.equal(modelTransport.isProtocolEndpointUnsupported(400, 'tools unsupported on this endpoint'), false);

  assert.equal(modelTransport.isToolsUnsupportedError(400, 'native tools unsupported', true), true);
  assert.equal(modelTransport.isToolsUnsupportedError(400, 'no native tools', true), true);
  assert.equal(modelTransport.isToolsUnsupportedError(400, 'unsupported tools', true), true);
  assert.equal(modelTransport.isToolsUnsupportedError(400, 'unsupported tools', false), false);
  assert.equal(modelTransport.isToolsUnsupportedError(400, "invalid tools[0].function.parameters", true), false);
  assert.equal(modelTransport.isToolsUnsupportedError(400, 'invalid tool arguments', true), false);
  assert.equal(modelTransport.isToolsUnsupportedError(400, 'invalid model request', true), false);

  assert.equal(modelTransport.classifyReasoningError(422, 'unsupported summary'), 'summary');
  assert.equal(modelTransport.classifyReasoningError(400, "Unsupported parameter: 'reasoning.effort'"), 'effort');
  assert.equal(modelTransport.classifyReasoningError(422, 'unsupported reasoning'), 'all');
  assert.equal(modelTransport.classifyReasoningError(400, 'invalid request body'), '');

  assert.equal(modelTransport.isUnsupportedMaxCompletionTokensError(400,
    "Unsupported parameter: 'max_completion_tokens'"), true);
  assert.equal(modelTransport.isUnsupportedMaxCompletionTokensError(400, 'bad model'), false);

  assert.equal(modelTransport.isContextOverflowError(400,
    'maximum context length exceeded: 200000 tokens'), true);
  assert.equal(modelTransport.isContextOverflowError(413, 'prompt is too long'), true);
  assert.equal(modelTransport.isContextOverflowError(400, 'invalid model'), false);
});

test('Responses stream preview safety and terminal missing-text fallback', function() {
  var previews = [];
  var stream = responseStream.create(function(text) { previews.push(text); }, 'responses');
  var safeDelta = new Array(41).join('a');
  var source = 'data: ' + JSON.stringify({
    type: 'response.output_text.delta',
    delta: safeDelta
  }) + '\n\n';
  stream.read(source, false);
  assert.deepEqual(previews, [safeDelta]);

  source += 'data: ' + JSON.stringify({
    type: 'response.output_text.delta',
    delta: '<tag>'
  }) + '\n\n';
  stream.read(source, false);
  source += 'data: ' + JSON.stringify({
    type: 'response.output_text.delta',
    delta: new Array(301).join('b')
  }) + '\n\n';
  stream.read(source, false);
  assert.equal(previews.length, 1, 'preview stops once markup appears');

  source += 'data: ' + JSON.stringify({
    type: 'response.completed',
    response: {
      id: 'resp_1',
      status: 'completed',
      usage: { input_tokens: 4, output_tokens: 2 }
    }
  }) + '\n\n';
  var result = stream.read(source, true);
  assert.equal(result.output_text, safeDelta + '<tag>' + new Array(301).join('b'));
  assert.equal(result.usage.input_tokens, 4);
});

test('Responses stream suppresses preview for trailing surrogate and incomplete terminal', function() {
  var previews = [];
  var stream = responseStream.create(function(text) { previews.push(text); }, 'responses');
  var source = 'data: ' + JSON.stringify({
    type: 'response.output_text.delta',
    delta: new Array(33).join('x') + '\ud83d'
  }) + '\n\n';
  stream.read(source, false);
  assert.deepEqual(previews, []);
  source += 'data: ' + JSON.stringify({
    type: 'response.output_text.delta',
    delta: '\ude00'
  }) + '\n\n';
  stream.read(source, false);
  assert.equal(previews.length, 1);

  var incomplete = responseStream.create(function() {}, 'responses');
  var partialSource = 'data: ' + JSON.stringify({
    type: 'response.output_text.delta',
    delta: 'partial'
  }) + '\n\n';
  incomplete.read(partialSource, false);
  assert.equal(incomplete.read(partialSource, true), null);
});

test('Chat SSE accumulates content, skips reasoning, and requires a terminal marker', function() {
  var previews = [];
  var stream = responseStream.create(function(text) { previews.push(text); }, 'chat');
  var source = 'data: ' + JSON.stringify({
    choices: [{ delta: { content: 'Hello ' } }]
  }) + '\n\n';
  stream.read(source, false);
  source += 'data: ' + JSON.stringify({
    choices: [{ delta: { reasoning_content: 'secret reasoning', content: 'world, this reply is long enough to preview' } }]
  }) + '\n\n';
  stream.read(source, false);
  source += 'data: ' + JSON.stringify({
    choices: [{ delta: {}, finish_reason: 'stop' }],
    usage: { prompt_tokens: 6, completion_tokens: 2 }
  }) + '\n\ndata: [DONE]\n\n';
  var result = stream.read(source, true);
  assert.equal(result.choices[0].message.content, 'Hello world, this reply is long enough to preview');
  assert.equal(result.usage.prompt_tokens, 6);
  assert.deepEqual(previews, ['Hello world, this reply is long enough to preview']);

  var unfinished = responseStream.create(function() {}, 'chat');
  var unfinishedSource = 'data: ' + JSON.stringify({
    choices: [{ delta: { content: 'cut off' } }]
  }) + '\n\n';
  unfinished.read(unfinishedSource, false);
  assert.equal(unfinished.read(unfinishedSource, true), null);

  var doneOnly = responseStream.create(function() {}, 'chat');
  doneOnly.read('data: [DONE]\n\n', false);
  assert.equal(doneOnly.read('data: [DONE]\n\n', true), null);
});

test('Chat SSE with only [DONE] falls back to one buffered request', function() {
  var harness = createHarness({ settings: {
    Endpoint: 'https://api.example.test/v1/chat/completions',
    ApiMode: 'chat-completions',
    StreamResponses: true,
    MaxToolCalls: 0
  } });
  harness.model.requestCompletion(806, 'Hello');
  var streamed = FakeXMLHttpRequest.instances[0];
  assert.equal(JSON.parse(streamed.body).stream, true);
  streamed.respond(200, 'data: [DONE]\n\n');
  assert.equal(FakeXMLHttpRequest.instances.length, 2, 'empty [DONE] stream retries buffered');
  var buffered = FakeXMLHttpRequest.instances[1];
  assert.equal(buffered.url, streamed.url);
  assert.equal(JSON.parse(buffered.body).stream, undefined);
  buffered.respond(200, { choices: [{ message: { content: 'Buffered answer' } }] });
  assert.deepEqual(harness.watch.responses, ['Buffered answer']);
});

test('Chat SSE streaming request sends stream true and delivers streamed answer', function() {
  var harness = createHarness({ settings: {
    Endpoint: 'https://api.example.test/v1/chat/completions',
    ApiMode: 'chat-completions',
    StreamResponses: true,
    MaxToolCalls: 0
  } });
  harness.model.requestCompletion(801, 'Hello');
  var xhr = FakeXMLHttpRequest.last();
  assert.equal(JSON.parse(xhr.body).stream, true);
  xhr.status = 200;
  xhr.responseText = 'data: ' + JSON.stringify({
    choices: [{ delta: { content: 'Streamed chat answer ' } }]
  }) + '\n\n' + 'data: ' + JSON.stringify({
    choices: [{ delta: { content: 'that is long enough for preview' } }]
  }) + '\n\n';
  xhr.onprogress();
  xhr.respond(200, xhr.responseText + 'data: ' + JSON.stringify({
    choices: [{ delta: {}, finish_reason: 'stop' }]
  }) + '\n\ndata: [DONE]\n\n');
  assert.deepEqual(harness.watch.responses, ['Streamed chat answer that is long enough for preview']);
  assert.ok(harness.watch.previews.length >= 1);
});

test('Responses streaming terminal missing text uses accumulated delta text', function() {
  var harness = createHarness({ settings: {
    StreamResponses: true,
    MaxToolCalls: 0
  } });
  harness.model.requestCompletion(802, 'Hello');
  var xhr = FakeXMLHttpRequest.last();
  assert.equal(JSON.parse(xhr.body).stream, true);
  var prefix = 'data: ' + JSON.stringify({
    type: 'response.output_text.delta',
    delta: 'Recovered streamed answer'
  }) + '\n\n';
  xhr.status = 200;
  xhr.responseText = prefix;
  xhr.onprogress();
  xhr.respond(200, prefix + 'data: ' + JSON.stringify({
    type: 'response.completed',
    response: { id: 'resp_2', status: 'completed' }
  }) + '\n\n');
  assert.deepEqual(harness.watch.responses, ['Recovered streamed answer']);
});

test('stream rejection disables stream for provider and model with fallback, scoped across models', function() {
  var harness = createHarness({ settings: {
    ApiMode: 'responses',
    StreamResponses: true,
    MaxToolCalls: 0
  } });
  harness.model.requestCompletion(803, 'First');
  var first = FakeXMLHttpRequest.instances[0];
  assert.equal(JSON.parse(first.body).stream, true);
  first.respond(400, 'stream option not supported');
  var retry = FakeXMLHttpRequest.instances[1];
  assert.equal(retry.url, first.url);
  assert.equal(JSON.parse(retry.body).stream, undefined);
  retry.respond(200, { output_text: 'Buffered answer' });
  assert.deepEqual(harness.watch.responses, ['Buffered answer']);

  harness.model.requestCompletion(804, 'Second');
  var sameProviderModel = FakeXMLHttpRequest.last();
  assert.equal(JSON.parse(sameProviderModel.body).stream, undefined,
    'subsequent request for same provider and model skips streaming');
  sameProviderModel.respond(200, { output_text: 'Second answer' });

  harness.settings.Model = 'different-model';
  harness.model.requestCompletion(805, 'Third');
  var otherModel = FakeXMLHttpRequest.last();
  assert.equal(JSON.parse(otherModel.body).stream, true,
    'different model still attempts streaming');
  otherModel.respond(200, { output_text: 'Third answer' });
  assert.deepEqual(harness.watch.responses, ['Buffered answer', 'Second answer', 'Third answer']);
});

test('HTTP 500 retries same endpoint once before failing without protocol rotation', function() {
  var success = createHarness();
  success.model.requestCompletion(810, 'Hello');
  var first = FakeXMLHttpRequest.instances[0];
  first.respond(500, 'temporary failure');
  var second = FakeXMLHttpRequest.instances[1];
  assert.equal(second.url, first.url, '500 retried on same endpoint first');
  assert.deepEqual(second.headers, first.headers);
  second.respond(200, { output_text: 'Recovered' });
  assert.deepEqual(success.watch.responses, ['Recovered']);
  assert.deepEqual(success.endpointCache.rememberCalls, [
    { endpoint: 'https://api.example.test/v1/responses', model: 'test-model', protocol: 'responses' }
  ]);

  var failure = createHarness();
  failure.model.requestCompletion(811, 'Hello');
  FakeXMLHttpRequest.instances[0].respond(500, 'failure one');
  assert.equal(FakeXMLHttpRequest.instances.length, 2);
  assert.equal(FakeXMLHttpRequest.instances[1].url, FakeXMLHttpRequest.instances[0].url);
  FakeXMLHttpRequest.instances[1].respond(500, 'failure two');
  assert.equal(FakeXMLHttpRequest.instances.length, 2, 'no rotation on generic 500');
  assert.deepEqual(failure.watch.errors, ['HTTP 500: failure two']);
  assert.deepEqual(failure.endpointCache.rememberCalls, []);
});

test('Auto rotates only for protocol-specific endpoint errors and avoids generic 400/404 rotation', function() {
  var harness = createHarness();
  harness.model.requestCompletion(812, 'Hello');
  var first = FakeXMLHttpRequest.instances[0];
  first.respond(404, 'unknown endpoint /v1/responses');
  assert.equal(FakeXMLHttpRequest.instances.length, 2);
  var second = FakeXMLHttpRequest.instances[1];
  assert.equal(second.url, 'https://api.example.test/v1/chat/completions');
  second.respond(200, { choices: [{ message: { content: 'Chat works' } }] });
  assert.deepEqual(harness.watch.responses, ['Chat works']);
  assert.deepEqual(harness.endpointCache.rememberCalls, [
    { endpoint: 'https://api.example.test/v1/responses', model: 'test-model', protocol: 'chat-completions' }
  ]);

  var generic = createHarness();
  generic.model.requestCompletion(813, 'Hello');
  FakeXMLHttpRequest.instances[0].respond(400, 'bad request');
  assert.equal(FakeXMLHttpRequest.instances.length, 1, 'generic 400 does not rotate');
  assert.deepEqual(generic.watch.errors, ['HTTP 400: bad request']);

  var ordinaryNotFound = createHarness();
  ordinaryNotFound.model.requestCompletion(814, 'Hello');
  FakeXMLHttpRequest.instances[0].respond(404, 'not found');
  assert.equal(FakeXMLHttpRequest.instances.length, 1, 'ordinary 404 stays terminal');
  assert.deepEqual(ordinaryNotFound.watch.errors, ['HTTP 404: not found']);
});

test('specific native tool unsupported errors trigger text fallback; schema errors stay terminal', function() {
  function nativeTools() {
    return {
      discoverPhoneTools: function(settings, id, callback) {
        callback(null, [{ name: 'lookup', description: 'Lookup', parameters: { type: 'object', properties: {} } }], {
          lookup: { kind: 'builtin', parameters: { type: 'object', properties: {} } }
        });
      },
      runToolCalls: function(id, calls, map, callback) { callback([]); },
      formatToolCallLabel: function(call) { return call.name || 'tool'; }
    };
  }

  var unsupported = createHarness({ settings: { MaxToolCalls: 2 }, tools: nativeTools() });
  unsupported.model.requestCompletion(823, 'Use lookup');
  var firstBody = JSON.parse(FakeXMLHttpRequest.instances[0].body);
  assert.ok(firstBody.tools && firstBody.tools.length);
  FakeXMLHttpRequest.instances[0].respond(400,
    'Unsupported parameter "tools": function tools are not supported');
  assert.equal(FakeXMLHttpRequest.instances.length, 2, 'specific unsupported tools retries text mode');
  var fallbackBody = JSON.parse(FakeXMLHttpRequest.instances[1].body);
  assert.equal(fallbackBody.tools, undefined);
  FakeXMLHttpRequest.instances[1].respond(200, { output_text: 'Fallback answer' });
  assert.deepEqual(unsupported.watch.responses, ['Fallback answer']);

  var invalidSchema = createHarness({ settings: { MaxToolCalls: 2 }, tools: nativeTools() });
  invalidSchema.model.requestCompletion(824, 'Use lookup');
  FakeXMLHttpRequest.instances[0].respond(400, 'Invalid tools[0].function.parameters');
  assert.equal(FakeXMLHttpRequest.instances.length, 1, 'invalid tool schema is not treated as unsupported tools');
  assert.deepEqual(invalidSchema.watch.errors, ['HTTP 400: Invalid tools[0].function.parameters']);

  var invalidArgs = createHarness({ settings: { MaxToolCalls: 2 }, tools: nativeTools() });
  invalidArgs.model.requestCompletion(825, 'Use lookup');
  FakeXMLHttpRequest.instances[0].respond(400, 'invalid tool arguments');
  assert.equal(FakeXMLHttpRequest.instances.length, 1, 'invalid tool arguments is not treated as unsupported tools');
  assert.deepEqual(invalidArgs.watch.errors, ['HTTP 400: invalid tool arguments']);
});

test('no protocol rotation after tool execution', function() {
  var toolCalls = 0;
  var tools = {
    discoverPhoneTools: function(settings, id, callback) {
      callback(null, [{ name: 'lookup', description: 'Lookup', parameters: { type: 'object', properties: {} } }], {
        lookup: { kind: 'builtin', parameters: { type: 'object', properties: {} } }
      });
    },
    runToolCalls: function(id, calls, map, callback) {
      toolCalls += 1;
      callback([{ id: calls[0].id, call_id: calls[0].call_id, name: 'lookup', result: 'r' }]);
    },
    formatToolCallLabel: function(call) { return call.name || 'tool'; }
  };
  var harness = createHarness({ settings: { MaxToolCalls: 2 }, tools: tools });
  harness.model.requestCompletion(820, 'Use tool');
  FakeXMLHttpRequest.instances[0].respond(200, {
    output: [{ type: 'function_call', call_id: 'call-1', name: 'lookup', arguments: '{}' }]
  });
  assert.equal(toolCalls, 1);
  assert.equal(FakeXMLHttpRequest.instances.length, 2);
  var followUp = FakeXMLHttpRequest.instances[1];
  assert.equal(followUp.url, 'https://api.example.test/v1/responses');
  followUp.respond(404, 'endpoint missing');
  assert.equal(FakeXMLHttpRequest.instances.length, 2, 'no rotation after tools started');
  assert.deepEqual(harness.watch.errors, ['HTTP 404: endpoint missing']);
});

test('specific reasoning errors retry; generic 400 is not treated as reasoning rejection', function() {
  var generic = createHarness({ settings: { ShowThinking: true, MaxToolCalls: 0 } });
  generic.model.requestCompletion(830, 'Reason');
  FakeXMLHttpRequest.instances[0].respond(400, 'bad request');
  assert.equal(FakeXMLHttpRequest.instances.length, 1);
  assert.deepEqual(generic.watch.errors, ['HTTP 400: bad request']);

  var effort = createHarness({ settings: {
    ShowThinking: true,
    ReasoningEffort: 'low',
    MaxToolCalls: 0
  } });
  effort.model.requestCompletion(831, 'Reason');
  FakeXMLHttpRequest.instances[0].respond(422, "Unsupported parameter: 'reasoning.effort'");
  assert.equal(FakeXMLHttpRequest.instances.length, 2);
  var retryReasoning = JSON.parse(FakeXMLHttpRequest.instances[1].body).reasoning;
  assert.equal(retryReasoning.summary, 'auto');
  assert.equal(retryReasoning.effort, undefined);
  FakeXMLHttpRequest.instances[1].respond(200, { output_text: 'Answer' });
  assert.deepEqual(effort.watch.responses, ['Answer']);
});

test('max_completion_tokens rejection falls back to max_tokens scoped by provider and model', function() {
  var harness = createHarness({ settings: {
    Endpoint: 'https://api.example.test/v1/chat/completions',
    ApiMode: 'chat-completions',
    MaxOutputTokens: 300,
    MaxToolCalls: 0
  } });
  harness.model.requestCompletion(840, 'Hello');
  var firstBody = JSON.parse(FakeXMLHttpRequest.instances[0].body);
  assert.equal(firstBody.max_completion_tokens, 300);
  FakeXMLHttpRequest.instances[0].respond(400,
    "Unsupported parameter: 'max_completion_tokens'");
  assert.equal(FakeXMLHttpRequest.instances.length, 2);
  var retryBody = JSON.parse(FakeXMLHttpRequest.instances[1].body);
  assert.equal(retryBody.max_tokens, 300);
  assert.equal(retryBody.max_completion_tokens, undefined);
  FakeXMLHttpRequest.instances[1].respond(200, { choices: [{ message: { content: 'Chat answer' } }] });
  assert.deepEqual(harness.watch.responses, ['Chat answer']);

  harness.model.requestCompletion(841, 'Again');
  var rememberedBody = JSON.parse(FakeXMLHttpRequest.last().body);
  assert.equal(rememberedBody.max_tokens, 300);
  assert.equal(rememberedBody.max_completion_tokens, undefined);
  FakeXMLHttpRequest.last().respond(200, { choices: [{ message: { content: 'Again answer' } }] });

  harness.settings.Model = 'other-model';
  harness.model.requestCompletion(842, 'Other');
  var otherBody = JSON.parse(FakeXMLHttpRequest.last().body);
  assert.equal(otherBody.max_completion_tokens, 300, 'fallback is scoped by model');
  assert.equal(otherBody.max_tokens, undefined);
  FakeXMLHttpRequest.last().respond(200, { choices: [{ message: { content: 'Other answer' } }] });
});

test('global hooks are not used; transport relies on module-local integration bindings', function() {
  var harness = createHarness();
  var called = false;
  global.validateModelResponse = function() { called = true; return 'Global error'; };
  global.recoverModelResponse = function() { called = true; return true; };
  global.fitRequestContext = function() { called = true; return { conversation: [], options: {}, error: 'Global budget error' }; };
  harness.model.requestCompletion(850, 'Hello');
  FakeXMLHttpRequest.last().respond(200, { output_text: 'Delivered answer' });
  assert.equal(called, false);
  assert.deepEqual(harness.watch.responses, ['Delivered answer']);
  assert.deepEqual(harness.watch.errors, []);
});

test('context overflow retries once with reduced request context', function() {
  var harness = createHarness({ settings: {
    ContextWindow: 100000,
    ModelCompatibility: 'standard',
    MaxToolCalls: 0
  } });
  harness.model.requestCompletion(860, 'First');
  FakeXMLHttpRequest.last().respond(200, { output_text: 'A' });
  harness.model.requestCompletion(861, 'Second');
  var first = FakeXMLHttpRequest.instances[1];
  var firstBody = JSON.parse(first.body);
  assert.equal(firstBody.input.length, 4);
  first.respond(400, 'maximum context length exceeded');
  assert.equal(FakeXMLHttpRequest.instances.length, 3);
  var reduced = FakeXMLHttpRequest.instances[2];
  assert.equal(reduced.url, first.url);
  var reducedBody = JSON.parse(reduced.body);
  assert.equal(reducedBody.input.length, 2, 'oldest history pair dropped on reduced retry');
  assert.equal(reducedBody.input[1].content[0].text, 'Second');
  reduced.respond(200, { output_text: 'Reduced answer' });
  assert.deepEqual(harness.watch.responses, ['A', 'Reduced answer']);
});

test('performance metrics log sanitized finish, UTF-8 byte counts, usage, and retries', function() {
  var harness = createHarness({ settings: { PerformanceDiagnostics: true, MaxToolCalls: 0 } });
  harness.model.requestCompletion(870, 'Metrics');
  FakeXMLHttpRequest.instances[0].respond(500, 'temporary');
  var successBody = FakeXMLHttpRequest.instances[1].body;
  FakeXMLHttpRequest.instances[1].respond(200, {
    output_text: 'Metric answer',
    status: 'completed\ninjected',
    usage: {
      input_tokens: 11,
      output_tokens: 7,
      input_tokens_details: { cached_tokens: 2 }
    }
  });
  var metricLine = harness.logs.filter(function(line) {
    return line.indexOf('performance modelMs=') === 0;
  })[0];
  assert.ok(metricLine);
  assert.match(metricLine, /finish=completed_injected/);
  assert.doesNotMatch(metricLine, /\n/);
  assert.match(metricLine, new RegExp('bytes=' + modelTransport.utf8ByteLength(successBody)));
  assert.match(metricLine, /inputTokens=11/);
  assert.match(metricLine, /outputTokens=7/);
  assert.match(metricLine, /cachedTokens=2/);
  assert.match(metricLine, /retries=1/);
});
