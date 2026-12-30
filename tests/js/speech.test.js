'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var path = require('node:path');
var common = require('../../src/pkjs/settings');
var FakeXMLHttpRequest = require('./helpers/fake_xhr');
var installFakeTimers = require('./helpers/fake_timers');
var load = require('./helpers/load_with_stubs');
var opencodeSession = require('../../src/pkjs/opencode_session');

var speechPath = path.resolve(__dirname, '../../src/pkjs/speech');
var modelPath = path.resolve(__dirname, '../../src/pkjs/model');

function pcmWav(frames, rate) {
  var buffer = Buffer.alloc(44 + frames * 2);
  var i;

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + frames * 2, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(frames * 2, 40);
  for (i = 0; i < frames; i += 1) {
    buffer.writeInt16LE(Math.round(10000 * Math.sin(i / 7)), 44 + i * 2);
  }
  return buffer;
}

function createSpeechWatch() {
  var current = null;
  var tracked = {};
  var watch = {
    current: current,
    tracked: tracked,
    begin: function(requestId) {
      watch.current = requestId;
      tracked[requestId] = [];
    },
    isCurrentRequest: function(requestId) {
      return watch.current !== null && Number(requestId) === Number(watch.current);
    },
    trackXhr: function(requestId, request) {
      if (!watch.isCurrentRequest(requestId)) {
        request.abort();
        return false;
      }
      tracked[requestId] = tracked[requestId] || [];
      tracked[requestId].push(request);
      return true;
    },
    untrackXhr: function(requestId, request) {
      var list = tracked[requestId] || [];
      var index = list.indexOf(request);
      if (index !== -1) { list.splice(index, 1); }
    },
    cancel: function(requestId) {
      var requests;
      var i;
      if (!watch.isCurrentRequest(requestId)) { return false; }
      watch.current = null;
      requests = (tracked[requestId] || []).slice();
      delete tracked[requestId];
      for (i = 0; i < requests.length; i += 1) {
        requests[i].abort();
      }
      return true;
    }
  };
  return watch;
}

function loadSpeech() {
  return load.loadWithStubs(speechPath, {});
}

function createModelHarness(overrides) {
  overrides = overrides || {};
  FakeXMLHttpRequest.reset();
  opencodeSession.resetForTests();
  global.XMLHttpRequest = FakeXMLHttpRequest;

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
  var sendCallbacks = [];
  var watch = {
    responses: [],
    preparedResponses: [],
    errors: [],
    retryAvailableErrors: [],
    inlineAudio: [],
    audioReady: [],
    events: [],
    progressStarts: [],
    progress: [],
    finishedRequestIds: [],
    canceledRequestIds: [],
    trackedXhrs: trackedXhrs,
    beginRequestLifecycle: function(id) {
      var key;
      var old;
      currentRequest = id;
      for (key in trackedXhrs) {
        if (Object.prototype.hasOwnProperty.call(trackedXhrs, key) &&
            Number(key) !== Number(id)) {
          old = trackedXhrs[key].slice();
          delete trackedXhrs[key];
          old.forEach(function(request) { request.abort(); });
        }
      }
      trackedXhrs[id] = trackedXhrs[id] || [];
    },
    finishRequestLifecycle: function(id) {
      watch.finishedRequestIds.push(id);
      delete trackedXhrs[id];
    },
    cancelRequestLifecycle: function(id) {
      if (id !== currentRequest) { return false; }
      currentRequest = null;
      watch.canceledRequestIds.push(id);
      (trackedXhrs[id] || []).slice().forEach(function(request) { request.abort(); });
      delete trackedXhrs[id];
      return true;
    },
    isCurrentRequest: function(id) {
      return currentRequest !== null && id === currentRequest;
    },
    trackXhr: function(id, request) {
      if (id !== currentRequest) { request.abort(); return false; }
      trackedXhrs[id] = trackedXhrs[id] || [];
      trackedXhrs[id].push(request);
      watch.events.push('xhr:' + id);
      return true;
    },
    untrackXhr: function(id, request) {
      var list = trackedXhrs[id] || [];
      var index = list.indexOf(request);
      if (index !== -1) { list.splice(index, 1); }
    },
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
    setAudioReply: function(id, bytes) {
      watch.inlineAudio.push({ id: id, bytes: bytes });
    },
    sendAudioReady: function(id, bytes) {
      watch.audioReady.push({ id: id, bytes: bytes });
    },
    sendResponse: function(id, currentSettings, text, callback, onTransferFailure) {
      watch.responses.push(text);
      watch.events.push('text:' + id);
      if (overrides.deferResponse) {
        sendCallbacks.push({ callback: callback, onTransferFailure: onTransferFailure });
        return;
      }
      if (callback) { callback(null); }
    },
    sendPreparedResponse: function(id, text, callback) {
      watch.preparedResponses.push(text);
      if (callback) { callback(null); }
    },
    sendCallbacks: sendCallbacks
  };

  var chatStore = {
    saved: [],
    listChats: function() { return []; },
    getChat: function() { return null; },
    deleteChat: function() { return false; },
    deleteAllChats: function() {},
    saveChatHistory: function(id, messages) { this.saved.push(messages); return { id: id || 'saved' }; }
  };
  var endpointCache = {
    get: function() { return ''; },
    remember: function() { return true; }
  };
  var tools = {
    discoverPhoneTools: function(currentSettings, id, callback) { callback(null, [], {}); },
    runToolCalls: function(id, calls, map, callback) { callback([]); },
    formatToolCallLabel: function(call) { return call.name || 'tool'; }
  };
  var model = load.loadWithStubs(modelPath, {
    './settings': commonStub,
    './watch': watch,
    './tools': tools,
    './chat_store': chatStore,
    './endpoint_cache': endpointCache
  });

  return { model: model, settings: settings, watch: watch, chatStore: chatStore };
}

test('deriveSpeechUrl maps provider endpoints to audio speech', function() {
  var speech = loadSpeech();

  assert.equal(speech.deriveSpeechUrl('https://voice.invalid/v1'),
    'https://voice.invalid/v1/audio/speech');
  assert.equal(speech.deriveSpeechUrl('https://voice.invalid/v1/chat/completions?x=1#y'),
    'https://voice.invalid/v1/audio/speech');
  assert.equal(speech.deriveSpeechUrl('http://localhost:8080/v1/responses'),
    'http://localhost:8080/v1/audio/speech');
  assert.equal(speech.deriveSpeechUrl('https://voice.invalid/v1/audio/speech/'),
    'https://voice.invalid/v1/audio/speech');
  assert.equal(speech.deriveSpeechUrl('https://voice.invalid'), '');
  assert.equal(speech.deriveSpeechUrl('not a url'), '');
});

test('speech providers use separate audio and custom TTS credentials', function() {
  var speech = loadSpeech();
  var settings = {
    Endpoint: 'https://main.invalid/v1/responses',
    ApiKey: 'main-key',
    ProviderHeadersJson: '[]',
    Model: 'main-model',
    RequestTimeoutMs: 45000,
    AudioVoice: 'female',
    AudioEndpoint: 'https://audio.invalid/v1',
    TtsEndpoint: 'https://tts.invalid/v1',
    TtsApiKey: 'tts-key',
    TtsHeadersJson: '[]',
    TtsModel: 'tts-model'
  };

  assert.deepEqual(speech.audioSpeechProvider(settings), {
    endpoint: 'https://audio.invalid/v1',
    apiKey: 'main-key',
    headersJson: '[]',
    model: 'main-model',
    timeout: 45000,
    voice: 'female'
  });
  assert.deepEqual(speech.customTtsProvider(settings), {
    endpoint: 'https://tts.invalid/v1',
    apiKey: 'tts-key',
    headersJson: '[]',
    model: 'tts-model',
    timeout: 45000,
    voice: 'female'
  });
});

test('requestSpeechAudio posts bounded WAV synthesis and decodes audio bytes', function() {
  var timers = installFakeTimers();
  var speech = loadSpeech();
  var watch = createSpeechWatch();
  var received = 'unset';
  var headers;
  var request;
  var body;

  FakeXMLHttpRequest.reset();
  global.XMLHttpRequest = FakeXMLHttpRequest;
  watch.begin(12);
  headers = JSON.stringify({
    origin: 'https://voice.invalid',
    rows: [{ name: 'X-Speech', value: 'one' }]
  });
  try {
    speech.requestSpeechAudio({ requestId: 12 }, {
      endpoint: 'https://voice.invalid/v1',
      apiKey: 'secret',
      headersJson: headers,
      model: 'voice-model',
      timeout: 999999,
      voice: 'female'
    }, '  Hello there  ', function(bytes) { received = bytes; }, {
      watch: watch,
      isCurrent: function() { return watch.isCurrentRequest(12); }
    });

    request = FakeXMLHttpRequest.last();
    assert.equal(request.method, 'POST');
    assert.equal(request.url, 'https://voice.invalid/v1/audio/speech');
    assert.equal(request.responseType, 'arraybuffer');
    assert.equal(request.timeout, 30000, 'speech timeout is capped separately');
    assert.equal(request.headers['Content-Type'], 'application/json');
    assert.equal(request.headers.Authorization, 'Bearer secret');
    assert.equal(request.headers['X-Speech'], 'one');
    body = JSON.parse(request.body);
    assert.deepEqual(body, {
      model: 'voice-model',
      input: 'Hello there',
      response_format: 'wav',
      voice: 'female'
    });
    assert.equal(watch.tracked[12].length, 1);
    assert.equal(speech.activeCount(), 1);
    assert.equal(timers.timers.filter(function(timer) { return !timer.cleared; }).length, 1);

    request.respond(200, pcmWav(2400, 24000), { 'content-type': 'audio/wav' });
    assert.ok(received instanceof Uint8Array);
    assert.ok(received.length > 0);
    assert.equal(watch.tracked[12].length, 0);
    assert.equal(speech.activeCount(), 0, 'settled speech handle is released');
    assert.equal(timers.timers.filter(function(timer) { return !timer.cleared; }).length, 0);
  } finally {
    timers.restore();
  }
});

test('requestSpeechAudio watchdog aborts a stalled speech request', function() {
  var timers = installFakeTimers();
  var speech = loadSpeech();
  var watch = createSpeechWatch();
  var calls = [];
  var request;
  var timer;

  FakeXMLHttpRequest.reset();
  global.XMLHttpRequest = FakeXMLHttpRequest;
  watch.begin(14);
  try {
    speech.requestSpeechAudio({ requestId: 14 }, {
      endpoint: 'https://voice.invalid/v1',
      headersJson: '[]',
      model: 'voice-model',
      timeout: 120
    }, 'Hello', function(bytes) { calls.push(bytes); }, {
      watch: watch,
      isCurrent: function() { return watch.isCurrentRequest(14); }
    });
    request = FakeXMLHttpRequest.last();
    assert.equal(request.timeout, 120);
    timer = timers.timers.filter(function(candidate) {
      return !candidate.cleared && candidate.delay === 120;
    })[0];
    assert.ok(timer, 'watchdog timer armed with the bounded timeout');

    timers.run(timer.id);
    assert.equal(request.aborted, true);
    assert.deepEqual(calls, [null]);
    assert.equal(watch.tracked[14].length, 0);
    assert.equal(speech.activeCount(), 0, 'timed out speech handle is released');
  } finally {
    timers.restore();
  }
});

test('requestSpeechAudio ignores stale responses, canceled requests, and invalid providers', function() {
  var timers = installFakeTimers();
  var speech = loadSpeech();
  var watch = createSpeechWatch();
  var calls = [];
  var current = true;
  var request;
  var handle;

  FakeXMLHttpRequest.reset();
  global.XMLHttpRequest = FakeXMLHttpRequest;
  watch.begin(16);
  try {
    speech.requestSpeechAudio({ requestId: 16 }, {
      endpoint: 'https://voice.invalid/v1',
      headersJson: '[]',
      model: 'voice-model',
      timeout: 1000
    }, 'Hello', function(bytes) { calls.push(bytes); }, {
      watch: watch,
      isCurrent: function() { return current; }
    });
    request = FakeXMLHttpRequest.last();
    current = false;
    request.respond(200, pcmWav(800, 24000));
    assert.deepEqual(calls, [], 'stale speech is not delivered');
    assert.equal(watch.tracked[16].length, 0);

    current = true;
    handle = speech.requestSpeechAudio({ requestId: 16 }, {
      endpoint: 'https://voice.invalid/v1',
      headersJson: '[]',
      model: 'voice-model',
      timeout: 1000
    }, 'Hello', function(bytes) { calls.push(bytes); }, {
      watch: watch,
      isCurrent: function() { return current; }
    });
    request = FakeXMLHttpRequest.last();
    handle.cancel();
    assert.equal(request.aborted, true);
    assert.deepEqual(calls, [], 'canceled speech is not delivered');
    assert.equal(watch.tracked[16].length, 0);

    handle = speech.requestSpeechAudio({ requestId: 16 }, {
      endpoint: 'https://voice.invalid/v1',
      headersJson: '[]',
      model: 'voice-model',
      timeout: 1000
    }, 'Hello', function(bytes) { calls.push(bytes); }, {
      watch: watch,
      isCurrent: function() { return true; }
    });
    FakeXMLHttpRequest.last().respond(500, 'failed');
    assert.deepEqual(calls, [null], 'speech failure returns no bytes');

    handle = speech.requestSpeechAudio({ requestId: 16 }, {
      endpoint: 'not a url',
      headersJson: '[]',
      model: 'voice-model',
      timeout: 1000
    }, 'Hello', function(bytes) { calls.push(bytes); }, {
      watch: watch,
      isCurrent: function() { return true; }
    });
    assert.deepEqual(calls, [null, null]);
    assert.ok(handle);
    assert.equal(speech.activeCount(), 0);
  } finally {
    timers.restore();
  }
});

test('buffered text is delivered before auxiliary TTS and TTS uses stripped answer text', function() {
  var harness = createModelHarness({
    settings: {
      CustomTts: true,
      ShowThinking: true,
      TtsEndpoint: 'https://tts.invalid/v1',
      TtsApiKey: 'tts-key',
      TtsModel: 'tts-model',
      AudioVoice: 'female'
    }
  });
  var speech;

  harness.model.requestCompletion(701, 'Question');
  FakeXMLHttpRequest.last().respond(200, {
    output: [
      { type: 'reasoning', summary: [{ type: 'summary_text', text: 'internal' }] },
      { type: 'message', content: [{ type: 'output_text', text: 'Speak this' }] }
    ]
  });

  assert.deepEqual(harness.watch.responses, ['Thinking:\ninternal\n\nAnswer:\nSpeak this']);
  assert.equal(harness.watch.inlineAudio.length, 0);
  assert.deepEqual(harness.watch.audioReady, [], 'text is delivered while speech is pending');
  speech = FakeXMLHttpRequest.last();
  assert.equal(speech.url, 'https://tts.invalid/v1/audio/speech');
  assert.equal(speech.timeout, 30000);
  assert.deepEqual(JSON.parse(speech.body), {
    model: 'tts-model',
    input: 'Speak this',
    response_format: 'wav',
    voice: 'female'
  });

  speech.respond(200, pcmWav(2400, 24000));
  assert.equal(harness.watch.audioReady.length, 1);
  assert.equal(harness.watch.audioReady[0].id, 701);
  assert.ok(harness.watch.audioReady[0].bytes instanceof Uint8Array);
});

test('auxiliary audio waits for text delivery acknowledgement', function() {
  var harness = createModelHarness({
    deferResponse: true,
    settings: {
      CustomTts: true,
      TtsEndpoint: 'https://tts.invalid/v1',
      TtsModel: 'tts-model'
    }
  });
  var speech;

  harness.model.requestCompletion(702, 'Question');
  FakeXMLHttpRequest.last().respond(200, { output_text: 'Typed reply' });
  speech = FakeXMLHttpRequest.last();
  assert.equal(speech.url, 'https://tts.invalid/v1/audio/speech');
  speech.respond(200, pcmWav(1200, 24000));
  assert.deepEqual(harness.watch.audioReady, [], 'audio waits until the text transfer completes');

  harness.watch.sendCallbacks[0].callback(null);
  assert.equal(harness.watch.audioReady.length, 1);
  assert.equal(harness.watch.audioReady[0].id, 702);
  assert.ok(harness.watch.audioReady[0].bytes instanceof Uint8Array);
});

test('failed text delivery discards pending audio and cancels in-flight speech', function() {
  var pendingAudioHarness = createModelHarness({
    deferResponse: true,
    settings: {
      CustomTts: true,
      TtsEndpoint: 'https://tts.invalid/v1',
      TtsModel: 'tts-model'
    }
  });
  var inFlightHarness = createModelHarness({
    deferResponse: true,
    settings: {
      CustomTts: true,
      TtsEndpoint: 'https://tts.invalid/v1',
      TtsModel: 'tts-model'
    }
  });
  var speech;

  pendingAudioHarness.model.requestCompletion(703, 'Question');
  FakeXMLHttpRequest.last().respond(200, { output_text: 'Answer' });
  speech = FakeXMLHttpRequest.last();
  speech.respond(200, pcmWav(1200, 24000));
  pendingAudioHarness.watch.sendCallbacks[0].callback(new Error('delivery failed'));
  assert.deepEqual(pendingAudioHarness.watch.audioReady, []);

  inFlightHarness.model.requestCompletion(704, 'Question');
  FakeXMLHttpRequest.last().respond(200, { output_text: 'Answer' });
  speech = FakeXMLHttpRequest.last();
  inFlightHarness.watch.sendCallbacks[0].callback(new Error('delivery failed'));
  assert.equal(speech.aborted, true);
  assert.deepEqual(inFlightHarness.watch.audioReady, []);
});

test('stale speech after chat reset or a new prompt is not sent', function() {
  var resetHarness = createModelHarness({
    settings: {
      CustomTts: true,
      TtsEndpoint: 'https://tts.invalid/v1',
      TtsModel: 'tts-model'
    }
  });
  var promptHarness = createModelHarness({
    settings: {
      CustomTts: true,
      TtsEndpoint: 'https://tts.invalid/v1',
      TtsModel: 'tts-model'
    }
  });
  var staleSpeech;
  var oldSpeech;

  resetHarness.model.requestCompletion(705, 'Question');
  FakeXMLHttpRequest.last().respond(200, { output_text: 'Answer' });
  staleSpeech = FakeXMLHttpRequest.last();
  resetHarness.model.resetChatHistory();
  assert.equal(staleSpeech.aborted, true, 'reset aborts pending speech XHR');
  staleSpeech.respond(200, pcmWav(1200, 24000));
  assert.deepEqual(resetHarness.watch.audioReady, [], 'reset generation rejects late audio');

  promptHarness.model.requestCompletion(706, 'First');
  FakeXMLHttpRequest.last().respond(200, { output_text: 'First answer' });
  oldSpeech = FakeXMLHttpRequest.last();
  promptHarness.model.requestCompletion(707, 'Second');
  assert.equal(oldSpeech.aborted, true, 'new prompt aborts stale speech XHR');
  oldSpeech.respond(200, pcmWav(1200, 24000));
  assert.deepEqual(promptHarness.watch.audioReady, [], 'stale request audio is never announced');
});

test('accepted text keeps in-flight auxiliary speech cancellable by a new prompt', function() {
  var harness = createModelHarness({
    deferResponse: true,
    settings: {
      CustomTts: true,
      TtsEndpoint: 'https://tts.invalid/v1',
      TtsModel: 'tts-model'
    }
  });
  var speech;

  harness.model.requestCompletion(709, 'Question');
  FakeXMLHttpRequest.last().respond(200, { output_text: 'Answer' });
  speech = FakeXMLHttpRequest.last();
  assert.equal(speech.url, 'https://tts.invalid/v1/audio/speech');
  harness.watch.sendCallbacks[0].callback(null);
  assert.ok((harness.watch.trackedXhrs[709] || []).indexOf(speech) !== -1,
    'speech XHR is reattached after the response lifecycle finishes');

  harness.model.requestCompletion(710, 'Next prompt');
  assert.equal(speech.aborted, true);
  assert.deepEqual(harness.watch.audioReady, []);

  var cancelHarness = createModelHarness({
    deferResponse: true,
    settings: {
      CustomTts: true,
      TtsEndpoint: 'https://tts.invalid/v1',
      TtsModel: 'tts-model'
    }
  });
  cancelHarness.model.requestCompletion(711, 'Question');
  FakeXMLHttpRequest.last().respond(200, { output_text: 'Answer' });
  var canceledSpeech = FakeXMLHttpRequest.last();
  cancelHarness.watch.sendCallbacks[0].callback(null);
  assert.equal(cancelHarness.model.cancelCompletion(711), true);
  assert.equal(canceledSpeech.aborted, true);
  canceledSpeech.respond(200, pcmWav(1200, 24000));
  assert.deepEqual(cancelHarness.watch.audioReady, []);
});

test('custom TTS is skipped when disabled or changed after the prompt was issued', function() {
  var runs = [
    {
      name: 'newly enabled',
      initial: { CustomTts: false },
      mutate: { CustomTts: true }
    },
    {
      name: 'disabled',
      initial: { CustomTts: true },
      mutate: { CustomTts: false }
    },
    {
      name: 'provider changed',
      initial: { CustomTts: true },
      mutate: { TtsProviderId: 'tts-b', TtsEndpoint: 'https://tts-b.invalid/v1', TtsModel: 'model-b' }
    },
    {
      name: 'provider id changed same endpoint',
      initial: { CustomTts: true },
      mutate: { TtsProviderId: 'tts-b' }
    },
    {
      name: 'endpoint changed same provider',
      initial: { CustomTts: true },
      mutate: { TtsEndpoint: 'https://changed.invalid/v1' }
    }
  ];

  runs.forEach(function(run, index) {
    var settings = {
      CustomTts: run.initial.CustomTts,
      TtsProviderId: 'tts-a',
      TtsEndpoint: 'https://tts-a.invalid/v1',
      TtsApiKey: 'tts-key-a',
      TtsHeadersJson: '[]',
      TtsModel: 'model-a'
    };
    var harness = createModelHarness({ settings: settings });
    var requestId = 720 + index;

    harness.model.requestCompletion(requestId, 'Question');
    Object.keys(run.mutate).forEach(function(key) {
      harness.settings[key] = run.mutate[key];
    });
    FakeXMLHttpRequest.last().respond(200, { output_text: 'Answer' });

    assert.equal(FakeXMLHttpRequest.instances.length, 1, run.name + ': no speech request');
    assert.deepEqual(harness.watch.responses, ['Answer'], run.name + ': text still delivered');
    assert.deepEqual(harness.watch.audioReady, [], run.name + ': no audio announced');
  });
});

test('custom TTS suppresses audio if provider changes while synthesis is pending', function() {
  var harness = createModelHarness({
    settings: {
      CustomTts: true,
      TtsProviderId: 'tts-a',
      TtsEndpoint: 'https://tts-a.invalid/v1',
      TtsModel: 'tts-model'
    }
  });

  harness.model.requestCompletion(730, 'Question');
  FakeXMLHttpRequest.last().respond(200, { output_text: 'Answer' });
  var speech = FakeXMLHttpRequest.last();
  assert.equal(speech.url, 'https://tts-a.invalid/v1/audio/speech');
  harness.settings.TtsProviderId = 'tts-b';
  harness.settings.TtsEndpoint = 'https://tts-b.invalid/v1';
  speech.respond(200, pcmWav(1200, 24000));
  assert.deepEqual(harness.watch.audioReady, []);
  assert.equal(FakeXMLHttpRequest.instances.length, 2, 'no request was rerouted to the new provider');
});

test('inline Direct Audio reply remains inline and starts no auxiliary speech', function() {
  var harness = createModelHarness({
    settings: {
      AudioMode: true,
      AudioEndpoint: 'https://voice.invalid/v1',
      AudioModel: 'voice-model',
      AudioApiKey: 'audio-key',
      SpokenReplies: true,
      Model: 'voice-model',
      ApiKey: 'audio-key',
      Endpoint: 'https://voice.invalid/v1'
    }
  });

  harness.model.requestCompletion(708, '[Voice message]', 'wav-base64');
  assert.equal(FakeXMLHttpRequest.instances.length, 1);
  FakeXMLHttpRequest.last().respond(200, {
    choices: [{ message: {
      content: 'Inline answer',
      audio: { data: Buffer.alloc(4800).toString('base64'), format: 'pcm16' }
    } }]
  });

  assert.deepEqual(harness.watch.responses, ['Inline answer']);
  assert.equal(harness.watch.inlineAudio.length, 1);
  assert.equal(harness.watch.inlineAudio[0].id, 708);
  assert.ok(harness.watch.inlineAudio[0].bytes instanceof Uint8Array);
  assert.deepEqual(harness.watch.audioReady, []);
  assert.equal(FakeXMLHttpRequest.instances.length, 1, 'no /audio/speech request for inline audio');
});
