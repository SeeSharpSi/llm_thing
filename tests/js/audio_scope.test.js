'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var path = require('node:path');
var FakeXMLHttpRequest = require('./helpers/fake_xhr');
var FakeLocalStorage = require('./helpers/fake_local_storage');
var installFakeTimers = require('./helpers/fake_timers');
var load = require('./helpers/load_with_stubs');

var audioPath = path.resolve(__dirname, '../../src/pkjs/audio_input');
var timers;

function providerList() {
  return [
    { id: 'p1', name: 'Main One', endpoint: 'https://main.invalid/v1', apiKey: 'main-key', headers: [], models: ['main-model'] },
    { id: 'p2', name: 'Main Two', endpoint: 'https://main2.invalid/v1', apiKey: 'main2-key', headers: [], models: ['main2-model'] },
    { id: 'p3', name: 'ASR', endpoint: 'https://asr.invalid/v1', apiKey: 'asr-key', headers: [], models: ['asr-model'] },
    { id: 'p4', name: 'Voice', endpoint: 'https://voice.invalid/v1', apiKey: 'voice-key', headers: [], models: ['voice-model'] }
  ];
}

function baseSettings(overrides) {
  var settings = {
    ProvidersJson: JSON.stringify(providerList()),
    MainProviderId: 'p1',
    Model: 'main-model',
    TranscriptionProviderId: 'p3',
    TranscriptionModel: 'asr-model',
    AudioProviderId: 'p4',
    AudioModel: 'voice-model',
    CustomTranscription: true,
    AudioMode: false,
    SpokenReplies: false,
    CustomTts: false,
    MaxToolCalls: 0
  };
  Object.keys(overrides || {}).forEach(function(key) { settings[key] = overrides[key]; });
  return settings;
}

function createHarness(settings) {
  FakeXMLHttpRequest.reset();
  var raw = {};
  Object.keys(settings || {}).forEach(function(key) { raw[key] = settings[key]; });
  function saveRaw() {
    global.localStorage.setItem('llm_thing_settings', JSON.stringify(raw));
  }
  saveRaw();

  var state = {
    currentRequest: null,
    errors: [],
    messages: [],
    progress: [],
    modelCalls: [],
    lifecycleFinished: []
  };
  var watch = {
    beginRequestLifecycle: function(id) { state.currentRequest = id; },
    finishRequestLifecycle: function(id) { state.lifecycleFinished.push(id); },
    isCurrentRequest: function(id) { return state.currentRequest === id; },
    sendMessage: function(dict, onSuccess) {
      state.messages.push(dict);
      if (onSuccess) { onSuccess(); }
    },
    sendError: function(id, message, onDone) {
      state.errors.push({ id: id, message: message });
      if (onDone) { onDone(); }
    },
    progressSet: function(id, current, detail) {
      state.progress.push({ id: id, current: current, detail: detail });
    },
    trackXhr: function() { return true; },
    untrackXhr: function() {}
  };
  var model = {
    requestCompletion: function(id, text, wav) {
      state.modelCalls.push({ id: id, text: text, wav: wav });
    }
  };
  var audio = load.loadWithStubs(audioPath, {
    './watch': watch,
    './model': model,
    './provider_headers': function() { return { error: null, rows: [] }; },
    './opencode_session': { applySessionHeader: function() {} }
  });

  return {
    audio: audio,
    state: state,
    rawSettings: function() { return raw; },
    updateSettings: function(patch) {
      Object.keys(patch || {}).forEach(function(key) { raw[key] = patch[key]; });
      saveRaw();
    }
  };
}

function beginRecording(harness, id) {
  id = id === undefined ? 913 : id;
  harness.audio.begin(id);
  harness.audio.start({ sampleRate: 16000, format: 'pcm16le' });
  harness.audio.data({ data: new Uint8Array([1, 0, 2, 0, 3, 0, 4, 0]) });
}

function finishRecording(harness, id) {
  id = id === undefined ? 913 : id;
  harness.audio.submit(id);
  harness.audio.stop();
}

test.beforeEach(function() {
  FakeXMLHttpRequest.reset();
  global.XMLHttpRequest = FakeXMLHttpRequest;
  global.localStorage = new FakeLocalStorage();
  timers = installFakeTimers();
});

test.afterEach(function() {
  timers.restore();
  delete global.XMLHttpRequest;
  delete global.localStorage;
  load.clearModule(audioPath);
});

test('Custom Transcription keeps plain text API compatibility', function() {
  var harness = createHarness(baseSettings());
  beginRecording(harness);
  finishRecording(harness);

  var request = FakeXMLHttpRequest.last();
  assert.equal(FakeXMLHttpRequest.instances.length, 1);
  assert.equal(request.method, 'POST');
  assert.equal(request.url, 'https://asr.invalid/v1/audio/transcriptions');
  assert.equal(request.headers.Authorization, 'Bearer asr-key');
  request.respond(200, '  plain text transcript  ');

  assert.deepEqual(harness.state.modelCalls.map(function(call) { return [call.id, call.text]; }), [[913, 'plain text transcript']]);
  assert.equal(harness.state.modelCalls[0].wav, undefined);
  assert.equal(harness.state.errors.length, 0);
});

test('Custom Transcription accepts string JSON text and transcript fields', function() {
  var harness = createHarness(baseSettings());
  beginRecording(harness);
  finishRecording(harness);
  FakeXMLHttpRequest.last().respond(200, { text: 'json text transcript' });
  assert.equal(harness.state.modelCalls.length, 1);
  assert.equal(harness.state.modelCalls[0].text, 'json text transcript');

  harness = createHarness(baseSettings());
  beginRecording(harness);
  finishRecording(harness);
  FakeXMLHttpRequest.last().respond(200, { transcript: 'json transcript field' });
  assert.equal(harness.state.modelCalls.length, 1);
  assert.equal(harness.state.modelCalls[0].text, 'json transcript field');
});

test('invalid successful transcription payloads are never used as transcripts', function() {
  var payloads = [
    '{"error":"provider failed","text":"should not be used"}',
    '{"error":{"message":"failed"},"transcript":"should not be used"}',
    'null',
    '{"text":123}',
    '{"text":null}',
    '{"text":true}',
    '{"text":{"value":"nested"}}',
    '{"text":["array"]}',
    '{"transcript":42}',
    '[]'
  ];
  payloads.forEach(function(payload) {
    var harness = createHarness(baseSettings());
    beginRecording(harness);
    finishRecording(harness);
    var request = FakeXMLHttpRequest.last();
    request.respond(200, payload);

    assert.equal(harness.state.modelCalls.length, 0, payload);
    assert.equal(harness.state.errors.length, 1, payload);
    assert.equal(harness.state.errors[0].message, 'Transcription failed. Check the transcription provider and model.', payload);
  });
});

test('Direct Audio keeps its configured path and uses a placeholder for invalid transcript payloads', function() {
  var harness = createHarness(baseSettings({ AudioMode: true, CustomTranscription: false }));
  beginRecording(harness);
  finishRecording(harness);

  var request = FakeXMLHttpRequest.last();
  assert.equal(request.url, 'https://voice.invalid/v1/audio/transcriptions');
  assert.equal(request.headers.Authorization, 'Bearer voice-key');
  request.respond(200, '{"text":123}');

  assert.equal(harness.state.errors.length, 0);
  assert.equal(harness.state.modelCalls.length, 1);
  assert.equal(harness.state.modelCalls[0].id, 913);
  assert.equal(harness.state.modelCalls[0].text, '[Voice message]');
  assert.ok(harness.state.modelCalls[0].wav);
});

test('main provider ID change between start and submit prevents transcription and completion', function() {
  var harness = createHarness(baseSettings());
  beginRecording(harness);
  harness.updateSettings({ MainProviderId: 'p2' });
  finishRecording(harness);

  assert.equal(FakeXMLHttpRequest.instances.length, 0);
  assert.equal(harness.state.modelCalls.length, 0);
  assert.equal(harness.state.errors.length, 1);
  assert.equal(harness.state.errors[0].message, 'Recording settings changed. Record again.');
});

test('main provider ID change between submit and stop prevents transcription and completion', function() {
  var harness = createHarness(baseSettings());
  beginRecording(harness);
  harness.audio.submit(913);
  harness.updateSettings({ MainProviderId: 'p2' });
  harness.audio.stop();

  assert.equal(FakeXMLHttpRequest.instances.length, 0);
  assert.equal(harness.state.modelCalls.length, 0);
  assert.equal(harness.state.errors.length, 1);
  assert.equal(harness.state.errors[0].message, 'Recording settings changed. Record again.');
});

test('main provider endpoint change with the same ID prevents transcription and completion', function() {
  var harness = createHarness(baseSettings());
  beginRecording(harness);
  var providers = JSON.parse(harness.rawSettings().ProvidersJson);
  providers[0].endpoint = 'https://changed-main.invalid/v1';
  harness.updateSettings({ ProvidersJson: JSON.stringify(providers) });
  finishRecording(harness);

  assert.equal(FakeXMLHttpRequest.instances.length, 0);
  assert.equal(harness.state.modelCalls.length, 0);
  assert.equal(harness.state.errors.length, 1);
  assert.equal(harness.state.errors[0].message, 'Recording settings changed. Record again.');
});

test('main provider change while transcription is in flight prevents sending transcript to new provider', function() {
  var harness = createHarness(baseSettings());
  beginRecording(harness);
  finishRecording(harness);
  var request = FakeXMLHttpRequest.last();
  assert.equal(request.url, 'https://asr.invalid/v1/audio/transcriptions');

  harness.updateSettings({ MainProviderId: 'p2' });
  request.respond(200, { text: 'private transcript' });

  assert.equal(FakeXMLHttpRequest.instances.length, 1);
  assert.equal(harness.state.modelCalls.length, 0);
  assert.equal(harness.state.errors.length, 1);
  assert.equal(harness.state.errors[0].message, 'Recording settings changed. Record again.');
});

test('main provider endpoint change while transcription is in flight prevents sending transcript to new endpoint', function() {
  var harness = createHarness(baseSettings());
  beginRecording(harness);
  finishRecording(harness);
  var request = FakeXMLHttpRequest.last();
  var providers = JSON.parse(harness.rawSettings().ProvidersJson);
  providers[0].endpoint = 'https://changed-main.invalid/v1';
  harness.updateSettings({ ProvidersJson: JSON.stringify(providers) });

  request.respond(200, { text: 'private transcript' });

  assert.equal(FakeXMLHttpRequest.instances.length, 1);
  assert.equal(harness.state.modelCalls.length, 0);
  assert.equal(harness.state.errors.length, 1);
  assert.equal(harness.state.errors[0].message, 'Recording settings changed. Record again.');
});

test('Direct Audio keeps working when the main provider changes during recording and transcription', function() {
  var harness = createHarness(baseSettings({ AudioMode: true, CustomTranscription: false }));
  beginRecording(harness);
  harness.audio.submit(913);
  harness.updateSettings({ MainProviderId: 'p2' });
  harness.audio.stop();

  var request = FakeXMLHttpRequest.last();
  assert.equal(request.url, 'https://voice.invalid/v1/audio/transcriptions');
  assert.equal(request.headers.Authorization, 'Bearer voice-key');
  harness.updateSettings({ MainProviderId: 'p1' });
  request.respond(200, { text: 'voice question' });

  assert.equal(harness.state.errors.length, 0);
  assert.equal(harness.state.modelCalls.length, 1);
  assert.equal(harness.state.modelCalls[0].id, 913);
  assert.equal(harness.state.modelCalls[0].text, 'voice question');
  assert.ok(harness.state.modelCalls[0].wav);
});

test('Direct Audio still rejects changes to its own configured provider', function() {
  var harness = createHarness(baseSettings({ AudioMode: true, CustomTranscription: false }));
  beginRecording(harness);
  var providers = JSON.parse(harness.rawSettings().ProvidersJson);
  providers[3].endpoint = 'https://changed-voice.invalid/v1';
  harness.updateSettings({ ProvidersJson: JSON.stringify(providers) });
  finishRecording(harness);

  assert.equal(FakeXMLHttpRequest.instances.length, 0);
  assert.equal(harness.state.modelCalls.length, 0);
  assert.equal(harness.state.errors.length, 1);
  assert.equal(harness.state.errors[0].message, 'Recording settings changed. Record again.');
});
