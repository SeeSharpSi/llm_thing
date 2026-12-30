'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('node:fs');
var path = require('node:path');
var JSDOM = require('jsdom').JSDOM;
var FakeLocalStorage = require('./helpers/fake_local_storage');
var FakeXMLHttpRequest = require('./helpers/fake_xhr');
var load = require('./helpers/load_with_stubs');

var root = path.resolve(__dirname, '../..');
var settingsPath = path.join(root, 'src/pkjs/settings.js');
var providersPath = path.join(root, 'src/pkjs/providers.js');
var discoveryPath = path.join(root, 'src/pkjs/model_discovery.js');
var draftsPath = path.join(root, 'src/pkjs/config_drafts.js');
var bridgePath = path.join(root, 'src/pkjs/config_bridge.js');

function tick() {
  return new Promise(function(resolve) { setImmediate(resolve); });
}

async function waitFor(check, label) {
  var i;
  for (i = 0; i < 100; i += 1) {
    if (check()) { return; }
    await tick();
  }
  throw new Error('Timed out waiting for ' + (label || 'condition'));
}

test.afterEach(function() {
  delete global.localStorage;
  delete global.XMLHttpRequest;
  FakeXMLHttpRequest.reset();
  [settingsPath, providersPath, discoveryPath, draftsPath, bridgePath].forEach(load.clearModule);
});

test('applySelections derives per-model context, compatibility and native tool support', function() {
  var providers = require(providersPath);
  var settings = {
    ProvidersJson: JSON.stringify([
      { id: 'p1', name: 'Main', endpoint: 'https://main.invalid/v1', apiKey: 'key', headers: [],
        models: ['compact-model', 'plain-model'],
        modelProfiles: {
          'compact-model': { compatibility: 'compact', contextWindow: 32768, nativeToolsSupported: false },
          'plain-model': { compatibility: 'standard', nativeToolsSupported: true }
        } },
      { id: 'p2', name: 'Other', endpoint: 'https://other.invalid/v1', apiKey: 'key2', headers: [],
        models: ['legacy-shape'],
        modelProfiles: { 'legacy-shape': { compatibility: 'standard', max_model_len: 65536, capabilities: { tools: false } } } },
      { id: 'p3', name: 'Default', endpoint: 'https://default.invalid/v1', apiKey: 'key3', headers: [],
        models: ['unprofiled'] }
    ]),
    MainProviderId: 'p1', Model: 'compact-model'
  };

  providers.applySelections(settings);
  assert.equal(settings.ContextWindow, 32768);
  assert.equal(settings.ModelCompatibility, 'compact');
  assert.equal(settings.NativeToolsSupported, false);

  settings.Model = 'plain-model';
  providers.applySelections(settings);
  assert.equal(settings.ContextWindow, 0);
  assert.equal(settings.ModelCompatibility, 'standard');
  assert.equal(settings.NativeToolsSupported, true);

  settings.MainProviderId = 'p2';
  settings.Model = 'legacy-shape';
  providers.applySelections(settings);
  assert.equal(settings.ContextWindow, 65536);
  assert.equal(settings.ModelCompatibility, 'standard');
  assert.equal(settings.NativeToolsSupported, false);

  settings.MainProviderId = 'p3';
  settings.Model = 'unprofiled';
  providers.applySelections(settings);
  assert.equal(settings.ContextWindow, 0);
  assert.equal(settings.ModelCompatibility, 'auto');
  assert.equal(settings.NativeToolsSupported, undefined);
});

test('applySelections never falls back to another provider or re-adds a removed model', function() {
  var providers = require(providersPath);
  var settings = {
    ProvidersJson: JSON.stringify([
      { id: 'p1', name: 'Main', endpoint: 'https://main.invalid/v1', apiKey: 'key', headers: [],
        models: [] },
      { id: 'p2', name: 'Other', endpoint: 'https://other.invalid/v1', apiKey: 'key2', headers: [],
        models: ['other-model'] }
    ]),
    MainProviderId: 'p1',
    Model: 'removed-model',
    AudioProviderId: 'missing',
    AudioEndpoint: 'https://stale.invalid/v1',
    AudioApiKey: 'stale',
    AudioHeadersJson: '[{"name":"X-Stale","value":"one"}]'
  };

  providers.applySelections(settings);
  assert.deepEqual(JSON.parse(settings.ProvidersJson)[0].models, []);
  assert.equal(settings.MainProviderId, 'p1');
  assert.equal(settings.Model, 'removed-model');
  assert.equal(settings.Endpoint, 'https://main.invalid/v1');
  assert.equal(settings.AudioEndpoint, '');
  assert.equal(settings.AudioApiKey, '');
  assert.equal(settings.AudioHeadersJson, '[]');

  settings.MainProviderId = 'gone';
  settings.Model = 'other-model';
  providers.applySelections(settings);
  assert.equal(settings.MainProviderId, '');
  assert.equal(settings.Endpoint, '');
  assert.notEqual(settings.MainProviderId, 'p2');
});

test('ensureProviders migrates flat main, audio, transcription and speech credentials without loss', function() {
  var providers = require(providersPath);
  var settings = {
    Endpoint: 'https://main.invalid/v1', ApiKey: 'main-key', Model: 'main-model',
    ProviderHeadersJson: JSON.stringify({ origin: 'https://main.invalid', rows: [{ name: 'X-Main', value: 'one' }] }),
    AudioEndpoint: 'https://same.invalid/v1', AudioApiKey: 'shared-key', AudioModel: 'audio-model',
    AudioHeadersJson: '[]',
    TranscriptionEndpoint: 'https://asr.invalid/v1', TranscriptionApiKey: 'asr-key',
    TranscriptionModel: 'asr-model',
    TranscriptionHeadersJson: JSON.stringify({ origin: 'https://asr.invalid', rows: [{ name: 'X-ASR', value: 'two' }] }),
    TtsEndpoint: 'https://tts.invalid/v1', TtsApiKey: 'tts-key', TtsModel: 'tts-model',
    TtsHeadersJson: JSON.stringify({ origin: 'https://tts.invalid', rows: [{ name: 'X-TTS', value: 'three' }] }),
    ProvidersJson: '[]',
    CustomTranscription: true, CustomTts: true
  };

  providers.ensureProviders(settings);
  providers.applySelections(settings);
  var list = JSON.parse(settings.ProvidersJson);
  assert.equal(list.length, 4);
  assert.equal(settings.MainProviderId, list[0].id);
  assert.equal(settings.AudioProviderId, list[1].id);
  assert.equal(settings.TranscriptionProviderId, list[2].id);
  assert.equal(settings.TtsProviderId, list[3].id);
  assert.deepEqual(list[0].models, ['main-model']);
  assert.deepEqual(list[1].models, ['audio-model']);
  assert.deepEqual(list[2].models, ['asr-model']);
  assert.deepEqual(list[3].models, ['tts-model']);
  assert.equal(list[2].apiKey, 'asr-key');
  assert.deepEqual(list[2].headers, [{ name: 'X-ASR', value: 'two' }]);
  assert.equal(list[3].apiKey, 'tts-key');
  assert.deepEqual(list[3].headers, [{ name: 'X-TTS', value: 'three' }]);
  assert.equal(settings.TranscriptionEndpoint, 'https://asr.invalid/v1');
  assert.equal(settings.TranscriptionApiKey, 'asr-key');
  assert.equal(settings.TranscriptionModel, 'asr-model');
  assert.equal(settings.TtsEndpoint, 'https://tts.invalid/v1');
  assert.equal(settings.TtsApiKey, 'tts-key');
  assert.equal(settings.TtsModel, 'tts-model');
});

test('legacy flat custom speech and transcription settings migrate once through loadSettings', function() {
  var providers = require(providersPath);
  var settings;
  var stored;
  var second;
  global.localStorage = new FakeLocalStorage({
    'clay-settings': JSON.stringify({
      Endpoint: 'https://main.invalid/v1', ApiKey: 'main-key', Model: 'main-model',
      TranscriptionEndpoint: 'https://asr.invalid/v1', TranscriptionApiKey: 'asr-key',
      TranscriptionModel: 'asr-model',
      TranscriptionHeadersJson: JSON.stringify({ origin: 'https://asr.invalid', rows: [{ name: 'X-ASR', value: 'two' }] }),
      TtsEndpoint: 'https://tts.invalid/v1', TtsApiKey: 'tts-key', TtsModel: 'tts-model',
      TtsHeadersJson: JSON.stringify({ origin: 'https://tts.invalid', rows: [{ name: 'X-TTS', value: 'three' }] }),
      CustomTranscription: true, CustomTts: true
    })
  });
  settings = require(settingsPath).loadSettings('configuration');
  stored = JSON.parse(global.localStorage.getItem('llm_thing_settings'));
  assert.equal(stored.CustomTranscription, true);
  assert.equal(stored.CustomTts, true);
  assert.equal(stored.TranscriptionEndpoint, 'https://asr.invalid/v1');
  assert.equal(stored.TranscriptionApiKey, 'asr-key');
  assert.equal(stored.TranscriptionModel, 'asr-model');
  assert.equal(stored.TtsEndpoint, 'https://tts.invalid/v1');
  assert.equal(stored.TtsApiKey, 'tts-key');
  assert.equal(stored.TtsModel, 'tts-model');
  assert.equal(JSON.parse(stored.ProvidersJson).length, 3);
  assert.ok(providers.findProvider(providers.parseList(stored.ProvidersJson), stored.TranscriptionProviderId));
  assert.ok(providers.findProvider(providers.parseList(stored.ProvidersJson), stored.TtsProviderId));

  second = require(settingsPath).loadSettings('configuration');
  assert.equal(JSON.parse(second.ProvidersJson).length, 3);
  assert.equal(second.TranscriptionProviderId, stored.TranscriptionProviderId);
  assert.equal(second.TtsProviderId, stored.TtsProviderId);
});

test('stored flat custom speech and transcription fields survive loading before the form opens', function() {
  var settings;
  global.localStorage = new FakeLocalStorage({
    llm_thing_settings: JSON.stringify({
      Endpoint: 'https://main.invalid/v1', ApiKey: 'main-key', Model: 'main-model',
      TranscriptionEndpoint: 'https://asr.invalid/v1', TranscriptionApiKey: 'asr-key',
      TranscriptionModel: 'asr-model',
      TtsEndpoint: 'https://tts.invalid/v1', TtsApiKey: 'tts-key', TtsModel: 'tts-model',
      CustomTranscription: true, CustomTts: true
    })
  });
  settings = require(settingsPath).loadSettings();
  assert.equal(settings.TranscriptionEndpoint, 'https://asr.invalid/v1');
  assert.equal(settings.TranscriptionApiKey, 'asr-key');
  assert.equal(settings.TranscriptionModel, 'asr-model');
  assert.equal(settings.TtsEndpoint, 'https://tts.invalid/v1');
  assert.equal(settings.TtsApiKey, 'tts-key');
  assert.equal(settings.TtsModel, 'tts-model');
});

test('loadSettings keeps a stale main provider id unselected instead of picking another provider with the same model', function() {
  global.localStorage = new FakeLocalStorage({
    llm_thing_settings: JSON.stringify({
      ProvidersJson: JSON.stringify([
        { id: 'p1', name: 'First', endpoint: 'https://first.invalid/v1', apiKey: 'first-key',
          headers: [{ name: 'X-First', value: 'one' }], models: ['shared-model'] },
        { id: 'p2', name: 'Second', endpoint: 'https://second.invalid/v1', apiKey: 'second-key',
          headers: [{ name: 'X-Second', value: 'two' }], models: ['shared-model'] }
      ]),
      MainProviderId: 'stale-provider-id',
      Model: 'shared-model',
      Endpoint: 'https://stale.invalid/v1',
      ApiKey: 'stale-key',
      ProviderHeadersJson: JSON.stringify({ origin: 'https://stale.invalid', rows: [{ name: 'X-Stale', value: 'three' }] })
    })
  });
  var loaded = require(settingsPath).loadSettings();
  assert.equal(loaded.MainProviderId, '');
  assert.equal(loaded.Endpoint, '');
  assert.equal(loaded.ApiKey, '');
  assert.equal(loaded.ProviderHeadersJson, '[]');
  assert.equal(loaded.Model, 'shared-model');
  assert.equal(loaded.Endpoint.indexOf('first.invalid'), -1);
  assert.equal(loaded.ApiKey.indexOf('first-key'), -1);
  assert.equal(loaded.Endpoint.indexOf('second.invalid'), -1);
  assert.equal(loaded.ApiKey.indexOf('second-key'), -1);
});

test('discovery captures declared context length and native tool capability metadata', function() {
  var discovery = require(discoveryPath);
  var result;
  var cached;

  global.localStorage = new FakeLocalStorage();
  global.XMLHttpRequest = FakeXMLHttpRequest;
  FakeXMLHttpRequest.reset();
  discovery.refresh({
    Endpoint: 'https://models.invalid/v1/responses',
    ApiKey: 'discovery-key'
  }, function(value) { result = value; });
  FakeXMLHttpRequest.last().respond(200, {
    data: [
      { id: 'big-tools', max_model_len: 131072, capabilities: { tools: true } },
      { id: 'small-no-tools', context_length: 8192, tool_calls: false },
      { id: 'unknown' },
      { id: 'nested-tools', meta: { max_context_length: 4096 }, capabilities: ['tools'] }
    ]
  });
  assert.deepEqual(result.models, ['big-tools', 'nested-tools', 'small-no-tools', 'unknown']);
  assert.equal(result.metadata['big-tools'].contextWindow, 131072);
  assert.equal(result.metadata['big-tools'].nativeToolsSupported, true);
  assert.equal(result.metadata['small-no-tools'].contextWindow, 8192);
  assert.equal(result.metadata['small-no-tools'].nativeToolsSupported, false);
  assert.equal(result.metadata['nested-tools'].contextWindow, 4096);
  assert.equal(result.metadata['nested-tools'].nativeToolsSupported, true);
  assert.equal(result.metadata.unknown, undefined);
  cached = discovery.getCached({
    Endpoint: 'https://models.invalid/v1/responses',
    ApiKey: 'discovery-key'
  });
  assert.deepEqual(cached.metadata, result.metadata);
  assert.equal(discovery.parseModelMetadata(JSON.stringify({
    data: [{ id: 'm', maximum: 1, max_model_len: 2048 }]
  })).m.contextWindow, 2048);
});

function bridgeHarness(initialSettings) {
  var calls = { reset: [], deleted: 0 };
  var model = {
    resetChatHistory: function() { calls.reset.push(Array.prototype.slice.call(arguments)); },
    deleteAllSavedChats: function() { calls.deleted += 1; return true; }
  };
  var memory = { MAX_MEMORIES: 16, listMemories: function() { return []; }, replaceMemories: function() { return true; } };
  var watch = {
    sendMessage: function() {},
    syncWatchSettings: function() {},
    buildWatchSettings: function(value) { return value; }
  };
  var tools = { warmMcpTools: function() {}, isValidMcpUrl: function() { return true; } };
  var stubs = {
    './model': model,
    './watch': watch,
    './tools': tools,
    './memory_store': memory,
    './plugin_sources': { getCatalogue: function() { return { sources: [], status: '' }; } },
    './plugin_actions': { getCatalogue: function() { return { actions: [], status: '' }; } },
    './config_checks': { run: function() {} }
  };
  global.localStorage = new FakeLocalStorage({
    llm_thing_settings: JSON.stringify(initialSettings),
    llm_thing_saved_chats_v1: JSON.stringify({
      chats: [{ id: 'archive', title: 'Saved', messages: [{ role: 'user', content: 'keep' }] }]
    })
  });
  var bridge = load.loadWithStubs(bridgePath, stubs);
  return {
    calls: calls,
    send: function(data) {
      var reply;
      bridge({ data: JSON.parse(JSON.stringify(data)), respond: function(value) { reply = value; } });
      return reply;
    }
  };
}

test('config bridge rejects removed or invalid model selections without saving or resetting history', function() {
  var harness = bridgeHarness({
    Endpoint: 'https://one.invalid/v1', ApiKey: 'key-one', Model: 'first',
    ProvidersJson: JSON.stringify([{
      id: 'p1', name: 'One', endpoint: 'https://one.invalid/v1', apiKey: 'key-one',
      headers: [], models: ['first', 'second']
    }]),
    MainProviderId: 'p1'
  });
  var loaded = harness.send({ type: 'load' });
  var before = global.localStorage.getItem('llm_thing_settings');
  var draft = loaded.settings;
  var providers = JSON.parse(draft.ProvidersJson);
  providers[0].models = ['second'];
  draft.ProvidersJson = JSON.stringify(providers);
  draft.Model = 'first';

  var reply = harness.send({ type: 'save', settings: draft });
  assert.equal(reply.ok, false);
  assert.match(reply.error, /model/i);
  assert.equal(harness.calls.reset.length, 0);
  assert.equal(global.localStorage.getItem('llm_thing_settings'), before);
  assert.deepEqual(JSON.parse(JSON.parse(global.localStorage.getItem('llm_thing_settings')).ProvidersJson)[0].models,
    ['first', 'second']);

  draft.Model = '';
  reply = harness.send({ type: 'save', settings: draft });
  assert.equal(reply.ok, false);
  assert.match(reply.error, /model/i);
  assert.equal(harness.calls.reset.length, 0);

  draft = harness.send({ type: 'load' }).settings;
  providers = JSON.parse(draft.ProvidersJson);
  providers[0].models = ['renamed'];
  draft.ProvidersJson = JSON.stringify(providers);
  draft.Model = 'first';
  reply = harness.send({ type: 'save', settings: draft });
  assert.equal(reply.ok, false);
  assert.equal(harness.calls.reset.length, 0);
  assert.deepEqual(
    JSON.parse(JSON.parse(global.localStorage.getItem('llm_thing_settings')).ProvidersJson)[0].models,
    ['first', 'second'],
    'removed last model is not silently re-added'
  );
});

test('config bridge resets live history only on main provider identity or origin change', function() {
  var harness = bridgeHarness({
    Endpoint: 'https://one.invalid/v1', ApiKey: 'key-one', Model: 'first',
    ProvidersJson: JSON.stringify([{
      id: 'p1', name: 'One', endpoint: 'https://one.invalid/v1', apiKey: 'key-one',
      headers: [], models: ['first'], modelProfiles: { first: { compatibility: 'compact', contextWindow: 12000 } }
    }]),
    MainProviderId: 'p1'
  });
  var loaded = harness.send({ type: 'load' });
  var draft = loaded.settings;
  var providers = JSON.parse(draft.ProvidersJson);

  providers[0].modelProfiles.first.compatibility = 'standard';
  draft.ProvidersJson = JSON.stringify(providers);
  var reply = harness.send({ type: 'save', settings: draft });
  assert.equal(reply.ok, true);
  assert.equal(harness.calls.reset.length, 0, 'model setting change keeps history');
  assert.equal(JSON.parse(global.localStorage.getItem('llm_thing_settings')).ModelCompatibility, 'standard');

  draft = harness.send({ type: 'load' }).settings;
  providers = JSON.parse(draft.ProvidersJson);
  providers[0].endpoint = 'https://one.invalid/v2';
  draft.ProvidersJson = JSON.stringify(providers);
  reply = harness.send({ type: 'save', settings: draft });
  assert.equal(reply.ok, true);
  assert.equal(harness.calls.reset.length, 0, 'same origin path change keeps history');

  draft = harness.send({ type: 'load' }).settings;
  providers = JSON.parse(draft.ProvidersJson);
  providers[0].endpoint = 'https://two.invalid/v1';
  providers[0].apiKey = 'new-key';
  delete providers[0].hasApiKey;
  draft.ProvidersJson = JSON.stringify(providers);
  reply = harness.send({ type: 'save', settings: draft });
  assert.equal(reply.ok, true);
  assert.deepEqual(harness.calls.reset, [['provider-change']], 'origin change resets once');
  assert.equal(harness.calls.deleted, 0);
  assert.match(global.localStorage.getItem('llm_thing_saved_chats_v1'), /"archive"/);

  draft = harness.send({ type: 'load' }).settings;
  providers = JSON.parse(draft.ProvidersJson);
  providers.push({
    id: 'p2', name: 'Two', endpoint: 'https://two.invalid/v1', apiKey: 'key-two',
    headers: [], models: ['first']
  });
  draft.ProvidersJson = JSON.stringify(providers);
  draft.MainProviderId = 'p2';
  reply = harness.send({ type: 'save', settings: draft });
  assert.equal(reply.ok, true);
  assert.equal(harness.calls.reset.length, 2, 'provider identity change resets history');
  assert.deepEqual(harness.calls.reset[1], ['provider-change']);
  assert.equal(harness.calls.deleted, 0);
  assert.match(global.localStorage.getItem('llm_thing_saved_chats_v1'), /"archive"/);
});

test('redaction and backups keep provider secrets while preserving non-secret model profiles', function() {
  var drafts = require(draftsPath);
  var providers = require(providersPath);
  var current = {
    Endpoint: 'https://main.invalid/v1',
    ApiKey: 'flat-secret',
    ProvidersJson: providers.serializeList([{
      id: 'p1', name: 'Main', endpoint: 'https://main.invalid/v1', apiKey: 'provider-secret',
      headers: [{ name: 'X-Secret', value: 'header-secret' }],
      models: ['model-one'],
      modelProfiles: {
        'model-one': { compatibility: 'compact', contextWindow: 32768, nativeToolsSupported: false }
      }
    }]),
    McpServersJson: JSON.stringify([{
      enabled: true, label: 'Home', url: 'https://mcp.invalid/mcp',
      authorization: 'auth-secret', headers: [{ name: 'X-MCP', value: 'mcp-secret' }]
    }]),
    MemoriesJson: JSON.stringify([{ id: 'm1', text: 'memory-secret' }]),
    FontSize: 18
  };
  var draft = drafts.redact(current);
  var draftText = JSON.stringify(draft);
  ['flat-secret', 'provider-secret', 'header-secret', 'auth-secret', 'mcp-secret', 'memory-secret'].forEach(function(secret) {
    assert.equal(draftText.indexOf(secret), -1, secret + ' leaked in redacted draft');
  });
  var draftProviders = JSON.parse(draft.ProvidersJson);
  assert.equal(draftProviders[0].hasApiKey, true);
  assert.deepEqual(draftProviders[0].modelProfiles, JSON.parse(current.ProvidersJson)[0].modelProfiles);

  var restored = drafts.restore(draft, current);
  var restoredProviders = JSON.parse(restored.ProvidersJson);
  assert.equal(restoredProviders[0].apiKey, 'provider-secret');
  assert.equal(restoredProviders[0].headers[0].value, 'header-secret');
  assert.deepEqual(restoredProviders[0].modelProfiles, {
    'model-one': { compatibility: 'compact', contextWindow: 32768, nativeToolsSupported: false }
  });

  var backup = drafts.exportBackup(draft);
  var backupText = JSON.stringify(backup);
  ['flat-secret', 'provider-secret', 'header-secret', 'auth-secret', 'mcp-secret', 'memory-secret'].forEach(function(secret) {
    assert.equal(backupText.indexOf(secret), -1, secret + ' leaked in backup');
  });
  assert.equal(Object.prototype.hasOwnProperty.call(backup.settings, 'ProvidersJson'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(backup.settings, 'MemoriesJson'), false);

  var secretDraft = Object.assign({}, draft, { ApiKey: 'draft-secret', TtsApiKey: 'draft-tts-secret' });
  var imported = drafts.importBackup({
    app: 'llm_thing', version: 1,
    settings: { FontSize: '24', ApiKey: 'imported-secret', TtsApiKey: 'imported-tts-secret' }
  }, secretDraft);
  assert.equal(imported.FontSize, '24');
  assert.equal(imported.ApiKey, undefined);
  assert.equal(imported.TtsApiKey, undefined);
  assert.equal(JSON.stringify(imported).indexOf('imported-secret'), -1);
  assert.equal(JSON.stringify(imported).indexOf('draft-secret'), -1);
  assert.deepEqual(JSON.parse(imported.ProvidersJson)[0].modelProfiles, {
    'model-one': { compatibility: 'compact', contextWindow: 32768, nativeToolsSupported: false }
  });
});

function createUiHarness(initialSettings, modelDiscoveryReply) {
  var buildPage = require(path.join(root, 'scripts/build-config'));
  var page = buildPage();
  var calls = [];
  var listeners = [];
  var saves = [];
  var dom = new JSDOM(page, {
    runScripts: 'dangerously',
    beforeParse: function(window) {
      window.Pebble = {
        readyTargets: function() { return []; },
        addEventListener: function(name, listener) {
          if (name === 'ready') { listeners.push(listener); }
        },
        sendMessage: function(target, data) {
          calls.push(JSON.parse(JSON.stringify(data)));
          if (data.type === 'load') {
            return Promise.resolve({
              ok: true,
              settings: JSON.parse(JSON.stringify(initialSettings)),
              sources: [], actions: [], sourceStatus: '', actionStatus: ''
            });
          }
          if (data.type === 'save') {
            saves.push(JSON.parse(JSON.stringify(data.settings)));
            return Promise.resolve({ ok: true, settings: JSON.parse(JSON.stringify(data.settings)) });
          }
          if (data.type === 'models') {
            return Promise.resolve(modelDiscoveryReply || { ok: false, error: 'No discovery reply.' });
          }
          return Promise.resolve({ ok: true });
        }
      };
    }
  });
  return {
    dom: dom,
    calls: calls,
    saves: saves,
    listeners: listeners,
    start: async function() {
      await tick();
      listeners.forEach(function(listener) { listener({ target: 'pkjs' }); });
      await waitFor(function() {
        var doc = dom.window.document;
        return doc.getElementById('main-form') && doc.getElementById('main-form').hidden === false;
      }, 'settings form load');
    },
    close: function() { dom.window.close(); }
  };
}

test('settings UI preserves an invalid model selection instead of choosing another provider or model', async function() {
  var harness = createUiHarness({
    Model: 'a', MainProviderId: 'p1',
    ProvidersJson: JSON.stringify([
      { id: 'p1', name: 'Main', endpoint: 'https://main.invalid/v1', apiKey: '', hasApiKey: true,
        headers: [], models: ['a'] },
      { id: 'p2', name: 'Other', endpoint: 'https://other.invalid/v1', apiKey: '', hasApiKey: true,
        headers: [], models: ['b'] }
    ]),
    AudioMode: true, AudioProviderId: 'p1', AudioModel: 'a', SpokenReplies: false,
    CustomTranscription: false, CustomTts: false,
    AudioEndpoint: 'https://main.invalid/v1', AudioApiKey: '',
    Endpoint: 'https://main.invalid/v1', ApiKey: '',
    SystemPrompt: 'Prompt $DATETIME',
    McpServersJson: '[]', MemoriesJson: '[]', PluginSourcesJson: '[]', PluginActionsJson: '[]'
  });
  try {
    await harness.start();
    var doc = harness.dom.window.document;
    var modelSelect = doc.getElementById('Model');
    assert.notEqual(modelSelect.value, '');

    var modelsInput = doc.querySelector('[data-provider="p1"] [data-provider-field="models"]');
    modelsInput.value = '';
    modelsInput.dispatchEvent(new harness.dom.window.Event('input', { bubbles: true }));

    assert.equal(modelSelect.value, '', 'no other provider/model is selected automatically');
    assert.match(doc.getElementById('model-choice-status').textContent, /choose/i);
    assert.ok(Array.from(modelSelect.options).some(function(option) {
      return JSON.parse(option.value || 'null') && JSON.parse(option.value)[1] === 'b';
    }));
    var audioProviderSelect = doc.getElementById('AudioProviderId');
    var audioModelInput = doc.getElementById('AudioModel');
    assert.equal(audioProviderSelect.value, 'p1');
    assert.equal(audioModelInput.value, 'a', 'audio model selection is preserved as invalid');

    doc.getElementById('save-settings').click();
    await waitFor(function() { return harness.saves.length === 1; }, 'save request');
    var saved = harness.saves[0];
    assert.equal(saved.Model, 'a');
    assert.equal(saved.MainProviderId, 'p1');
    assert.deepEqual(JSON.parse(saved.ProvidersJson)[0].models, [], 'removed last model stays removed in draft');
  } finally {
    harness.close();
  }
});

test('settings UI edits one per-model compatibility choice under Advanced and stores discovered metadata', async function() {
  var harness = createUiHarness({
    Model: 'a', MainProviderId: 'p1',
    ProvidersJson: JSON.stringify([
      { id: 'p1', name: 'Main', endpoint: 'https://main.invalid/v1', apiKey: '', hasApiKey: true,
        headers: [], models: ['a', 'b'],
        modelProfiles: { a: { compatibility: 'compact', contextWindow: 12000 } } }
    ]),
    AudioMode: false, AudioProviderId: '', AudioModel: '',
    CustomTranscription: false, CustomTts: false,
    Endpoint: 'https://main.invalid/v1', ApiKey: '',
    SystemPrompt: 'Prompt $DATETIME',
    McpServersJson: '[]', MemoriesJson: '[]', PluginSourcesJson: '[]', PluginActionsJson: '[]'
  }, {
    ok: true,
    models: ['a', 'b'],
    metadata: { a: { contextWindow: 32768, nativeToolsSupported: false } },
    message: '2 models loaded.'
  });
  try {
    await harness.start();
    var doc = harness.dom.window.document;
    var compatibility = doc.getElementById('ModelCompatibility');
    assert.ok(compatibility);
    assert.ok(compatibility.closest('#panel-advanced'), 'compatibility choice is under Advanced');
    assert.deepEqual(Array.from(compatibility.options).map(function(option) {
      return [option.textContent, option.value];
    }), [['Auto', 'auto'], ['Compact', 'compact'], ['Standard', 'standard']]);
    assert.equal(compatibility.value, 'compact');

    var modelSelect = doc.getElementById('Model');
    var options = Array.from(modelSelect.options);
    var optionB = options.filter(function(option) {
      var value = JSON.parse(option.value || 'null');
      return value && value[1] === 'b';
    })[0];
    var optionA = options.filter(function(option) {
      var value = JSON.parse(option.value || 'null');
      return value && value[1] === 'a';
    })[0];
    assert.ok(optionA && optionB);

    modelSelect.value = optionB.value;
    modelSelect.dispatchEvent(new harness.dom.window.Event('change', { bubbles: true }));
    assert.equal(compatibility.value, 'auto');
    compatibility.value = 'standard';
    compatibility.dispatchEvent(new harness.dom.window.Event('change', { bubbles: true }));

    var refresh = doc.querySelector('[data-provider="p1"] [data-provider-refresh]');
    refresh.click();
    await waitFor(function() {
      return /loaded/.test(doc.querySelector('[data-provider="p1"] [data-provider-status]').textContent);
    }, 'model refresh');

    modelSelect.value = optionA.value;
    modelSelect.dispatchEvent(new harness.dom.window.Event('change', { bubbles: true }));
    assert.equal(compatibility.value, 'compact');
    modelSelect.value = optionB.value;
    modelSelect.dispatchEvent(new harness.dom.window.Event('change', { bubbles: true }));
    assert.equal(compatibility.value, 'standard');

    doc.getElementById('save-settings').click();
    await waitFor(function() { return harness.saves.length === 1; }, 'save request');
    var profiles = JSON.parse(harness.saves[0].ProvidersJson)[0].modelProfiles;
    assert.deepEqual(profiles.a, {
      compatibility: 'compact', contextWindow: 32768, nativeToolsSupported: false
    });
    assert.deepEqual(profiles.b, { compatibility: 'standard' });
  } finally {
    harness.close();
  }
});

test('default system prompt stays simplified and consistent across settings and configuration defaults', function() {
  var settings = require(settingsPath);
  var config = require(path.join(root, 'src/pkjs/config.js'));
  var items = [];
  (function walk(list) {
    (list || []).forEach(function(item) {
      if (item && item.messageKey) { items.push(item); }
      if (item && Array.isArray(item.items)) { walk(item.items); }
    });
  }(config));
  var prompt = items.filter(function(item) { return item.messageKey === 'SystemPrompt'; })[0];
  assert.equal(prompt.defaultValue, settings.DEFAULT_SETTINGS.SystemPrompt);
  assert.match(settings.DEFAULT_SETTINGS.SystemPrompt, /\$DATETIME/);
  assert.doesNotMatch(settings.DEFAULT_SETTINGS.SystemPrompt, /Format your responses in markdown/);
  assert.ok(fs.readFileSync(path.join(root, 'src/config/app.js'), 'utf8')
    .indexOf(settings.DEFAULT_SETTINGS.SystemPrompt) !== -1);
});
