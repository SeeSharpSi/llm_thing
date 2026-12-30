'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var path = require('node:path');
var retryState = require('../../src/pkjs/retry_state');
var common = require('../../src/pkjs/settings');
var FakeXMLHttpRequest = require('./helpers/fake_xhr');
var load = require('./helpers/load_with_stubs');
var opencodeSession = require('../../src/pkjs/opencode_session');

var modelPath = path.resolve(__dirname, '../../src/pkjs/model');
var originalSetTimeout = global.setTimeout;
var originalClearTimeout = global.clearTimeout;

function largeText(size) {
  return new Array(size + 1).join('x');
}

function expectedAllowlistKeys(settings) {
  var keys = [];
  var i;
  var key;
  for (i = 0; i < retryState.FINAL_ONLY_SETTING_KEYS.length; i += 1) {
    key = retryState.FINAL_ONLY_SETTING_KEYS[i];
    if (Object.prototype.hasOwnProperty.call(settings, key)) {
      keys.push(key);
    }
  }
  return keys.sort();
}

function createModelHarness(overrides) {
  var settings;
  var watch;
  var tools;
  var chatStore;
  var endpointCache;
  var commonStub;
  var model;
  var tracked = {};
  var currentRequest = null;

  overrides = overrides || {};
  FakeXMLHttpRequest.reset();
  opencodeSession.resetForTests();
  global.XMLHttpRequest = FakeXMLHttpRequest;
  global.setTimeout = function(callback) { callback(); };

  settings = common.extend(common.DEFAULT_SETTINGS, {
    ApiMode: 'responses',
    Endpoint: 'https://api.example.test/v1',
    ApiKey: 'test-key',
    Model: 'test-model',
    MaxToolCalls: 2
  });
  Object.keys(overrides.settings || {}).forEach(function(key) {
    settings[key] = overrides.settings[key];
  });

  watch = {
    errors: [],
    retryAvailableErrors: [],
    responses: [],
    progressStarts: [],
    progress: [],
    finishedRequestIds: [],
    beginRequestLifecycle: function(id) {
      currentRequest = id;
      tracked[id] = tracked[id] || [];
    },
    finishRequestLifecycle: function(id) { watch.finishedRequestIds.push(id); },
    cancelRequestLifecycle: function(id) {
      var list;
      var i;
      if (id !== currentRequest) { return false; }
      currentRequest = null;
      list = (tracked[id] || []).slice();
      delete tracked[id];
      for (i = 0; i < list.length; i += 1) { list[i].abort(); }
      return true;
    },
    isCurrentRequest: function(id) { return currentRequest !== null && id === currentRequest; },
    trackXhr: function(id, request) {
      if (id !== currentRequest) { request.abort(); return false; }
      tracked[id] = tracked[id] || [];
      tracked[id].push(request);
      return true;
    },
    untrackXhr: function(id, request) {
      var list = tracked[id] || [];
      var index = list.indexOf(request);
      if (index !== -1) { list.splice(index, 1); }
    },
    syncWatchSettings: function() {},
    progressStart: function(id, title, detail) { watch.progressStarts.push([title, detail]); },
    progressSet: function(id, title, detail) { watch.progress.push([title, detail]); },
    progressDone: function() {},
    progressToolStart: function() {},
    progressSetContextSizes: function() {},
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
      watch.responses.push(text);
      if (callback) { callback(null); }
    }
  };

  tools = overrides.tools || {
    discoverPhoneTools: function(currentSettings, id, callback) {
      callback(null, [], {});
    },
    runToolCalls: function(id, calls, map, callback) { callback([]); },
    formatToolCallLabel: function(call) { return call.name || 'tool'; }
  };
  chatStore = {
    listChats: function() { return []; },
    getChat: function() { return null; },
    deleteChat: function() { return false; },
    deleteAllChats: function() {},
    saveChatHistory: function() { return null; }
  };
  endpointCache = {
    get: function() { return ''; },
    remember: function() { return true; }
  };
  commonStub = {};
  Object.keys(common).forEach(function(key) { commonStub[key] = common[key]; });
  commonStub.loadSettings = function() { return settings; };
  commonStub.logDebug = function() {};

  model = load.loadWithStubs(modelPath, {
    './settings': commonStub,
    './watch': watch,
    './tools': tools,
    './chat_store': chatStore,
    './endpoint_cache': endpointCache
  });

  return {
    model: model,
    settings: settings,
    watch: watch
  };
}

function mutationTools(mutations) {
  var definition = {
    name: 'pebble_timeline_create_pin',
    description: 'Create a Timeline pin',
    parameters: { type: 'object', properties: { title: { type: 'string' } } }
  };
  var map = {};
  map[definition.name] = { kind: 'builtin', parameters: definition.parameters };
  return {
    discoverPhoneTools: function(settings, id, callback) {
      callback(null, [definition], map);
    },
    runToolCalls: function(id, calls, toolMap, callback) {
      mutations.push(calls.map(function(call) { return call.name; }));
      callback(calls.map(function(call) {
        return {
          id: call.id,
          call_id: call.call_id,
          name: call.name,
          result: JSON.stringify({ status: 'success', id: 'pin-1', title: 'Event' })
        };
      }));
    },
    formatToolCallLabel: function(call) { return call.name; }
  };
}

test.afterEach(function() {
  delete global.XMLHttpRequest;
  global.setTimeout = originalSetTimeout;
  global.clearTimeout = originalClearTimeout;
  opencodeSession.resetForTests();
  load.clearModule(modelPath);
});

test('bounded clone preserves small capsules and rejects over-limit shapes', function() {
  var source = {
    kind: 'final-only',
    settings: { Endpoint: 'https://api.example.test/v1/responses', MaxOutputTokens: 0 },
    items: [null, true, 12.5, 'quote " slash \\ unicode \u00e9 \ud83d\ude00'],
    empty: {}
  };
  var copy = retryState.cloneBoundedRetryCapsule(source);
  var deep = {};
  var cursor = deep;
  var i;

  assert.ok(copy);
  assert.deepEqual(JSON.parse(JSON.stringify(copy)), source);
  assert.notEqual(copy, source);
  assert.notEqual(copy.settings, source.settings);
  assert.equal(copy.items[3], source.items[3]);
  copy.settings.Endpoint = 'changed';
  assert.equal(source.settings.Endpoint, 'https://api.example.test/v1/responses');

  assert.equal(retryState.cloneBoundedRetryCapsule({
    kind: 'final-only',
    conversation: [{ role: 'user', content: largeText(500000) }]
  }), null, 'oversized recovery conversation is rejected');
  assert.equal(retryState.cloneBoundedRetryCapsule({
    kind: 'final-only',
    conversation: [{ role: 'user', content: largeText(retryState.MAX_RETRY_CAPSULE_BYTES) }]
  }), null, 'conversation beyond capsule byte ceiling is rejected');

  for (i = 0; i < retryState.MAX_RETRY_CAPSULE_DEPTH + 2; i += 1) {
    cursor.next = {};
    cursor = cursor.next;
  }
  assert.equal(retryState.cloneBoundedRetryCapsule({
    kind: 'final-only',
    conversation: deep
  }), null, 'over-deep recovery conversation is rejected');
  assert.equal(retryState.cloneBoundedRetryCapsule({ value: NaN }), null);
  assert.equal(retryState.cloneBoundedRetryCapsule({ value: Infinity }), null);
});

test('bounded clone enforces node and byte ceilings without truncating', function() {
  var many = [];
  var i;
  for (i = 0; i < retryState.MAX_RETRY_CAPSULE_NODES + 5; i += 1) {
    many.push(i);
  }
  assert.equal(retryState.cloneBoundedRetryCapsule({ list: many }), null);
  assert.equal(retryState.cloneBoundedRetryCapsule({ value: largeText(retryState.MAX_RETRY_CAPSULE_BYTES) }), null);
  assert.ok(retryState.cloneBoundedRetryCapsule({ value: largeText(1024) }) !== null);
});

test('final-only snapshot retains essential request settings and drops unrelated state', function() {
  var huge = largeText(300000);
  var settings = {
    Endpoint: 'https://api.example.test/v1/responses',
    EffectiveEndpoint: 'https://api.example.test/v1/responses',
    _effectiveEndpoint: 'https://api.example.test/v1/responses',
    ApiMode: 'responses',
    Model: 'test-model',
    ApiKey: 'active-secret',
    ProviderHeadersJson: '{"origin":"https://api.example.test","rows":[]}',
    MainProviderId: 'provider-1',
    RequestTimeoutMs: 45000,
    MaxOutputTokens: 512,
    MaxTokensField: 'max_output_tokens',
    ReasoningEffort: 'low',
    ShowThinking: true,
    StreamResponses: false,
    SpokenReplies: true,
    PerformanceDiagnostics: false,
    ShowInputContextSize: true,
    ShowOutputContextSize: false,
    PreserveChats: true,
    FontSize: 24,
    SystemPrompt: 'Be brief.',
    ContextWindow: 128000,
    ModelCompatibility: 'standard',
    NativeToolsSupported: true,
    _pinnedProtocol: 'messages',
    _turnStart: 12,
    ProvidersJson: '[{"id":"p1","apiKey":"other-secret"}]' + huge,
    AudioApiKey: 'audio-secret',
    AudioHeadersJson: huge,
    AudioEndpoint: 'https://audio.example.test/v1',
    AudioProviderId: 'audio-provider',
    TtsApiKey: 'tts-secret',
    TtsHeadersJson: huge,
    TtsEndpoint: 'https://tts.example.test/v1',
    TtsProviderId: 'tts-provider',
    TtsPrompt: 'Speak secretly',
    TranscriptionApiKey: 'transcription-secret',
    TranscriptionHeadersJson: huge,
    TranscriptionEndpoint: 'https://stt.example.test/v1',
    TranscriptionProviderId: 'stt-provider',
    McpServersJson: '[' + huge + ']',
    PluginSourcesJson: '[' + huge + ']',
    PluginActionsJson: '[' + huge + ']',
    WebSearchEnabled: true,
    GeolocationToolEnabled: true,
    TimelineToolEnabled: true,
    HealthToolEnabled: true,
    SleepToolEnabled: true,
    PebbleMemoryToolEnabled: true,
    MaxToolCalls: 9,
    CodeMode: true,
    CustomTts: true,
    AudioMode: true,
    AudioVoice: 'alloy',
    ConfirmPlayback: true,
    PlaybackVolume: 60,
    BuzzStrength: 2,
    TouchScrollEnabled: false,
    TextColor: 0x112233
  };
  var snapshot = retryState.buildFinalOnlySettings(settings);

  assert.ok(snapshot);
  assert.deepEqual(Object.keys(snapshot).sort(), expectedAllowlistKeys(settings));
  assert.equal(snapshot.Endpoint, settings.Endpoint);
  assert.equal(snapshot.EffectiveEndpoint, settings.EffectiveEndpoint);
  assert.equal(snapshot._effectiveEndpoint, settings._effectiveEndpoint);
  assert.equal(snapshot.ApiMode, 'responses');
  assert.equal(snapshot.Model, 'test-model');
  assert.equal(snapshot.ApiKey, 'active-secret');
  assert.equal(snapshot.ProviderHeadersJson, settings.ProviderHeadersJson);
  assert.equal(snapshot.MainProviderId, 'provider-1');
  assert.equal(snapshot.RequestTimeoutMs, 45000);
  assert.equal(snapshot.MaxOutputTokens, 512);
  assert.equal(snapshot.MaxTokensField, 'max_output_tokens');
  assert.equal(snapshot.ReasoningEffort, 'low');
  assert.equal(snapshot.ShowThinking, true);
  assert.equal(snapshot.StreamResponses, false);
  assert.equal(snapshot.SpokenReplies, true);
  assert.equal(snapshot.PerformanceDiagnostics, false);
  assert.equal(snapshot.ShowInputContextSize, true);
  assert.equal(snapshot.ShowOutputContextSize, false);
  assert.equal(snapshot.PreserveChats, true);
  assert.equal(snapshot.FontSize, 24);
  assert.equal(snapshot.SystemPrompt, 'Be brief.');
  assert.equal(snapshot.ContextWindow, 128000);
  assert.equal(snapshot.ModelCompatibility, 'standard');
  assert.equal(snapshot.NativeToolsSupported, true);
  assert.equal(snapshot._pinnedProtocol, 'messages');
  assert.equal(snapshot._turnStart, 12);

  [
    'ProvidersJson', 'AudioApiKey', 'AudioHeadersJson', 'AudioEndpoint', 'AudioProviderId',
    'TtsApiKey', 'TtsHeadersJson', 'TtsEndpoint', 'TtsProviderId', 'TtsPrompt',
    'TranscriptionApiKey', 'TranscriptionHeadersJson', 'TranscriptionEndpoint',
    'TranscriptionProviderId', 'McpServersJson', 'PluginSourcesJson', 'PluginActionsJson',
    'WebSearchEnabled', 'GeolocationToolEnabled', 'TimelineToolEnabled', 'HealthToolEnabled',
    'SleepToolEnabled', 'PebbleMemoryToolEnabled', 'MaxToolCalls', 'CodeMode', 'CustomTts',
    'AudioMode', 'AudioVoice', 'ConfirmPlayback', 'PlaybackVolume', 'BuzzStrength',
    'TouchScrollEnabled', 'TextColor'
  ].forEach(function(key) {
    assert.equal(Object.prototype.hasOwnProperty.call(snapshot, key), false, key + ' not retained');
  });
});

test('final-only snapshot preserves falsy values, ignores non-scalars and inherited keys', function() {
  var proto = { Endpoint: 'https://inherited.example.test/v1/responses' };
  var settings = Object.create(proto);
  var snapshot;

  settings.ApiKey = '';
  settings.MaxOutputTokens = 0;
  settings.ContextWindow = 0;
  settings.ShowThinking = false;
  settings.PreserveChats = false;
  settings._pinnedProtocol = true;
  settings._turnStart = 0;
  settings.ModelCompatibility = 'auto';
  settings.MaxTokensField = '';
  settings.ProvidersJson = '[]';
  settings.PluginActionsJson = '[]';
  settings.McpServersJson = '[]';
  settings.ContextWindow = { nested: true };

  snapshot = retryState.buildFinalOnlySettings(settings);
  assert.deepEqual(Object.keys(snapshot).sort(), [
    'ApiKey', 'MaxOutputTokens', 'MaxTokensField', 'ModelCompatibility',
    'PreserveChats', 'ShowThinking', '_pinnedProtocol', '_turnStart'
  ]);
  assert.equal(snapshot.MaxOutputTokens, 0);
  assert.equal(snapshot.ShowThinking, false);
  assert.equal(snapshot.PreserveChats, false);
  assert.equal(snapshot._pinnedProtocol, true);
  assert.equal(snapshot._turnStart, 0);
  assert.equal(snapshot.ApiKey, '');
  assert.equal(snapshot.MaxTokensField, '');
  assert.equal('Endpoint' in snapshot, false);
  assert.equal('ContextWindow' in snapshot, false);

  settings.ContextWindow = 0;
  snapshot = retryState.buildFinalOnlySettings(settings);
  assert.equal(snapshot.ContextWindow, 0);

  assert.equal(retryState.buildFinalOnlySettings(null), null);
  assert.equal(retryState.buildFinalOnlySettings(undefined), null);
  assert.equal(retryState.buildFinalOnlySettings([]), null);
  assert.equal(retryState.buildFinalOnlySettings('nope'), null);
});

test('oversized provider list does not suppress after-tool final-only retry', function() {
  var mutations = [];
  var huge;
  var harness;
  var body;

  huge = largeText(300000);
  harness = createModelHarness({
    settings: {
      ProvidersJson: '[{"id":"p1","apiKey":"secret"}]' + huge,
      PluginActionsJson: '[' + huge + ']',
      McpServersJson: '[' + huge + ']',
      AudioApiKey: huge,
      TtsApiKey: huge,
      MaxToolCalls: 2
    },
    tools: mutationTools(mutations)
  });

  harness.model.requestCompletion(900, 'Create one event');
  FakeXMLHttpRequest.last().respond(200, { output: [{
    type: 'function_call',
    call_id: 'call-1',
    name: 'pebble_timeline_create_pin',
    arguments: '{"title":"Event"}'
  }] });
  assert.equal(mutations.length, 1);

  FakeXMLHttpRequest.last().respond(401, 'model failed after mutation');
  assert.equal(harness.watch.retryAvailableErrors[harness.watch.retryAvailableErrors.length - 1], true);
  assert.equal(harness.model.retryCompletion(901, 900), true);

  body = JSON.parse(FakeXMLHttpRequest.last().body);
  assert.equal(FakeXMLHttpRequest.last().url, 'https://api.example.test/v1/responses');
  assert.equal(body.tools, undefined);
  assert.ok(body.input.some(function(entry) { return entry.type === 'function_call_output'; }));
  FakeXMLHttpRequest.last().respond(401, 'recovery failed');

  assert.equal(harness.watch.retryAvailableErrors[harness.watch.retryAvailableErrors.length - 1], true);
  assert.equal(harness.model.retryCompletion(902, 901), true);
  assert.equal(JSON.parse(FakeXMLHttpRequest.last().body).tools, undefined);
  FakeXMLHttpRequest.last().respond(200, { output_text: 'Action already recorded once.' });

  assert.deepEqual(harness.watch.responses, ['Action already recorded once.']);
  assert.equal(mutations.length, 1);
});

test('oversized recovery conversation still rejects final-only capsule with allowlisted settings', function() {
  var snapshot = retryState.buildFinalOnlySettings({
    Endpoint: 'https://api.example.test/v1/responses',
    ApiMode: 'responses',
    Model: 'test-model',
    ApiKey: 'test-key',
    MaxTokensField: 'max_output_tokens',
    ContextWindow: 8192,
    ModelCompatibility: 'compact',
    _pinnedProtocol: 'responses',
    _turnStart: 3,
    ProvidersJson: largeText(300000)
  });
  var capsule = retryState.cloneBoundedRetryCapsule({
    kind: 'final-only',
    settings: snapshot,
    conversation: [{ role: 'user', content: largeText(500000) }]
  });

  assert.ok(snapshot);
  assert.equal(Object.prototype.hasOwnProperty.call(snapshot, 'ProvidersJson'), false);
  assert.equal(capsule, null);
});
