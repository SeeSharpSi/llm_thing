'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('node:fs');
var path = require('node:path');
var vm = require('node:vm');
var createFakePebble = require('../js/helpers/fake_pebble');
var FakeLocalStorage = require('../js/helpers/fake_local_storage');
var FakeXMLHttpRequest = require('../js/helpers/fake_xhr');

var root = path.resolve(__dirname, '../..');

function createBundleHarness(storageValues, manualSends, pluginOptions) {
  var source = fs.readFileSync(path.join(root, 'build/pebble-js-app.js'), 'utf8');
  var pebble = createFakePebble({ manualSends: !!manualSends });
  var localStorage = new FakeLocalStorage(storageValues);
  var timers = pluginOptions && pluginOptions.timers;
  var sandbox = {
    Pebble: pebble,
    localStorage: localStorage,
    XMLHttpRequest: FakeXMLHttpRequest,
    navigator: {},
    console: { log: function() {}, error: function() {}, warn: function() {} },
    setTimeout: timers ? timers.setTimeout : setTimeout,
    clearTimeout: timers ? timers.clearTimeout : clearTimeout,
    Date: Date,
    Math: Math,
    JSON: JSON,
    encodeURIComponent: encodeURIComponent,
    decodeURIComponent: decodeURIComponent
  };

  FakeXMLHttpRequest.reset();
  if (pluginOptions && pluginOptions.worker) {
    Object.assign(sandbox, pluginOptions.worker);
  }
  if (pluginOptions) {
    pebble.enumeratePlugins = function() { return pluginOptions.plugins || []; };
    pebble.pluginSubscriptions = [];
    pebble.subscribeToSource = function(request) {
      var subscription = { request: request, unsubscribed: false };
      subscription.unsubscribe = function() { subscription.unsubscribed = true; };
      pebble.pluginSubscriptions.push(subscription);
      return subscription;
    };
    pebble.actionInvocations = [];
    pebble.invokeAction = function(request) {
      var invocation = { plugin: request.plugin, action: request.action, args: request.args };
      var resolveResult;
      var rejectResult;
      var pending = {
        request: invocation,
        resolve: function(value) { if (resolveResult) { resolveResult(value); } },
        reject: function(error) { if (rejectResult) { rejectResult(error); } }
      };
      pebble.actionInvocations.push(pending);
      return {
        then: function(resolve, reject) {
          resolveResult = resolve;
          rejectResult = reject;
          return this;
        },
        catch: function(reject) {
          rejectResult = reject;
          return this;
        }
      };
    };
  }
  vm.runInNewContext(source, sandbox, { filename: 'build/pebble-js-app.js' });

  return {
    pebble: pebble,
    localStorage: localStorage,
    timers: timers
  };
}

function configRequest(pebble, data) {
  const replies = [];
  pebble.emit('configmessage', {
    data: JSON.parse(JSON.stringify(data)),
    respond: reply => replies.push(JSON.parse(JSON.stringify(reply)))
  });
  assert.equal(replies.length, 1, data.type);
  return replies[0];
}

function saveDraft(pebble, updates) {
  const loaded = configRequest(pebble, { type: 'load' });
  assert.equal(loaded.ok, true);
  return configRequest(pebble, { type: 'save', settings: { ...loaded.settings, ...updates } });
}

function createManualTimers() {
  var scheduled = [];
  var nextId = 1;

  return {
    setTimeout: function(callback, delay) {
      var timer = { id: nextId, callback: callback, delay: delay, cleared: false };
      nextId += 1;
      scheduled.push(timer);
      return timer.id;
    },
    clearTimeout: function(id) {
      scheduled.forEach(function(timer) { if (timer.id === id) { timer.cleared = true; } });
    },
    activeDelays: function() {
      return scheduled.filter(function(timer) { return !timer.cleared; }).map(function(timer) { return timer.delay; });
    },
    runDelay: function(delay) {
      var timer = scheduled.filter(function(candidate) {
        return !candidate.cleared && candidate.delay === delay;
      })[0];
      if (timer) {
        timer.cleared = true;
        timer.callback();
        return true;
      }
      return false;
    }
  };
}

function flushManualSends(pebble) {
  var sends = 0;
  var maxSends = 1000;

  while (pebble.pendingSendCount()) {
    assert.ok(sends < maxSends, 'AppMessage queue drained within ' + maxSends + ' sends');
    pebble.flushNextSend();
    sends += 1;
  }
}

function collectStringValues(value) {
  var result = '';
  var key;

  if (typeof value === 'string') {
    return value;
  }
  if (!value || typeof value !== 'object') {
    return result;
  }
  for (key in value) {
    if (Object.prototype.hasOwnProperty.call(value, key)) {
      result += collectStringValues(value[key]);
    }
  }
  return result;
}

function hasUnpairedSurrogate(value) {
  var i;
  var code;
  var next;

  for (i = 0; i < value.length; i += 1) {
    code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return true;
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function savedChatsFixture() {
  return JSON.stringify({
    version: 1,
    chats: [
      {
        id: 'old-fixture',
        title: 'Old fixture',
        createdAt: 50,
        updatedAt: 100,
        messages: [
          { role: 'user', content: 'old loaded user history' },
          { role: 'assistant', content: 'old loaded assistant history' }
        ]
      },
      {
        id: 'saved-fixture',
        title: 'Loaded fixture',
        createdAt: 150,
        updatedAt: 200,
        messages: [
          { role: 'user', content: 'loaded user history' },
          { role: 'assistant', content: 'loaded assistant history' }
        ]
      }
    ]
  });
}

function pluginAction(uuid, name, parameters, description) {
  return {
    uuid: uuid,
    name: 'Action test plugin',
    actions: [{ name: name, description: description || name, parameters: parameters }]
  };
}

function beginPluginActionCall(pebble, requestId, args) {
  var request;
  var body;
  var tools;

  pebble.emit('appmessage', { payload: { RequestId: requestId, RequestText: 'Run plugin action' } });
  request = FakeXMLHttpRequest.last();
  body = JSON.parse(request.body);
  tools = (body.tools || []).filter(function(tool) {
    return tool.type === 'function' && tool.name.indexOf('pebble_plugin_action_') === 0;
  });
  return { request: request, body: body, tools: tools, args: args };
}

function respondWithActionCall(request, tool, args, callId) {
  request.respond(200, {
    output: [{
      type: 'function_call',
      call_id: callId,
      name: tool.name,
      arguments: JSON.stringify(args)
    }]
  });
}

function actionApprovalMessage(pebble, requestId) {
  return pebble.messages.filter(function(message) {
    return message.ApprovalRequest === 1 && Number(message.RequestId) === requestId;
  }).slice(-1)[0];
}

function emitActionApproval(pebble, requestId, approvalId, decision) {
  pebble.emit('appmessage', { payload: {
    RequestId: requestId,
    ApprovalId: approvalId,
    ApprovalDecision: decision
  } });
}

function audioHarness(overrides) {
  const settings = Object.assign({
    Endpoint: 'https://text.invalid/v1/responses', ApiKey: 'text-only', Model: 'text',
    AudioMode: true, AudioEndpoint: 'https://voice.invalid/v1', AudioModel: 'voice',
    AudioApiKey: 'audio-only', SpokenReplies: true, ConfirmPlayback: true,
    PebbleMemoryToolEnabled: true, MaxToolCalls: 1, PreserveChats: true
  }, overrides);
  const harness = createBundleHarness({ llm_thing_settings: JSON.stringify(settings) });
  const pebble = harness.pebble;
  const send = payload => pebble.emit('appmessage', { payload: { RequestId: 913, ...payload } });
  pebble.emit('ready');
  send({ AudioStart: 1 });
  pebble.emit('audiostreamstart', { sampleRate: 16000, format: 'pcm16le' });
  const samples = new Int16Array(4000);
  for (let i = 0; i < samples.length; i++) samples[i] = 12000 * Math.sin(i / 8);
  pebble.emit('audiostream', { data: samples.buffer });
  return { ...harness, send, samples, settings };
}

function accessHeaders(origin, value) {
  return JSON.stringify({ origin, rows: [
    { name: 'X-Client', value: 'client' },
    { name: 'X-Session', value }
  ] });
}

function acceptTranscription(transcript) {
  const request = FakeXMLHttpRequest.last();
  assert.equal(request.url, 'https://voice.invalid/v1/audio/transcriptions');
  const body = Buffer.from(request.body).toString('latin1');
  assert.match(body, /name="model"\r\n\r\nvoice\r\n/);
  assert.match(body, /name="file"; filename="speech\.wav"/);
  assert.ok(request.body && typeof request.body.byteLength === 'number');
  request.respond(200, { text: transcript || 'Voice transcript' });
  return FakeXMLHttpRequest.last();
}

function submitRecording(harness, transcript) {
  harness.send({ AudioSubmit: 1 });
  harness.pebble.emit('audiostreamstop', {});
  return acceptTranscription(transcript);
}

function startRecording(pebble, requestId, samples) {
  pebble.emit('appmessage', { payload: { RequestId: requestId, AudioStart: 1 } });
  pebble.emit('audiostreamstart', { sampleRate: 16000, format: 'pcm16le' });
  pebble.emit('audiostream', { data: samples.buffer });
}

function standaloneAudioReplies(pebble, requestId) {
  return pebble.messages.filter(function(message) {
    return message.AudioReply !== undefined && !message.ResponseDone &&
      Number(message.RequestId) === Number(requestId);
  });
}

function customTtsHarness(overrides) {
  const providers = [
    { id: 'main', name: 'Main', endpoint: 'https://main.invalid/v1', apiKey: 'main-key',
      headers: [], models: ['main-model'] },
    { id: 'tts', name: 'TTS', endpoint: 'https://tts.invalid/v1', apiKey: 'tts-key',
      headers: [], models: ['tts-model'] }
  ];
  const settings = Object.assign({
    ProvidersJson: JSON.stringify(providers), MainProviderId: 'main', Model: 'main-model',
    TtsProviderId: 'tts', TtsModel: 'tts-model', CustomTts: true,
    ConfirmPlayback: true, PlaybackVolume: 75, MaxToolCalls: 0
  }, overrides);
  const harness = createBundleHarness({ llm_thing_settings: JSON.stringify(settings) });
  harness.pebble.emit('ready');
  return harness;
}

test('Direct Audio sends WAV and tool follow-ups only to the audio provider and keeps recordings out of history', () => {
  const { pebble, send, samples, localStorage, settings } = audioHarness({
    ProviderHeadersJson: accessHeaders('https://text.invalid', 'text-token'),
    AudioHeadersJson: accessHeaders('https://voice.invalid', 'voice-token')
  });
  assert.ok(pebble.messages.some(m => m.AudioReady && m.RequestId === 913));
  send({ AudioSubmit: 1 });
  assert.equal(FakeXMLHttpRequest.last(), undefined);
  pebble.emit('audiostreamstop', {});
  const transcribeRequest = FakeXMLHttpRequest.last();
  assert.equal(transcribeRequest.url, 'https://voice.invalid/v1/audio/transcriptions');
  assert.equal(transcribeRequest.headers.Authorization, 'Bearer audio-only');
  assert.equal(transcribeRequest.headers['X-Session'], 'voice-token');
  const multipart = Buffer.from(transcribeRequest.body).toString('latin1');
  assert.match(multipart, /name="model"\r\n\r\nvoice\r\n/);
  assert.match(multipart, /name="file"; filename="speech\.wav"/);
  assert.ok(multipart.includes(Buffer.from(samples.buffer).toString('latin1')));
  transcribeRequest.respond(200, { text: 'First spoken question' });
  const first = FakeXMLHttpRequest.last();
  const body = JSON.parse(first.body);
  assert.equal(first.url, 'https://voice.invalid/v1/chat/completions');
  assert.equal(first.headers.Authorization, 'Bearer audio-only');
  assert.equal(first.headers['X-Session'], 'voice-token');
  assert.equal(body.model, 'voice');
  assert.deepEqual(body.audio, { format: 'wav', voice: 'alloy' });
  assert.deepEqual(body.modalities, ['text', 'audio']);
  const audio = body.messages.at(-1).content[0].input_audio;
  const wav = Buffer.from(audio.data, 'base64');
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.deepEqual(wav.subarray(44), Buffer.from(samples.buffer));
  first.respond(200, { choices: [{ message: { role: 'assistant', tool_calls: [{
    id: 'memory', type: 'function', function: { name: 'pebble_memory_search', arguments: '{}' }
  }] } }] });
  const follow = FakeXMLHttpRequest.last();
  assert.notEqual(follow, first);
  assert.equal(follow.url, first.url);
  assert.equal(follow.headers.Authorization, 'Bearer audio-only');
  assert.equal(follow.headers['X-Session'], 'voice-token');
  const result = JSON.parse(follow.body).messages.find(m => m.role === 'tool');
  assert.equal(result.tool_call_id, 'memory');
  assert.match(result.content, /items/);
  follow.respond(200, { choices: [{ message: { audio: { data: audio.data, transcript: 'Hello' } } }] });
  const done = pebble.messages.find(m => m.ResponseDone);
  assert.equal(done.ConfirmPlayback, 1);
  assert.equal(done.PlaybackVolume, 45);
  assert.equal(done.AudioReply, 1000);
  assert.ok(pebble.messages.some(m => m.ResponseChunk === 'Hello'));
  assert.equal(standaloneAudioReplies(pebble, 913).length, 0, 'inline audio stays bundled with ResponseDone');
  assert.ok(!pebble.messages.some(m => m.AudioBytes));
  send({ RequestId: 912, AudioOffset: 0 });
  assert.ok(!pebble.messages.some(m => m.AudioBytes));
  send({ AudioOffset: 0 });
  assert.equal(pebble.messages.at(-1).AudioBytes.length, 880);
  send({ AudioOffset: 880 });
  assert.equal(pebble.messages.at(-1).AudioBytes.length, 120);
  assert.ok(!JSON.stringify(localStorage.values).includes(audio.data));
  assert.deepEqual(JSON.parse(localStorage.getItem('llm_thing_settings')), settings);
  localStorage.setItem('llm_thing_settings', JSON.stringify({ ...settings, AudioMode: false }));
  send({ RequestId: 914, RequestText: 'Continue' });
  assert.equal(FakeXMLHttpRequest.last().url, settings.Endpoint);
  assert.equal(FakeXMLHttpRequest.last().headers.Authorization, 'Bearer text-only');
  assert.equal(FakeXMLHttpRequest.last().headers['X-Session'], 'text-token');
  assert.ok(!FakeXMLHttpRequest.last().body.includes(audio.data));
  assert.match(FakeXMLHttpRequest.last().body, /First spoken question/);
  assert.match(FakeXMLHttpRequest.last().body, /Hello/);
});

test('Direct Audio transcribes each recording and sends earlier transcripts as conversation history', () => {
  const harness = audioHarness({ MaxToolCalls: 0, AudioVoice: '' });
  const firstChat = submitRecording(harness, 'Hello from the watch.');
  assert.equal(firstChat.url, 'https://voice.invalid/v1/chat/completions');
  firstChat.respond(200, { choices: [{ message: { content: 'Hello!' } }] });
  FakeXMLHttpRequest.last().respond(200, testWav(2400, 24000), { 'content-type': 'audio/wav' });
  assert.ok(harness.pebble.messages.some(m => m.ResponseDone));

  const samples = new Int16Array(4000);
  startRecording(harness.pebble, 914, samples);
  harness.pebble.emit('appmessage', { payload: { RequestId: 914, AudioSubmit: 1 } });
  harness.pebble.emit('audiostreamstop', {});
  const transcribe = FakeXMLHttpRequest.last();
  assert.equal(transcribe.url, 'https://voice.invalid/v1/audio/transcriptions');
  transcribe.respond(200, { text: 'What did I say before?' });
  const secondChat = FakeXMLHttpRequest.last();
  assert.equal(secondChat.url, 'https://voice.invalid/v1/chat/completions');
  const messages = JSON.parse(secondChat.body).messages;
  assert.deepEqual(messages.map(m => [m.role, typeof m.content === 'string' ? m.content : '[audio]']), [
    ['system', messages[0].content],
    ['user', 'Hello from the watch.'],
    ['assistant', 'Hello!'],
    ['user', '[audio]']
  ]);
});

test('Direct Audio continues without transcript when transcription is unavailable', () => {
  const harness = audioHarness({ MaxToolCalls: 0, SpokenReplies: false });
  harness.send({ AudioSubmit: 1 });
  harness.pebble.emit('audiostreamstop', {});
  const transcribe = FakeXMLHttpRequest.last();
  assert.equal(transcribe.url, 'https://voice.invalid/v1/audio/transcriptions');
  transcribe.respond(404, 'no transcription endpoint');
  const chat = FakeXMLHttpRequest.last();
  assert.equal(chat.url, 'https://voice.invalid/v1/chat/completions');
  chat.respond(200, { choices: [{ message: { content: 'Answer' } }] });
  assert.ok(harness.pebble.messages.some(m => m.ResponseDone));

  startRecording(harness.pebble, 914, new Int16Array(4000));
  harness.pebble.emit('appmessage', { payload: { RequestId: 914, AudioSubmit: 1 } });
  harness.pebble.emit('audiostreamstop', {});
  const secondTranscribe = FakeXMLHttpRequest.last();
  assert.equal(secondTranscribe.url, 'https://voice.invalid/v1/audio/transcriptions');
  secondTranscribe.respond(500, 'failed');
  const secondChat = FakeXMLHttpRequest.last();
  assert.equal(secondChat.url, 'https://voice.invalid/v1/chat/completions');
  const history = JSON.parse(secondChat.body).messages;
  assert.equal(history[1].content, '[Voice message]');
  assert.equal(history[2].content, 'Answer');
});

test('Direct Audio never uploads canceled, unconfigured, interrupted or stale recordings', () => {
  const valid = audioHarness({});
  valid.pebble.emit('audiostreamstop', {});
  valid.send({ AudioSubmit: 1 });
  assert.equal(FakeXMLHttpRequest.instances.length, 1);
  const request = FakeXMLHttpRequest.last();
  assert.equal(request.url, 'https://voice.invalid/v1/audio/transcriptions');
  valid.send({ RequestCancel: 1 });
  assert.equal(request.aborted, true);
  valid.send({ AudioSubmit: 1 });
  assert.equal(FakeXMLHttpRequest.instances.length, 1, 'no chat request after cancel');

  for (const overrides of [{ AudioEndpoint: '' }, { AudioMode: false }]) {
    const { pebble, send } = audioHarness(overrides);
    pebble.emit('audiostreamstop', {});
    send({ RequestId: 911, AudioSubmit: 1 });
    send({ RequestCancel: 1 });
    send({ AudioSubmit: 1 });
    assert.equal(FakeXMLHttpRequest.instances.length, 0);
  }
});

test('Direct Audio accepts stop before submit without borrowing the main API key or requesting speech', () => {
  const { pebble, send, settings } = audioHarness({ AudioApiKey: '', SpokenReplies: false, MaxToolCalls: 0,
    ProviderHeadersJson: accessHeaders('https://text.invalid', 'text-token') });
  pebble.emit('audiostreamstop', {});
  assert.equal(FakeXMLHttpRequest.instances.length, 0);
  send({ AudioSubmit: 1 });
  send({ AudioSubmit: 1 });
  assert.equal(FakeXMLHttpRequest.instances.length, 1);
  const transcription = FakeXMLHttpRequest.last();
  assert.equal(transcription.url, 'https://voice.invalid/v1/audio/transcriptions');
  assert.equal(transcription.headers.Authorization, undefined);
  assert.equal(transcription.headers['X-Session'], undefined);
  transcription.respond(200, { text: 'Text only' });
  const request = FakeXMLHttpRequest.last();
  assert.notEqual(request, transcription);
  assert.equal(JSON.parse(request.body).modalities, undefined);
  request.respond(200, { choices: [{ message: { content: 'Text only' } }] });
  assert.ok(pebble.messages.some(m => m.ResponseDone && !m.AudioReply));
});

function testWav(frames, rate) {
  const buffer = Buffer.alloc(44 + frames * 2);
  buffer.write('RIFF', 0); buffer.writeUInt32LE(36 + frames * 2, 4); buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24); buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34); buffer.write('data', 36);
  buffer.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) buffer.writeInt16LE(Math.round(10000 * Math.sin(i / 7)), 44 + i * 2);
  return buffer;
}

test('Spoken replies fall back to the audio provider speech endpoint for text answers', () => {
  const harness = audioHarness({
    AudioVoice: '', MaxToolCalls: 0,
    AudioHeadersJson: accessHeaders('https://voice.invalid', 'voice-token')
  });
  const chat = submitRecording(harness, 'Hello there');
  chat.respond(200, { choices: [{ message: { role: 'assistant', content: 'Hello there' } }] });
  const speech = FakeXMLHttpRequest.last();
  assert.notEqual(speech, chat);
  assert.equal(speech.url, 'https://voice.invalid/v1/audio/speech');
  assert.equal(speech.headers.Authorization, 'Bearer audio-only');
  assert.equal(speech.headers['X-Session'], 'voice-token');
  assert.equal(speech.responseType, 'arraybuffer');
  assert.deepEqual(JSON.parse(speech.body), {
    model: 'voice', input: 'Hello there', response_format: 'wav'
  });
  assert.ok(harness.pebble.messages.some(m => m.ResponseChunk === 'Hello there'),
    'text arrives before speech synthesis settles');
  const done = harness.pebble.messages.find(m => m.ResponseDone);
  assert.ok(done, 'ResponseDone arrives before speech synthesis settles');
  assert.equal(done.AudioReply, undefined);
  assert.equal(standaloneAudioReplies(harness.pebble, 913).length, 0);
  harness.send({ RequestId: 913, AudioOffset: 0 });
  assert.ok(!harness.pebble.messages.some(m => m.AudioBytes), 'audio is unavailable before synthesis succeeds');
  speech.respond(200, testWav(2400, 24000), { 'content-type': 'audio/wav' });
  const replies = standaloneAudioReplies(harness.pebble, 913);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].RequestId, 913);
  assert.equal(replies[0].AudioReply, 400);
  assert.equal(replies[0].ConfirmPlayback, 1);
  assert.equal(replies[0].PlaybackVolume, 45);
  assert.equal(done.AudioReply, undefined);
  harness.send({ RequestId: 913, AudioOffset: 0 });
  assert.equal(harness.pebble.messages.at(-1).AudioBytes.length, 400);
});

test('Spoken reply synthesis sends configured voice and text still succeeds when speech fails', () => {
  const first = audioHarness({ AudioVoice: 'female', MaxToolCalls: 0 });
  const chat = submitRecording(first, 'Spoken');
  chat.respond(200, { choices: [{ message: { content: 'Spoken' } }] });
  const speech = FakeXMLHttpRequest.last();
  assert.equal(JSON.parse(speech.body).voice, 'female');
  const done = first.pebble.messages.find(m => m.ResponseDone);
  assert.ok(done, 'ResponseDone arrives before speech synthesis settles');
  assert.equal(done.AudioReply, undefined);
  assert.ok(first.pebble.messages.some(m => m.ResponseChunk === 'Spoken'),
    'text arrives before speech synthesis settles');
  assert.equal(standaloneAudioReplies(first.pebble, 913).length, 0);
  first.send({ RequestId: 913, AudioOffset: 0 });
  assert.ok(!first.pebble.messages.some(m => m.AudioBytes), 'audio is unavailable before synthesis settles');
  speech.respond(500, 'failed');
  assert.equal(done.AudioReply, undefined);
  assert.equal(first.pebble.messages.filter(m => m.AudioReply !== undefined && Number(m.RequestId) === 913).length, 0,
    'failed speech sends no standalone AudioReply');
  first.send({ RequestId: 913, AudioOffset: 0 });
  assert.ok(!first.pebble.messages.some(m => m.AudioBytes), 'failed speech sends no audio bytes');
});

function customTranscriptionHarness(overrides) {
  const providers = [
    { id: 'p1', name: 'Main', endpoint: 'https://main.invalid/v1', apiKey: 'main-key',
      headers: [{ name: 'X-Main', value: 'one' }], models: ['main-model'] },
    { id: 'p2', name: 'ASR', endpoint: 'https://asr.invalid/v1', apiKey: 'asr-key',
      headers: [{ name: 'X-ASR', value: 'two' }], models: ['asr-model'] },
    { id: 'p3', name: 'Voice', endpoint: 'https://voice.invalid/v1', apiKey: 'voice-key',
      headers: [], models: ['audio-model'] }
  ];
  const settings = Object.assign({
    ProvidersJson: JSON.stringify(providers),
    MainProviderId: 'p1', Model: 'main-model',
    AudioProviderId: 'p3', AudioModel: 'audio-model',
    TranscriptionProviderId: 'p2', TranscriptionModel: 'asr-model',
    CustomTranscription: true, AudioMode: false, SpokenReplies: false, MaxToolCalls: 0
  }, overrides);
  const harness = createBundleHarness({ llm_thing_settings: JSON.stringify(settings) });
  const pebble = harness.pebble;
  const send = payload => pebble.emit('appmessage', { payload: { RequestId: 913, ...payload } });
  pebble.emit('ready');
  send({ AudioStart: 1 });
  pebble.emit('audiostreamstart', { sampleRate: 16000, format: 'pcm16le' });
  const samples = new Int16Array(4000);
  for (let i = 0; i < samples.length; i++) samples[i] = 12000 * Math.sin(i / 8);
  pebble.emit('audiostream', { data: samples.buffer });
  return { ...harness, send, samples, settings };
}

test('Custom Transcription records audio, uses its chosen provider, then calls the normal model', () => {
  const harness = customTranscriptionHarness();
  assert.ok(harness.pebble.messages.some(m => m.AudioReady && m.RequestId === 913));
  harness.send({ AudioSubmit: 1 });
  harness.pebble.emit('audiostreamstop', {});
  const transcribe = FakeXMLHttpRequest.last();
  assert.equal(transcribe.url, 'https://asr.invalid/v1/audio/transcriptions');
  assert.equal(transcribe.headers.Authorization, 'Bearer asr-key');
  assert.equal(transcribe.headers['X-ASR'], 'two');
  assert.equal(transcribe.headers['X-Main'], undefined);
  const multipart = Buffer.from(transcribe.body).toString('latin1');
  assert.match(multipart, /name="model"\r\n\r\nasr-model\r\n/);
  assert.match(multipart, /name="file"; filename="speech\.wav"/);
  transcribe.respond(200, { text: 'What is the time?' });

  const chat = FakeXMLHttpRequest.last();
  assert.notEqual(chat, transcribe);
  assert.equal(chat.url, 'https://main.invalid/v1/chat/completions');
  assert.equal(chat.headers.Authorization, 'Bearer main-key');
  assert.equal(chat.headers['X-Main'], 'one');
  assert.equal(chat.headers['X-ASR'], undefined);
  const body = JSON.parse(chat.body);
  assert.equal(body.model, 'main-model');
  assert.equal(body.messages.at(-1).content, 'What is the time?');
  assert.ok(!JSON.stringify(body).includes('input_audio'));
  assert.equal(chat.url.indexOf('voice.invalid'), -1);

  chat.respond(200, { choices: [{ message: { content: 'Normal answer' } }] });
  assert.ok(harness.pebble.messages.some(m => m.ResponseDone && m.RequestId === 913 && !m.AudioReply));
  assert.ok(harness.pebble.messages.some(m => m.ResponseChunk === 'Normal answer'));
});

test('Custom Transcription failure reports an error without calling the normal model', () => {
  const harness = customTranscriptionHarness();
  harness.send({ AudioSubmit: 1 });
  harness.pebble.emit('audiostreamstop', {});
  const transcribe = FakeXMLHttpRequest.last();
  assert.equal(transcribe.url, 'https://asr.invalid/v1/audio/transcriptions');
  transcribe.respond(500, 'failed');
  assert.equal(FakeXMLHttpRequest.instances.length, 1);
  assert.ok(harness.pebble.messages.some(m => m.ResponseError && /Transcription failed/.test(m.ResponseError)));
});

test('Direct Audio takes precedence when Custom Transcription is also enabled', () => {
  const harness = customTranscriptionHarness({ AudioMode: true });
  harness.send({ AudioSubmit: 1 });
  harness.pebble.emit('audiostreamstop', {});
  const transcribe = FakeXMLHttpRequest.last();
  assert.equal(transcribe.url, 'https://voice.invalid/v1/audio/transcriptions');
  assert.equal(transcribe.headers.Authorization, 'Bearer voice-key');
  transcribe.respond(200, { text: 'Spoken' });
  const chat = FakeXMLHttpRequest.last();
  assert.equal(chat.url, 'https://voice.invalid/v1/chat/completions');
  assert.equal(JSON.parse(chat.body).model, 'audio-model');
  assert.ok(JSON.parse(chat.body).messages.at(-1).content[0].input_audio);
});

test('Custom Text-to-Speech speaks custom-transcribed voice replies and appends its prompt', () => {
  const providers = [
    { id: 'main', name: 'Main', endpoint: 'https://main.invalid/v1', apiKey: 'main-key',
      headers: [{ name: 'X-Main', value: 'one' }], models: ['main-model'] },
    { id: 'asr', name: 'ASR', endpoint: 'https://asr.invalid/v1', apiKey: 'asr-key',
      headers: [{ name: 'X-ASR', value: 'two' }], models: ['asr-model'] },
    { id: 'tts', name: 'TTS', endpoint: 'https://tts.invalid/v1', apiKey: 'tts-key',
      headers: [{ name: 'X-TTS', value: 'three' }], models: ['tts-model'] }
  ];
  const harness = createBundleHarness({ llm_thing_settings: JSON.stringify({
    ProvidersJson: JSON.stringify(providers),
    MainProviderId: 'main', Model: 'main-model',
    TranscriptionProviderId: 'asr', TranscriptionModel: 'asr-model',
    TtsProviderId: 'tts', TtsModel: 'tts-model',
    CustomTranscription: true, CustomTts: true, AudioMode: false, SpokenReplies: false,
    ConfirmPlayback: true, AudioVoice: 'female', TtsPrompt: 'Keep it short and spoken.',
    PlaybackVolume: 75, MaxToolCalls: 0
  }) });
  const pebble = harness.pebble;
  pebble.emit('ready');
  startRecording(pebble, 700, new Int16Array(4000));
  pebble.emit('appmessage', { payload: { RequestId: 700, AudioSubmit: 1 } });
  pebble.emit('audiostreamstop', {});
  const transcribe = FakeXMLHttpRequest.last();
  assert.equal(transcribe.url, 'https://asr.invalid/v1/audio/transcriptions');
  transcribe.respond(200, { text: 'Hello there' });
  const chat = FakeXMLHttpRequest.last();
  assert.equal(chat.url, 'https://main.invalid/v1/chat/completions');
  const chatBody = JSON.parse(chat.body);
  assert.match(chatBody.messages[0].content, /Keep it short and spoken\./);
  assert.equal(chatBody.messages.at(-1).content, 'Hello there');
  chat.respond(200, { choices: [{ message: { content: 'Spoken reply' } }] });
  const speech = FakeXMLHttpRequest.last();
  assert.notEqual(speech, chat);
  assert.equal(speech.url, 'https://tts.invalid/v1/audio/speech');
  assert.equal(speech.headers.Authorization, 'Bearer tts-key');
  assert.equal(speech.headers['X-TTS'], 'three');
  assert.equal(speech.headers['X-Main'], undefined);
  assert.equal(speech.responseType, 'arraybuffer');
  assert.deepEqual(JSON.parse(speech.body), {
    model: 'tts-model', input: 'Spoken reply', response_format: 'wav', voice: 'female'
  });
  assert.ok(pebble.messages.some(m => m.ResponseChunk === 'Spoken reply'),
    'text arrives before custom speech synthesis settles');
  const done = pebble.messages.find(m => m.ResponseDone && m.RequestId === 700);
  assert.ok(done, 'ResponseDone arrives before custom speech synthesis settles');
  assert.equal(done.AudioReply, undefined);
  assert.equal(standaloneAudioReplies(pebble, 700).length, 0);
  pebble.emit('appmessage', { payload: { RequestId: 700, AudioOffset: 0 } });
  assert.ok(!pebble.messages.some(m => m.AudioBytes), 'audio is unavailable before custom synthesis succeeds');
  speech.respond(200, testWav(2400, 24000), { 'content-type': 'audio/wav' });
  const replies = standaloneAudioReplies(pebble, 700);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].RequestId, 700);
  assert.equal(replies[0].AudioReply, 400);
  assert.equal(replies[0].ConfirmPlayback, 1);
  assert.equal(replies[0].PlaybackVolume, 75);
  assert.equal(done.AudioReply, undefined);
  pebble.emit('appmessage', { payload: { RequestId: 700, AudioOffset: 0 } });
  assert.equal(pebble.messages.at(-1).AudioBytes.length, 400);
});

test('Custom Text-to-Speech speaks typed text replies and still sends text if speech fails', () => {
  const providers = [
    { id: 'main', name: 'Main', endpoint: 'https://main.invalid/v1', apiKey: 'main-key',
      headers: [], models: ['main-model'] },
    { id: 'tts', name: 'TTS', endpoint: 'https://tts.invalid/v1', apiKey: 'tts-key',
      headers: [], models: ['tts-model'] }
  ];
  const harness = createBundleHarness({ llm_thing_settings: JSON.stringify({
    ProvidersJson: JSON.stringify(providers), MainProviderId: 'main', Model: 'main-model',
    TtsProviderId: 'tts', TtsModel: 'tts-model', CustomTts: true, MaxToolCalls: 0
  }) });
  harness.pebble.emit('ready');
  harness.pebble.emit('appmessage', { payload: { RequestId: 701, RequestText: 'Question' } });
  const chat = FakeXMLHttpRequest.last();
  assert.equal(chat.url, 'https://main.invalid/v1/chat/completions');
  assert.equal(JSON.parse(chat.body).messages[0].content.indexOf('Custom speech'), -1);
  chat.respond(200, { choices: [{ message: { content: 'Typed reply' } }] });
  const speech = FakeXMLHttpRequest.last();
  assert.equal(speech.url, 'https://tts.invalid/v1/audio/speech');
  assert.deepEqual(JSON.parse(speech.body), {
    model: 'tts-model', input: 'Typed reply', response_format: 'wav'
  });
  assert.ok(harness.pebble.messages.some(m => m.ResponseChunk === 'Typed reply'),
    'text arrives before custom speech synthesis settles');
  const done = harness.pebble.messages.find(m => m.ResponseDone && m.RequestId === 701);
  assert.ok(done, 'ResponseDone arrives before custom speech synthesis settles');
  assert.equal(done.AudioReply, undefined);
  assert.equal(standaloneAudioReplies(harness.pebble, 701).length, 0);
  harness.pebble.emit('appmessage', { payload: { RequestId: 701, AudioOffset: 0 } });
  assert.ok(!harness.pebble.messages.some(m => m.AudioBytes), 'audio is unavailable before synthesis settles');
  speech.respond(500, 'failed');
  assert.equal(done.AudioReply, undefined);
  assert.equal(harness.pebble.messages.filter(m => m.AudioReply !== undefined && Number(m.RequestId) === 701).length, 0,
    'failed custom speech sends no standalone AudioReply');
  harness.pebble.emit('appmessage', { payload: { RequestId: 701, AudioOffset: 0 } });
  assert.ok(!harness.pebble.messages.some(m => m.AudioBytes), 'failed custom speech sends no audio bytes');
});

test('canceling pending speech synthesis suppresses standalone AudioReply and audio bytes', () => {
  const runs = [
    {
      name: 'custom-tts',
      requestId: 703,
      speechUrl: 'https://tts.invalid/v1/audio/speech',
      start() {
        const harness = customTtsHarness();
        harness.pebble.emit('appmessage', { payload: { RequestId: 703, RequestText: 'Question' } });
        return {
          pebble: harness.pebble,
          send: payload => harness.pebble.emit('appmessage', { payload }),
          chat: FakeXMLHttpRequest.last(),
          requestId: 703
        };
      }
    },
    {
      name: 'spoken-replies',
      requestId: 913,
      speechUrl: 'https://voice.invalid/v1/audio/speech',
      start() {
        const harness = audioHarness({ AudioVoice: '', MaxToolCalls: 0, PlaybackVolume: 75 });
        const chat = submitRecording(harness, 'Question');
        return {
          pebble: harness.pebble,
          send: harness.send,
          chat: chat,
          requestId: 913
        };
      }
    }
  ];

  for (const run of runs) {
    const started = run.start();
    started.chat.respond(200, { choices: [{ message: { content: 'Answer' } }] });
    const speech = FakeXMLHttpRequest.last();
    assert.notEqual(speech, started.chat);
    assert.equal(speech.url, run.speechUrl);
    const done = started.pebble.messages.find(m =>
      m.ResponseDone && Number(m.RequestId) === run.requestId);
    assert.ok(done, run.name + ' delivers text before speech synthesis settles');
    assert.equal(done.AudioReply, undefined);
    assert.equal(standaloneAudioReplies(started.pebble, run.requestId).length, 0);
    started.send({ RequestId: run.requestId, RequestCancel: 1 });
    assert.equal(speech.aborted, true, run.name + ' cancellation aborts pending speech synthesis');
    speech.respond(200, testWav(2400, 24000), { 'content-type': 'audio/wav' });
    assert.equal(started.pebble.messages.filter(m =>
      m.AudioReply !== undefined && Number(m.RequestId) === run.requestId).length, 0,
    run.name + ' late speech success after cancel sends no AudioReply');
    started.send({ RequestId: run.requestId, AudioOffset: 0 });
    assert.ok(!started.pebble.messages.some(m =>
      m.AudioBytes && Number(m.RequestId) === run.requestId),
    run.name + ' late speech success after cancel sends no audio bytes');
  }
});

test('stale speech synthesis success does not attach AudioReply to a newer request', () => {
  const runs = [
    {
      name: 'custom-tts',
      oldId: 704,
      newId: 705,
      speechUrl: 'https://tts.invalid/v1/audio/speech',
      start() {
        const harness = customTtsHarness();
        harness.pebble.emit('appmessage', { payload: { RequestId: 704, RequestText: 'Old' } });
        return {
          pebble: harness.pebble,
          send: payload => harness.pebble.emit('appmessage', { payload }),
          chat: FakeXMLHttpRequest.last()
        };
      },
      startNew(started) {
        started.pebble.emit('appmessage', { payload: { RequestId: 705, RequestText: 'New' } });
        return { chat: FakeXMLHttpRequest.last(), requestId: 705 };
      }
    },
    {
      name: 'spoken-replies',
      oldId: 913,
      newId: 914,
      speechUrl: 'https://voice.invalid/v1/audio/speech',
      start() {
        const harness = audioHarness({ AudioVoice: '', MaxToolCalls: 0, PlaybackVolume: 75 });
        const chat = submitRecording(harness, 'Old');
        return {
          pebble: harness.pebble,
          send: harness.send,
          chat: chat
        };
      },
      startNew(started) {
        startRecording(started.pebble, 914, new Int16Array(4000));
        started.pebble.emit('appmessage', { payload: { RequestId: 914, AudioSubmit: 1 } });
        started.pebble.emit('audiostreamstop', {});
        const chat = acceptTranscription('New');
        return { chat: chat, requestId: 914 };
      }
    }
  ];

  for (const run of runs) {
    const started = run.start();
    started.chat.respond(200, { choices: [{ message: { content: 'Old answer' } }] });
    const oldSpeech = FakeXMLHttpRequest.last();
    assert.equal(oldSpeech.url, run.speechUrl);
    const oldDone = started.pebble.messages.find(m =>
      m.ResponseDone && Number(m.RequestId) === run.oldId);
    assert.ok(oldDone, run.name + ' delivers old text before speech synthesis settles');
    assert.equal(oldDone.AudioReply, undefined);
    assert.equal(standaloneAudioReplies(started.pebble, run.oldId).length, 0);
    const next = run.startNew(started);
    assert.notEqual(next.chat, oldSpeech);
    assert.equal(oldSpeech.aborted, true, run.name + ' newer request aborts stale speech synthesis');
    next.chat.respond(200, { choices: [{ message: { content: 'New answer' } }] });
    const newSpeech = FakeXMLHttpRequest.last();
    assert.notEqual(newSpeech, next.chat);
    assert.equal(newSpeech.url, run.speechUrl);
    const newDone = started.pebble.messages.find(m =>
      m.ResponseDone && Number(m.RequestId) === next.requestId);
    assert.ok(newDone, run.name + ' delivers new text before speech synthesis settles');
    assert.equal(newDone.AudioReply, undefined);
    oldSpeech.respond(200, testWav(2400, 24000), { 'content-type': 'audio/wav' });
    assert.equal(started.pebble.messages.filter(m =>
      m.AudioReply !== undefined && Number(m.RequestId) === run.oldId).length, 0,
    run.name + ' stale speech success sends no AudioReply');
    started.send({ RequestId: run.oldId, AudioOffset: 0 });
    assert.ok(!started.pebble.messages.some(m =>
      m.AudioBytes && Number(m.RequestId) === run.oldId),
    run.name + ' stale speech success sends no audio bytes');
    newSpeech.respond(200, testWav(2400, 24000), { 'content-type': 'audio/wav' });
    const replies = standaloneAudioReplies(started.pebble, next.requestId);
    assert.equal(replies.length, 1);
    assert.equal(replies[0].RequestId, next.requestId);
    assert.equal(replies[0].AudioReply, 400);
    assert.equal(replies[0].ConfirmPlayback, 1);
    assert.equal(replies[0].PlaybackVolume, 75);
    assert.equal(started.pebble.messages.filter(m =>
      m.AudioReply !== undefined && Number(m.RequestId) === run.oldId).length, 0,
    run.name + ' old request still has no AudioReply');
  }
});

test('Direct Audio reports whether Cloudflare Access or the provider rejected credentials', () => {
  const first = audioHarness({ MaxToolCalls: 0 });
  const chat = submitRecording(first, 'transcript');
  chat.respond(401, '<html><title>Error - Cloudflare Access</title><body>secret-token</body></html>',
    { 'cf-access-domain': 'llm.example.invalid' });
  let error = first.pebble.messages.find(m => m.ResponseError);
  assert.match(error.ResponseError, /Cloudflare Access rejected/);
  assert.doesNotMatch(error.ResponseError, /secret-token/);

  const second = audioHarness({ MaxToolCalls: 0 });
  const secondChat = submitRecording(second, 'transcript');
  secondChat.respond(401, {
    src: 'llama-swap', error: { message: 'unauthorized: invalid or missing API key' }
  });
  error = second.pebble.messages.find(m => m.ResponseError);
  assert.match(error.ResponseError, /Provider rejected API Key/);
  assert.doesNotMatch(error.ResponseError, /llama-swap/);
});

test('Spoken replies require Direct Audio and apply the global confirmation preference', () => {
  const regular = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: 'https://normal.invalid/v1/chat/completions', ApiKey: 'test', MaxToolCalls: 0,
      SpokenReplies: true, ConfirmPlayback: true
    })
  });
  regular.pebble.emit('ready');
  regular.pebble.emit('appmessage', { payload: { RequestId: 786, RequestText: 'Hi' } });
  const regularRequest = FakeXMLHttpRequest.last();
  assert.equal(JSON.parse(regularRequest.body).modalities, undefined);
  regularRequest.respond(200, { choices: [{ message: { content: 'Hello', audio: {
    data: Buffer.alloc(4800).toString('base64'), format: 'pcm16'
  } } }] });
  let done = regular.pebble.messages.find(m => m.ResponseDone && m.RequestId === 786);
  assert.equal(done.AudioReply, undefined);

  for (const confirm of [false, true]) {
    const harness = audioHarness({ ConfirmPlayback: confirm, MaxToolCalls: 0 });
    const chat = submitRecording(harness, 'Hi');
    chat.respond(200, { choices: [{ message: { audio: {
      data: Buffer.alloc(4800).toString('base64'), format: 'pcm16', transcript: 'Hello'
    } } }] });
    done = harness.pebble.messages.find(m => m.ResponseDone);
    assert.equal(done.AudioReply, 400);
    assert.equal(done.ConfirmPlayback, Number(confirm));
    assert.equal(standaloneAudioReplies(harness.pebble, 913).length, 0,
      'inline audio stays bundled with ResponseDone');
    assert.ok(!harness.pebble.messages.some(m => m.AudioBytes));
  }
});

function streamHarness() {
  var pebble = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: 'https://offline.invalid/v1/responses', ApiKey: 'fixture', MaxToolCalls: 0,
      StreamResponses: true, PerformanceDiagnostics: true
    })
  }, true).pebble;
  pebble.emit('ready');
  flushManualSends(pebble);
  pebble.emit('appmessage', { payload: { RequestId: 712, RequestText: 'question' } });
  flushManualSends(pebble);
  assert.equal(JSON.parse(FakeXMLHttpRequest.last().body).stream, true);
  return pebble;
}

// Run the exact worker embedded by the Pebble SDK, with a browser message shim.
function workerHost(t) {
  const workers = [];
  t.after(() => Promise.all(workers.map(worker => worker.terminate())));
  return {
    Blob: class { constructor(parts) { this.source = parts.join(''); } },
    URL: { createObjectURL: blob => blob.source, revokeObjectURL() {} },
    Worker: class {
      constructor(source) {
        const prelude = `import { parentPort } from 'node:worker_threads';
          globalThis.self = globalThis;
          self.postMessage = message => parentPort.postMessage(message);
          parentPort.on('message', data => self.onmessage({ data }));\n`;
        const url = new URL('data:text/javascript;base64,' + Buffer.from(prelude + source).toString('base64'));
        this.worker = new (require('node:worker_threads').Worker)(url);
        workers.push(this.worker);
        this.worker.on('message', data => this.onmessage({ data }));
        this.worker.on('error', error => this.onerror(error));
      }
      postMessage(data) { this.worker.postMessage(data); }
      terminate() { this.worker.terminate(); }
    },
    workers
  };
}

async function until(check) {
  const deadline = Date.now() + 6500;
  while (!check()) {
    if (Date.now() > deadline) assert.fail('Timed out waiting for worker message');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

function codeRequest(settings, options) {
  const harness = createBundleHarness({
    llm_thing_settings: JSON.stringify(Object.assign({
      Endpoint: 'https://offline.invalid/v1/responses', ApiKey: 'fixture',
      MaxToolCalls: 2, PebbleMemoryToolEnabled: true
    }, settings))
  }, false, options);
  harness.pebble.emit('ready');
  harness.pebble.emit('appmessage', { payload: { RequestId: 771, RequestText: 'Test script' } });
  return harness;
}

test('Code Mode defaults off and falls back when workers are unavailable', t => {
  const worker = workerHost(t);
  codeRequest({}, { worker });
  assert.equal(worker.workers.length, 0);
  for (const settings of [{}, { CodeMode: true }]) {
    codeRequest(settings);
    const names = JSON.parse(FakeXMLHttpRequest.last().body).tools.map(tool => tool.name);
    assert.ok(names.includes('pebble_memory_search'));
    assert.ok(!names.includes('execute'));
  }
  codeRequest({ CodeMode: true, MaxToolCalls: 0 }, { worker });
  assert.equal(worker.workers.length, 0);
});

const requiresWorkerRuntime = { skip: Number(process.versions.node.split('.')[0]) < 24 };
test('Code Mode confines scripts and charges nested calls against the request budget', requiresWorkerRuntime, async t => {
  const worker = workerHost(t);
  codeRequest({ CodeMode: true }, { worker });
  await until(() => FakeXMLHttpRequest.last());
  const request = FakeXMLHttpRequest.last();
  const tools = JSON.parse(request.body).tools;
  assert.deepEqual(tools.map(tool => tool.name), ['execute']);
  respondWithActionCall(request, tools[0], { code: `
    const saved = await tools.pebble_memory_save({text:"fixture"});
    const page = await tools.pebble_memory_search({});
    try { await tools.pebble_memory_save({text:"over budget"}); }
    catch (e) { return [saved.status, page.items[0].text, e.message, typeof fetch,
      typeof Pebble, typeof localStorage, typeof tools.execute, search("memory").total]; }
  ` }, 'script');
  await until(() => FakeXMLHttpRequest.last() !== request);
  const body = JSON.parse(FakeXMLHttpRequest.last().body);
  const output = body.input.find(entry => entry.type === 'function_call_output').output;
  assert.match(output, /saved.*fixture.*budget exhausted.*undefined.*undefined.*undefined.*undefined.*3/i);
  assert.ok(!body.tools || !body.tools.length);
});

test('Code Mode waits for watch approval and cancels the worker on BACK', requiresWorkerRuntime, async t => {
  const worker = workerHost(t);
  const uuid = '35345678-1234-4234-8234-123456789abc';
  const { pebble } = codeRequest({
    CodeMode: true, PluginActionsJson: JSON.stringify([{ plugin: uuid, action: 'turn_on', confirm: true }])
  }, { worker, plugins: [pluginAction(uuid, 'turn_on', {
    type: 'object', properties: { on: { type: 'boolean' } }, required: ['on']
  })] });
  await until(() => FakeXMLHttpRequest.last());
  const request = FakeXMLHttpRequest.last();
  respondWithActionCall(request, { name: 'execute' }, {
    code: 'return await tools[search("pebble_plugin_action_").items[0].name]({on:true})'
  }, 'script');
  await until(() => actionApprovalMessage(pebble, 771));
  const approval = actionApprovalMessage(pebble, 771);
  assert.equal(pebble.actionInvocations.length, 0);
  pebble.emit('appmessage', { payload: { RequestCancel: 1, RequestId: 771 } });
  emitActionApproval(pebble, 771, approval.ApprovalId, 1);
  await until(() => worker.workers[0].threadId === -1);
  assert.equal(pebble.actionInvocations.length, 0);
  assert.equal(FakeXMLHttpRequest.last(), request);
});

test('streamed Responses render before HTTP completion and resume after a delayed watch ACK', function() {
  var pebble = streamHarness();
  var request = FakeXMLHttpRequest.last();
  var prefix = 'The first part of a longer streamed response.';
  request.status = 200;
  request.responseText = 'data: {"type":"response.output_text.delta","delta":"' + prefix;
  request.onprogress();
  assert.equal(pebble.pendingSendCount(), 0);
  request.responseText += '"}\r\n\r\n';
  request.onprogress();
  pebble.flushNextSend();
  assert.equal(pebble.messages.at(-1).ResponseChunk, prefix);
  request.respond(200, request.responseText + 'data: ' + JSON.stringify({
    type: 'response.completed', response: { output_text: prefix + ' Done.' }
  }) + '\n\n');
  flushManualSends(pebble);
  var chunks = pebble.messages.filter(function(m) { return m.ResponseChunk; });
  assert.deepEqual(chunks.map(function(m) { return m.ResponseChunkIndex; }), [0, 1]);
  assert.equal(chunks.map(function(m) { return m.ResponseChunk; }).join(''), prefix + ' Done.');
  assert.equal(pebble.messages.at(-1).ResponseDone, 1);
});

test('incomplete stream falls back once to a buffered response', function() {
  var pebble = streamHarness();
  FakeXMLHttpRequest.last().respond(200, 'data: [DONE]\n\n');
  assert.equal(FakeXMLHttpRequest.instances.length, 2);
  assert.equal(JSON.parse(FakeXMLHttpRequest.last().body).stream, undefined);
  FakeXMLHttpRequest.last().respond(200, { output_text: 'Recovered' });
  flushManualSends(pebble);
  assert.equal(pebble.messages.at(-2).ResponseChunk, 'Recovered');
  assert.equal(pebble.messages.at(-1).ResponseDone, 1);
});

test('bundled settings page matches the manifest and contains only static assets', function() {
  const info = require('../../build/appinfo.json');
  const config = require('../../package.json').pebble.configPage;
  assert.equal(info.configPage, config);
  const html = fs.readFileSync(path.join(root, config), 'utf8');
  assert.equal(html, require('../../scripts/build-config')());
  assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]*stylesheet/i);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'build/pebble-js-app.js'), 'utf8'), /@rebble\/clay/);
});

test('settings page waits for PKJS, loads the draft once and keeps provider secrets out of the DOM', async function() {
  const { JSDOM } = require('jsdom');
  const plugin = '12345678-1234-4234-8234-123456789abc';
  const actions = [{ plugin, action: 'lock', confirm: true }];
  const sources = [{ plugin, category: 'weather', item: 'home' }];
  const { pebble, localStorage } = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: 'https://example.invalid/v1', ApiKey: 'never-display-this-key', Model: 'custom-model',
      PluginActionsJson: JSON.stringify(actions), PluginSourcesJson: JSON.stringify(sources),
      McpServersJson: JSON.stringify([{ label: 'Home', url: 'https://home.invalid/mcp', enabled: false,
        authorization: 'never-display-this-token', headers: [{ name: 'X-Auth', value: 'never-display-this-header' }] }]),
      SystemPrompt: 'Answer briefly.\nUse $DATETIME. </textarea><script>window.injected=true;</script>'
    })
  });
  const calls = [];
  const listeners = [];
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'config.html'), 'utf8'), {
    runScripts: 'dangerously',
    beforeParse(window) {
      window.Pebble = {
        readyTargets: () => [],
        addEventListener(name, listener) { if (name === 'ready') listeners.push(listener); },
        sendMessage(target, data) {
          assert.equal(target, 'pkjs');
          calls.push(data.type);
          return Promise.resolve(configRequest(pebble, data));
        }
      };
    }
  });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(listeners.length);
    assert.equal(dom.window.document.querySelector('#main-form').hidden, true);
    listeners.forEach(listener => listener({ target: 'plugin' }));
    assert.deepEqual(calls, []);
    listeners.forEach(listener => listener({ target: 'pkjs' }));
    await new Promise(resolve => setImmediate(resolve));
    const doc = dom.window.document;
    assert.deepEqual(calls, ['load']);
    assert.equal(doc.querySelector('#main-form').hidden, false);
    assert.equal(dom.window.injected, undefined);
    assert.doesNotMatch(doc.body.innerHTML, /never-display-this/);
    assert.ok(Array.from(doc.querySelectorAll('textarea')).some(el => el.value.includes('Use $DATETIME.')));
    assert.ok(Array.from(doc.querySelectorAll('option')).some(el => el.textContent.includes('custom-model')));
    assert.ok(Array.from(doc.querySelectorAll('input[type=password]')).every(el => el.value === ''));
    assert.equal(FakeXMLHttpRequest.instances.length, 0);
    const tick = () => new Promise(resolve => setImmediate(resolve));
    const toggle = key => doc.querySelector(`[data-message-key="${key}"]`);
    const audio = ['AudioMode', 'SpokenReplies', 'CustomTranscription', 'CustomTts'];
    const modes = () => audio.filter(key => toggle(key).checked);
    assert.deepEqual(modes(), []);
    toggle('CustomTranscription').click();
    toggle('CustomTts').click();
    assert.deepEqual(modes(), ['CustomTranscription', 'CustomTts']);
    toggle('AudioMode').click();
    assert.deepEqual(modes(), ['AudioMode']);
    toggle('SpokenReplies').click();
    assert.deepEqual(modes(), ['AudioMode', 'SpokenReplies']);
    toggle('AudioMode').click();
    assert.deepEqual(modes(), []);
    doc.querySelector('[data-preview-watch]').click();
    await tick();
    assert.equal(pebble.messages.at(-1).SettingsPreview, 1);
    doc.querySelector('[data-plugin-refresh]').click();
    await tick();
    doc.querySelector('#save-settings').click();
    await tick();
    assert.deepEqual(calls, ['load', 'preview', 'catalogue', 'save']);
    assert.match(doc.querySelector('#save-status').textContent, /settings saved/i);
    const stored = JSON.parse(localStorage.getItem('llm_thing_settings'));
    assert.equal(stored.ApiKey, 'never-display-this-key');
    assert.equal(stored.Model, 'custom-model');
    assert.deepEqual(JSON.parse(stored.PluginActionsJson), actions);
    assert.deepEqual(JSON.parse(stored.PluginSourcesJson), sources);
    const server = JSON.parse(stored.McpServersJson)[0];
    assert.equal(server.authorization, 'never-display-this-token');
    assert.equal(server.headers[0].value, 'never-display-this-header');
    assert.match(stored.SystemPrompt, /Use \$DATETIME\./);
    assert.equal(pebble.messages.at(-1).SettingsPreview, undefined);
  } finally {
    dom.window.close();
  }
});

test('upgrading from only Clay restores the provider and preferences across phone restarts', function() {
  const legacy = JSON.stringify({
    Endpoint: 'https://old.invalid/v1', ApiKey: 'old-secret', Model: 'old-model',
    FontSize: 28, SystemPrompt: 'Use short sentences.', ShowThinking: true,
    ConfigAction: 'delete_saved_chats', MemoriesJson: '[]'
  });
  const { pebble, localStorage } = createBundleHarness({ 'clay-settings': legacy });
  pebble.emit('ready');
  assert.equal(pebble.messages[0].FontSize, 28);
  const draft = configRequest(pebble, { type: 'load' }).settings;
  assert.equal(draft.Model, 'old-model');
  assert.equal(draft.SystemPrompt, 'Use short sentences.');
  assert.equal(draft.ShowThinking, true);
  assert.equal(JSON.parse(draft.ProvidersJson)[0].hasApiKey, true);
  assert.doesNotMatch(JSON.stringify(draft), /old-secret/);
  const saved = JSON.parse(localStorage.getItem('llm_thing_settings'));
  assert.equal(saved.ApiKey, 'old-secret');
  assert.equal(saved.ConfigAction, undefined);
  assert.equal(saved.MemoriesJson, undefined);
  const restarted = createBundleHarness({ llm_thing_settings: JSON.stringify(saved) });
  assert.equal(configRequest(restarted.pebble, { type: 'load' }).settings.MainProviderId, draft.MainProviderId);
});

test('configmessage migrates legacy credentials and uses them only for phone requests', function() {
  const stored = JSON.stringify({
    Endpoint: 'https://main.invalid/v1', ApiKey: 'private-fixture', Model: 'first',
    ProviderHeadersJson: JSON.stringify([{ name: 'X-Fixture', value: 'fixture-header' }])
  });
  const { pebble, localStorage } = createBundleHarness({ llm_thing_settings: stored, 'clay-settings': stored });
  const loaded = configRequest(pebble, { type: 'load' });
  assert.equal(loaded.ok, true);
  assert.doesNotMatch(JSON.stringify(loaded), /private-fixture|fixture-header/);
  const providers = JSON.parse(loaded.settings.ProvidersJson);
  assert.equal(providers[0].hasApiKey, true);
  const replies = [];
  pebble.emit('configmessage', { data: { type: 'models', provider: providers[0] }, respond: r => replies.push(r) });
  const request = FakeXMLHttpRequest.last();
  assert.equal(request.url, 'https://main.invalid/v1/models');
  assert.equal(request.headers.Authorization, 'Bearer private-fixture');
  assert.equal(request.headers['X-Fixture'], 'fixture-header');
  request.respond(200, { data: [{ id: 'next' }] });
  assert.equal(replies.length, 1);
  assert.equal(replies[0].models[0], 'next');
  assert.equal(localStorage.getItem('llm_thing_settings'), stored);
  providers[0].models = replies[0].models;
  const saved = configRequest(pebble, { type: 'save', settings: {
    ...loaded.settings, ProvidersJson: JSON.stringify(providers), Model: 'next'
  } });
  assert.equal(saved.ok, true);
  assert.doesNotMatch(JSON.stringify(saved), /private-fixture|fixture-header/);
  const actual = JSON.parse(localStorage.getItem('llm_thing_settings'));
  assert.equal(actual.Model, 'next');
  assert.equal(actual.ApiKey, 'private-fixture');
  assert.equal(JSON.parse(actual.ProvidersJson)[0].headers[0].value, 'fixture-header');
  assert.equal(localStorage.getItem('clay-settings'), null);
});

test('preview sends only display fields and buzz and never writes saved settings', function() {
  const { pebble, localStorage } = createBundleHarness();
  configRequest(pebble, { type: 'load' });
  const preview = configRequest(pebble, { type: 'preview', settings: {
    TextColor: 0x55aa00, FontSize: 24, BuzzStrength: 3, AudioMode: true, ApiKey: 'secret'
  } });
  assert.equal(preview.ok, true);
  assert.deepEqual({ ...pebble.messages.at(-1) }, {
    SettingsPreview: 1, TextColor: 0x55aa00, FontSize: 24, BuzzStrength: 3,
    BackgroundColor: 0xffffff, PromptBackgroundColor: 0xaaaaaa, BoldTextColor: 0
  });
  assert.equal(configRequest(pebble, { type: 'restorePreview' }).ok, true);
  assert.deepEqual({ ...pebble.messages.at(-1) }, { SettingsPreview: 0 });
  assert.equal(localStorage.getItem('llm_thing_settings'), null);
});

test('failed watch preview returns one error without an optimistic acknowledgement', function() {
  const timers = createManualTimers();
  const { pebble } = createBundleHarness({}, true, { timers });
  configRequest(pebble, { type: 'load' });
  const replies = [];
  pebble.emit('configmessage', {
    data: { type: 'preview', settings: { FontSize: 14 } }, respond: r => replies.push(r)
  });
  assert.equal(replies.length, 0);
  for (let attempt = 0; attempt < 3; attempt++) {
    pebble.flushNextSend({ error: 'offline' });
    if (attempt < 2) assert.ok(timers.runDelay(timers.activeDelays()[0]));
  }
  assert.equal(replies.length, 1);
  assert.equal(replies[0].ok, false);
  assert.match(replies[0].error, /watch/);
});

test('draft endpoint changes cannot forward a stored key to another provider', function() {
  const { pebble } = createBundleHarness({
    llm_thing_settings: JSON.stringify({ Endpoint: 'https://main.invalid/v1', ApiKey: 'private-fixture' })
  });
  const opened = configRequest(pebble, { type: 'load' });
  const provider = JSON.parse(opened.settings.ProvidersJson)[0];
  provider.endpoint = 'https://other.invalid/v1';
  const result = configRequest(pebble, { type: 'testProvider', provider });
  assert.equal(result.ok, false);
  assert.doesNotMatch(JSON.stringify(result), /private-fixture/);
  assert.equal(FakeXMLHttpRequest.instances.length, 0);
});

test('invalid experimental selections and insecure enabled MCP servers leave settings intact', function() {
  const stored = JSON.stringify({ Endpoint: 'https://main.invalid/v1', Model: 'first' });
  const { pebble, localStorage } = createBundleHarness({ llm_thing_settings: stored });
  for (const updates of [
    { CustomTts: true, TtsModel: 'voice', TtsProviderId: 'missing' },
    { CustomTranscription: true, TranscriptionModel: 'asr', TranscriptionProviderId: 'missing' },
    { AudioMode: true, AudioModel: 'audio', AudioProviderId: 'missing' },
    { McpServersJson: JSON.stringify([{ enabled: true, url: 'http://remote.invalid/mcp' }]) }
  ]) {
    const reply = saveDraft(pebble, updates);
    assert.equal(reply.ok, false);
    assert.match(reply.error, /model|HTTPS/i);
    assert.equal(localStorage.getItem('llm_thing_settings'), stored);
  }
  assert.equal(FakeXMLHttpRequest.instances.length, 0);
});

test('configmessage backup round trip leaves providers and memories in place', function() {
  const { pebble, localStorage } = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: 'https://main.invalid/v1', ApiKey: 'private-fixture',
      McpServersJson: JSON.stringify([{ label: 'Home', url: 'https://home.invalid/mcp',
        authorization: 'hidden-auth', headers: [{ name: 'X-Home', value: 'hidden-header' }] }])
    })
  });
  const draft = configRequest(pebble, { type: 'load' }).settings;
  assert.doesNotMatch(JSON.stringify(draft), /private-fixture|hidden-auth|hidden-header/);
  const result = configRequest(pebble, { type: 'export', settings: { ...draft, FontSize: 28 } });
  assert.equal(result.ok, true);
  assert.doesNotMatch(JSON.stringify(result.backup), /private-fixture|hidden-auth|hidden-header|MemoriesJson|ProvidersJson/);
  const imported = configRequest(pebble, { type: 'import', backup: result.backup, settings: draft });
  assert.equal(imported.ok, true);
  assert.equal(Number(imported.settings.FontSize), 28);
  assert.equal(imported.settings.ProvidersJson, draft.ProvidersJson);
  assert.equal(imported.settings.MemoriesJson, draft.MemoriesJson);
  assert.equal(configRequest(pebble, { type: 'save', settings: imported.settings }).ok, true);
  const stored = JSON.parse(localStorage.getItem('llm_thing_settings'));
  assert.equal(stored.ApiKey, 'private-fixture');
  assert.equal(JSON.parse(stored.McpServersJson)[0].authorization, 'hidden-auth');
  assert.equal(JSON.parse(stored.McpServersJson)[0].headers[0].value, 'hidden-header');
});

test('a settings save preserves phone-side notes created while the page was open', function() {
  const { pebble, localStorage } = createBundleHarness();
  const { settings } = configRequest(pebble, { type: 'load' });
  const note = { id: 'a', text: 'new note', createdAt: 1, updatedAt: 1 };
  const key = 'llm_thing_memories_v1';
  localStorage.setItem(key, JSON.stringify({ version: 1, memories: [note] }));
  const saved = configRequest(pebble, { type: 'save', settings });
  assert.equal(saved.ok, true);
  assert.deepEqual(JSON.parse(saved.settings.MemoriesJson), [note]);
  const changed = { ...note, text: 'edited' };
  const update = configRequest(pebble, { type: 'save', settings: {
    ...saved.settings, MemoriesJson: JSON.stringify([changed])
  } });
  assert.equal(update.ok, true);
  assert.deepEqual(JSON.parse(localStorage.getItem(key)).memories, [changed]);
  assert.equal(JSON.parse(localStorage.getItem('llm_thing_settings')).MemoriesJson, undefined);
});

test('unknown config commands and malformed saves cannot trigger chat deletion', function() {
  const chats = JSON.stringify({ chats: [{ id: 'chat', messages: [{ role: 'user', content: 'keep' }] }] });
  const { pebble, localStorage } = createBundleHarness({ llm_thing_saved_chats_v1: chats });
  configRequest(pebble, { type: 'load' });
  assert.equal(configRequest(pebble, { type: 'bogus' }).ok, false);
  assert.equal(configRequest(pebble, { type: 'save', settings: null }).ok, false);
  assert.equal(localStorage.getItem('llm_thing_settings'), null);
  assert.equal(localStorage.getItem('llm_thing_saved_chats_v1'), chats);
  assert.equal(configRequest(pebble, { type: 'deleteChats' }).ok, true);
  assert.doesNotMatch(localStorage.getItem('llm_thing_saved_chats_v1') || '', /keep/);
  assert.equal(localStorage.getItem('llm_thing_settings'), null);
});

test('refreshing the plugin catalogue picks up changes without registering actions or subscriptions', function() {
  const plugins = [];
  const { pebble } = createBundleHarness({}, false, { plugins });
  const result = configRequest(pebble, { type: 'load' });
  assert.equal(result.actions.length, 0);
  plugins.push(pluginAction('12345678-1234-4234-8234-123456789abc', 'set_light', {
    type: 'object', properties: { value: { type: 'boolean' } }
  }));
  const fresh = configRequest(pebble, { type: 'catalogue' });
  assert.equal(fresh.actions[0].action, 'set_light');
  assert.equal(fresh.settings, undefined);
  assert.equal(pebble.actionInvocations.length, 0);
  assert.equal(pebble.pluginSubscriptions.length, 0);
});

test('Settings storage failure leaves active settings intact and notifies the watch', function() {
  var harness = createBundleHarness({ llm_thing_settings: '{"FontSize":18}' });
  harness.localStorage.failWrites = 1;
  assert.equal(saveDraft(harness.pebble, { FontSize: 24 }).ok, false);
  assert.match(harness.pebble.messages.at(-1).SettingsError, /not saved/);
  assert.equal(JSON.parse(harness.localStorage.getItem('llm_thing_settings')).FontSize, 18);
});

test('failed chat deletion never sends a success acknowledgement', function() {
  var harness = createBundleHarness({
    llm_thing_settings: '{"PreserveChats":true}',
    llm_thing_saved_chats_v1: JSON.stringify({ chats: [
      { id: 'chat', messages: [{ role: 'user', content: 'fixture' }] }
    ] })
  });
  harness.localStorage.failWrites = 1;
  harness.pebble.emit('appmessage', { payload: { PastChatDelete: 'chat', PastTransferId: 4 } });
  assert.equal(harness.pebble.messages.length, 1);
  assert.equal(harness.pebble.messages[0].PastTransferId, 4);
  assert.match(harness.pebble.messages[0].PastChatsError, /delete/);
});

test('canceling a saved chat transfer stops the chain after the outstanding ACK', function() {
  var harness = createBundleHarness({ llm_thing_settings: '{"PreserveChats":true}' }, true);
  harness.pebble.emit('appmessage', { payload: { PastChatsRequest: 1, PastTransferId: 8 } });
  harness.pebble.emit('appmessage', { payload: { PastTransferCancel: 8 } });
  flushManualSends(harness.pebble);
  assert.equal(harness.pebble.messages.length, 1);
  assert.equal(harness.pebble.messages[0].PastChatsReset, 1);
});

test('saved provider selections route main and audio requests independently', function() {
  const providers = [
    { id: 'p1', name: 'Main', endpoint: 'https://main.invalid/v1', apiKey: 'main-key',
      headers: [{ name: 'X-Main', value: 'one' }], models: ['main-model'] },
    { id: 'p2', name: 'Voice', endpoint: 'https://voice.invalid/v1', apiKey: 'voice-key',
      headers: [{ name: 'X-Voice', value: 'two' }], models: ['audio-model'] }
  ];
  const harness = createBundleHarness({ llm_thing_settings: JSON.stringify({
    ProvidersJson: JSON.stringify(providers), MainProviderId: 'p1', AudioProviderId: 'p2',
    Model: 'main-model', AudioModel: 'audio-model', AudioMode: true, SpokenReplies: false, MaxToolCalls: 0
  }) });
  const pebble = harness.pebble;
  pebble.emit('ready');
  pebble.emit('appmessage', { payload: { RequestId: 101, RequestText: 'Question' } });
  let request = FakeXMLHttpRequest.last();
  assert.equal(request.url, 'https://main.invalid/v1/chat/completions');
  assert.equal(request.headers.Authorization, 'Bearer main-key');
  assert.equal(request.headers['X-Main'], 'one');
  assert.equal(request.headers['X-Voice'], undefined);
  assert.equal(JSON.parse(request.body).model, 'main-model');
  request.respond(200, { choices: [{ message: { content: 'Answer' } }] });
  assert.ok(pebble.messages.some(message => message.ResponseDone && message.RequestId === 101));

  const samples = new Int16Array(4000);
  startRecording(pebble, 102, samples);
  pebble.emit('appmessage', { payload: { RequestId: 102, AudioSubmit: 1 } });
  pebble.emit('audiostreamstop', {});
  request = FakeXMLHttpRequest.last();
  assert.equal(request.url, 'https://voice.invalid/v1/audio/transcriptions');
  assert.equal(request.headers.Authorization, 'Bearer voice-key');
  assert.equal(request.headers['X-Voice'], 'two');
  assert.equal(request.headers['X-Main'], undefined);
  request.respond(200, { text: 'Voice question' });
  request = FakeXMLHttpRequest.last();
  assert.equal(request.url, 'https://voice.invalid/v1/chat/completions');
  assert.equal(request.headers.Authorization, 'Bearer voice-key');
  assert.equal(request.headers['X-Voice'], 'two');
  assert.equal(request.headers['X-Main'], undefined);
  assert.equal(JSON.parse(request.body).model, 'audio-model');
  request.respond(200, { choices: [{ message: { content: 'Voice answer' } }] });
  assert.ok(pebble.messages.some(message => message.ResponseDone && message.RequestId === 102 && !message.AudioReply));
});

test('built PebbleKit bundle loads and registers runtime handlers', function() {
  var harness = createBundleHarness();
  var pebble = harness.pebble;

  ['ready', 'configmessage', 'appmessage'].forEach(function(name) {
    assert.ok(pebble.listeners[name] && pebble.listeners[name].length > 0, name + ' listener missing');
  });

  pebble.emit('ready');
  assert.ok(pebble.messages.length > 0);
  assert.equal(pebble.messages[0].FontSize, 18);
  assert.equal(pebble.messages[0].TouchScrollEnabled, 1);
  assert.equal(pebble.messages[0].SpeakerFeedbackEnabled, 0);

  assert.equal(pebble.listeners.showConfiguration, undefined);
  assert.equal(pebble.openedUrls.length, 0);
  assert.equal(configRequest(pebble, { type: 'load' }).ok, true);
});

test('foreground model discovery falls back while a warmed MCP server is still initializing', function() {
  var endpoint = 'https://offline.invalid/v1/responses';
  var timers = createManualTimers();
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: endpoint,
      ApiKey: 'offline-key',
      Model: 'offline-model',
      MaxToolCalls: 2,
      SleepToolEnabled: true,
      McpDiscoveryTimeoutMs: 7500,
      McpServersJson: JSON.stringify([{ enabled: true, label: 'Slow', url: 'https://slow.invalid/mcp' }])
    })
  }, true, { timers: timers });
  var pebble = harness.pebble;
  var initializeRequest;
  var modelRequest;
  var body;
  var progress;
  var responseText;

  pebble.emit('ready');
  flushManualSends(pebble);
  assert.equal(FakeXMLHttpRequest.instances.length, 1, 'ready starts MCP warm-up');
  initializeRequest = FakeXMLHttpRequest.last();
  assert.equal(initializeRequest.url, 'https://slow.invalid/mcp');
  assert.equal(JSON.parse(initializeRequest.body).method, 'initialize');

  pebble.emit('appmessage', { payload: { RequestId: 151, RequestText: 'What time is it?' } });
  assert.deepEqual(timers.activeDelays(), [30000, 5000, 7500],
    'background warm-up timeout, 5000ms AppMessage watchdog, and saved foreground discovery deadline are active');
  assert.equal(timers.activeDelays().indexOf(3000), -1, 'default foreground discovery timeout is not active');
  flushManualSends(pebble);
  assert.deepEqual(timers.activeDelays(), [30000, 7500],
    'successful AppMessage delivery clears the 5000ms watchdog while discovery timers remain active');
  assert.equal(FakeXMLHttpRequest.instances.length, 1, 'provider waits for foreground discovery deadline');
  assert.equal(timers.runDelay(7500), true, 'saved foreground discovery deadline fires');

  modelRequest = FakeXMLHttpRequest.last();
  assert.notEqual(modelRequest, initializeRequest, 'provider request starts while MCP initialize remains pending');
  assert.equal(modelRequest.url, endpoint);
  body = JSON.parse(modelRequest.body);
  assert.ok(body.tools.some(function(tool) { return tool.name === 'sleep'; }), 'built-in sleep tool remains available');
  assert.equal(body.tools.some(function(tool) { return tool.name.indexOf('slow__') === 0; }), false,
    'unavailable MCP tools are omitted');

  flushManualSends(pebble);
  progress = pebble.messages.filter(function(message) {
    return message.ProgressDetail && Number(message.RequestId) === 151;
  });
  assert.ok(progress.some(function(message) { return /MCP unavailable: Slow/.test(message.ProgressDetail); }),
    'watch receives MCP unavailability detail during first model request');

  modelRequest.respond(200, { output_text: 'It is noon.' });
  flushManualSends(pebble);
  responseText = pebble.messages.filter(function(message) { return message.ResponseChunk !== undefined; })
    .map(function(message) { return message.ResponseChunk; }).join('');
  assert.match(responseText, /It is noon/);
  assert.ok(pebble.messages.some(function(message) {
    return message.ResponseDone === 1 && Number(message.RequestId) === 151;
  }), 'final answer is delivered to watch');
});

test('built bundle supplies plugin catalogue as data without opening a URL', function() {
  var plugin = {
    uuid: '12345678-1234-4234-8234-123456789abc',
    name: 'Weather <script>alert(1)</script>',
    sources: [{ category: 'weather', items: ['location'], properties: { temperature: ['numericValue', 'shortText'] } }]
  };
  var harness = createBundleHarness({}, false, { plugins: [plugin] });
  var pebble = harness.pebble;
  const result = configRequest(pebble, { type: 'load' });
  assert.equal(result.sources[0].plugin, plugin.uuid);
  assert.equal(result.sources[0].pluginName, plugin.name);
  assert.equal(pebble.openedUrls.length, 0);
  assert.equal(pebble.pluginSubscriptions.length, 0, 'catalogue discovery does not read source data');
});

test('selected plugin source is read on model call and returned to model and watch', function() {
  var uuid = '12345678-1234-4234-8234-123456789abc';
  var endpoint = 'https://offline.invalid/v1/responses';
  var plugins = [{
    uuid: uuid,
    name: 'Weather',
    sources: [
      { category: 'weather', items: ['location'], properties: { temperature: ['numericValue', 'shortText'] } },
      { category: 'weather', items: ['forecast'], properties: { summary: ['shortText'] } }
    ]
  }];
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: endpoint,
      ApiKey: 'offline-key',
      Model: 'offline-model',
      MaxToolCalls: 1,
      PluginSourcesJson: JSON.stringify([{ plugin: uuid, category: 'weather', item: 'location' }])
    })
  }, true, { plugins: plugins });
  var pebble = harness.pebble;
  var request;
  var body;
  var selectedTool;
  var toolName;
  var followUp;
  var outputs;
  var sourceEnvelope;
  var sourceResult;
  var responseText;

  pebble.emit('ready');
  flushManualSends(pebble);
  assert.equal(pebble.pluginSubscriptions.length, 0, 'settings sync does not read source data');
  pebble.emit('appmessage', { payload: { RequestId: 31, RequestText: 'What is temperature at home?' } });
  request = FakeXMLHttpRequest.last();
  body = JSON.parse(request.body);
  assert.equal(pebble.pluginSubscriptions.length, 0, 'tool discovery does not read source data');
  selectedTool = body.tools.filter(function(tool) {
    return tool.type === 'function' && tool.name.indexOf('pebble_plugin_') === 0;
  });
  assert.equal(selectedTool.length, 1, 'only selected plugin source exposed');
  toolName = selectedTool[0].name;
  assert.equal(JSON.stringify(body.tools).indexOf('forecast'), -1, 'unselected source is absent');

  request.respond(200, {
    output: [{ type: 'function_call', call_id: 'plugin-call', name: toolName, arguments: '{}' }]
  });
  assert.equal(pebble.messages.some(function(message) { return message.ApprovalRequest === 1; }), false,
    'read-only plugin source never asks for action approval');
  assert.equal(pebble.pluginSubscriptions.length, 1, 'tool call starts one short-lived source subscription');
  assert.equal(pebble.pluginSubscriptions[0].request.plugin, uuid);
  assert.equal(pebble.pluginSubscriptions[0].request.category, 'weather');
  assert.equal(pebble.pluginSubscriptions[0].request.item, 'location');
  pebble.pluginSubscriptions[0].request.onData({
    pluginUuid: uuid,
    validUntilMs: Date.now() + 60000,
    instances: [{ instanceId: 'home', properties: { temperature: { numericValue: { value: 21, unit: 'C' } } } }]
  });

  followUp = FakeXMLHttpRequest.last();
  body = JSON.parse(followUp.body);
  outputs = body.input.filter(function(item) { return item.type === 'function_call_output'; });
  assert.equal(outputs.length, 1, 'source result is sent as function output');
  sourceEnvelope = JSON.parse(outputs[0].output);
  assert.equal(sourceEnvelope.error, undefined, 'source result has no tool error');
  assert.ok(sourceEnvelope.result && typeof sourceEnvelope.result === 'object', 'tool result uses object wrapper');
  sourceResult = sourceEnvelope.result;
  assert.equal(sourceResult.pluginUuid, uuid);
  assert.equal(sourceResult.category, 'weather');
  assert.equal(sourceResult.item, 'location');
  assert.equal(sourceResult.instances[0].instanceId, 'home');
  assert.equal(sourceResult.instances[0].properties.temperature.numericValue.value, 21);
  assert.equal(sourceResult.instances[0].properties.temperature.numericValue.unit, 'C');
  assert.equal(pebble.pluginSubscriptions[0].unsubscribed, true, 'source subscription is unsubscribed after data');

  followUp.respond(200, { output_text: 'It is 21 C at home.' });
  flushManualSends(pebble);
  responseText = pebble.messages.filter(function(message) { return message.ResponseChunk !== undefined; })
    .map(function(message) { return message.ResponseChunk; }).join('');
  assert.match(responseText, /21 C at home/);
  assert.ok(pebble.messages.some(function(message) { return message.ResponseDone === 1; }), 'final answer delivered to watch');
});

test('canceling plugin source request unsubscribes and ignores late source data', function() {
  var uuid = '12345678-1234-4234-8234-123456789abc';
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: 'https://offline.invalid/v1/responses',
      ApiKey: 'offline-key',
      Model: 'offline-model',
      MaxToolCalls: 1,
      PluginSourcesJson: JSON.stringify([{ plugin: uuid, category: 'weather', item: 'location' }])
    })
  }, true, { plugins: [{
    uuid: uuid,
    name: 'Weather',
    sources: [{ category: 'weather', items: ['location'], properties: { temperature: ['numericValue', 'shortText'] } }]
  }] });
  var pebble = harness.pebble;
  var request;
  var body;
  var toolName;
  var subscription;
  var messagesAfterCancel;

  pebble.emit('ready');
  flushManualSends(pebble);
  pebble.emit('appmessage', { payload: { RequestId: 34, RequestText: 'weather?' } });
  request = FakeXMLHttpRequest.last();
  body = JSON.parse(request.body);
  toolName = body.tools.filter(function(tool) {
    return tool.type === 'function' && tool.name.indexOf('pebble_plugin_') === 0;
  })[0].name;
  request.respond(200, {
    output: [{ type: 'function_call', call_id: 'cancel-plugin-call', name: toolName, arguments: '{}' }]
  });
  assert.equal(pebble.pluginSubscriptions.length, 1, 'tool call starts plugin source subscription');
  subscription = pebble.pluginSubscriptions[0];

  pebble.emit('appmessage', { payload: { RequestCancel: 1, RequestId: 34 } });
  assert.equal(subscription.unsubscribed, true, 'watch cancellation immediately unsubscribes source');
  messagesAfterCancel = pebble.messages.length;
  subscription.request.onData({
    pluginUuid: uuid,
    validUntilMs: Date.now() + 60000,
    instances: [{ instanceId: 'home', properties: { temperature: { numericValue: { value: 21, unit: 'C' } } } }]
  });

  assert.equal(FakeXMLHttpRequest.instances.length, 1, 'late source data does not trigger model follow-up request');
  assert.equal(pebble.messages.length, messagesAfterCancel, 'late source data does not deliver a watch response');
});

test('unselected plugin sources are not exposed when tool budget is available', function() {
  var uuid = '12345678-1234-4234-8234-123456789abc';
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: 'https://offline.invalid/v1/responses',
      ApiKey: 'offline-key',
      Model: 'offline-model',
      MaxToolCalls: 4,
      PluginSourcesJson: '[]'
    })
  }, true, { plugins: [{
    uuid: uuid,
    name: 'Weather',
    sources: [{ category: 'weather', items: ['location'], properties: { temperature: ['numericValue'] } }]
  }] });
  var pebble = harness.pebble;
  var request;
  var body;

  pebble.emit('ready');
  flushManualSends(pebble);
  pebble.emit('appmessage', { payload: { RequestId: 32, RequestText: 'weather?' } });
  request = FakeXMLHttpRequest.last();
  body = JSON.parse(request.body);
  assert.equal((body.tools || []).some(function(tool) {
    return typeof tool.name === 'string' && tool.name.indexOf('pebble_plugin_') === 0;
  }), false);
  assert.equal(pebble.pluginSubscriptions.length, 0);
});

test('zero tool budget blocks explicitly selected plugin sources', function() {
  var uuid = '12345678-1234-4234-8234-123456789abc';
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: 'https://offline.invalid/v1/responses',
      ApiKey: 'offline-key',
      Model: 'offline-model',
      MaxToolCalls: 0,
      PluginSourcesJson: JSON.stringify([{ plugin: uuid, category: 'weather', item: 'location' }])
    })
  }, true, { plugins: [{
    uuid: uuid,
    name: 'Weather',
    sources: [{ category: 'weather', items: ['location'], properties: { temperature: ['numericValue'] } }]
  }] });
  var pebble = harness.pebble;
  var request;
  var body;

  pebble.emit('ready');
  flushManualSends(pebble);
  pebble.emit('appmessage', { payload: { RequestId: 33, RequestText: 'weather?' } });
  request = FakeXMLHttpRequest.last();
  body = JSON.parse(request.body);
  assert.equal((body.tools || []).some(function(tool) {
    return typeof tool.name === 'string' && tool.name.indexOf('pebble_plugin_') === 0;
  }), false);
  assert.equal(pebble.pluginSubscriptions.length, 0);
});

test('plugin action catalogue reaches settings for action-only plugins without invocation', function() {
  var uuid = '22345678-1234-4234-8234-123456789abc';
  var plugin = pluginAction(uuid, 'set_switch', {
    type: 'object',
    properties: { on: { type: 'boolean' } },
    required: ['on']
  });
  var harness = createBundleHarness({}, false, { plugins: [plugin] });
  var pebble = harness.pebble;
  const result = configRequest(pebble, { type: 'load' });
  assert.equal(result.actions[0].plugin, uuid);
  assert.equal(pebble.actionInvocations.length, 0, 'settings discovery never invokes native action');
});

test('selected plugin action alone is exposed and false/zero arguments reach native action', function() {
  var uuid = '32345678-1234-4234-8234-123456789abc';
  var plugin = {
    uuid: uuid,
    name: 'Actions and source',
    sources: [{ category: 'weather', items: ['location'], properties: { temperature: ['numericValue'] } }],
    actions: [
      { name: 'set_switch', description: 'Set switch', parameters: {
        type: 'object', properties: { on: { type: 'boolean' }, offset: { type: 'integer' } },
        required: ['on', 'offset'], additionalProperties: false
      } },
      { name: 'delete_switch', description: 'Delete switch', parameters: {
        type: 'object', properties: { instanceId: { type: 'string' } },
        required: ['instanceId'], additionalProperties: false
      } }
    ]
  };
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: 'https://offline.invalid/v1/responses', ApiKey: 'offline-key', Model: 'offline-model',
      MaxToolCalls: 2,
      PluginActionsJson: JSON.stringify([{ plugin: uuid, action: 'set_switch' }]),
      PluginSourcesJson: JSON.stringify([{ plugin: uuid, category: 'weather', item: 'location' }])
    })
  }, true, { plugins: [plugin] });
  var pebble = harness.pebble;
  var actionTools;
  var actionCall;
  var invocation;
  var followUp;
  var followUpBody;
  var outputs;
  var envelope;
  var answer;

  pebble.emit('ready');
  flushManualSends(pebble);
  actionCall = beginPluginActionCall(pebble, 41, { on: false, offset: 0 });
  actionTools = actionCall.tools;
  assert.equal(actionTools.length, 1, 'only selected plugin action is exposed');
  assert.equal(JSON.stringify(actionCall.body.tools).indexOf('delete_switch'), -1, 'unselected action is absent');
  assert.ok(actionCall.body.tools.some(function(tool) {
    return tool.type === 'function' && tool.name.indexOf('pebble_plugin_') === 0 &&
      tool.name.indexOf('pebble_plugin_action_') !== 0;
  }), 'source selection remains independently enabled');

  respondWithActionCall(actionCall.request, actionTools[0], { on: false, offset: 0 }, 'action-call');
  assert.equal(pebble.actionInvocations.length, 1, 'one native action invocation');
  invocation = pebble.actionInvocations[0];
  assert.equal(invocation.request.plugin, uuid);
  assert.equal(invocation.request.action, 'set_switch');
  assert.equal(JSON.stringify(invocation.request.args), JSON.stringify({ on: false, offset: 0 }),
    'boolean false and integer zero are preserved');
  invocation.resolve({ ok: true, text: 'Switch set', refreshed: ['switches'] });

  followUp = FakeXMLHttpRequest.last();
  followUpBody = JSON.parse(followUp.body);
  outputs = followUpBody.input.filter(function(item) { return item.type === 'function_call_output'; });
  assert.equal(outputs.length, 1);
  envelope = JSON.parse(outputs[0].output);
  assert.ok(envelope.result && typeof envelope.result === 'object', 'native result retains model wrapper');
  assert.equal(envelope.result.ok, true);
  assert.equal(envelope.result.pluginUuid, uuid);
  assert.equal(envelope.result.action, 'set_switch');
  assert.equal(envelope.result.text, 'Switch set');
  assert.equal(JSON.stringify(envelope.result.refreshed), JSON.stringify(['switches']));

  followUp.respond(200, { output_text: 'Switch is off.' });
  flushManualSends(pebble);
  answer = pebble.messages.filter(function(message) { return message.ResponseChunk !== undefined; })
    .map(function(message) { return message.ResponseChunk; }).join('');
  assert.match(answer, /Switch is off/);
  assert.ok(pebble.messages.some(function(message) { return message.ResponseDone === 1; }));
});

test('confirmed action waits for exact watch approval, ignores malformed decisions, and delivers result', function() {
  var uuid = '34345678-1234-4234-8234-123456789abc';
  var plugin = {
    uuid: uuid,
    name: 'Living Lights',
    actions: [{ name: 'set_light', description: 'Set a light', parameters: {
      type: 'object', properties: {
        item: { type: 'string', enum: ['light'] },
        instanceId: { type: 'string' },
        on: { type: 'boolean' },
        fadeMs: { type: 'integer', minimum: 0 }
      }, required: ['item', 'instanceId', 'on', 'fadeMs'], additionalProperties: false
    } }]
  };
  var args = { item: 'light', instanceId: 'living-room', on: false, fadeMs: 0 };
  var timers = createManualTimers();
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: 'https://offline.invalid/v1/responses', ApiKey: 'offline-key', Model: 'offline-model',
      MaxToolCalls: 2,
      PluginActionsJson: JSON.stringify([{ plugin: uuid, action: 'set_light', confirm: true }])
    })
  }, true, { plugins: [plugin], timers: timers });
  var pebble = harness.pebble;
  var call;
  var approval;
  var invocation;
  var followUp;
  var followUpBody;
  var outputs;
  var envelope;
  var answer;
  var promptOccurrences;

  pebble.emit('ready');
  flushManualSends(pebble);
  call = beginPluginActionCall(pebble, 101, args);
  respondWithActionCall(call.request, call.tools[0], args, 'confirmed-light');
  flushManualSends(pebble);
  approval = actionApprovalMessage(pebble, 101);
  assert.ok(approval, 'watch receives actual approval AppMessage');
  assert.equal(approval.ApprovalTitle, 'Confirm action');
  assert.ok(Number.isInteger(approval.ApprovalId) && approval.ApprovalId > 0 && approval.ApprovalId <= 0xffffffff,
    'watch approval carries positive uint32 ID');
  assert.ok(Buffer.byteLength(approval.ApprovalDetail, 'utf8') <= 600, 'approval detail stays within UTF-8 byte bound');
  assert.ok(approval.ApprovalDetail.indexOf(uuid) !== -1, 'approval shows complete plugin UUID');
  assert.ok(approval.ApprovalDetail.indexOf('Living Lights') !== -1, 'approval shows plugin name');
  assert.ok(approval.ApprovalDetail.indexOf('set_light') !== -1, 'approval shows exact action name');
  assert.match(approval.ApprovalDetail, /Arguments:\nitem: light\ninstanceId: living-room\non: false\nfadeMs: 0\n/);
  assert.equal(approval.ApprovalDetail.indexOf(JSON.stringify(args)), -1, 'approval does not show raw JSON arguments');
  assert.equal(pebble.actionInvocations.length, 0, 'confirmation blocks native invocation');
  assert.ok(timers.activeDelays().indexOf(60000) !== -1, 'approval waits with bounded 60-second timeout');

  pebble.emit('appmessage', { payload: { ApprovalId: approval.ApprovalId, ApprovalDecision: 1 } });
  pebble.emit('appmessage', { payload: { RequestId: 100, ApprovalId: approval.ApprovalId, ApprovalDecision: 1 } });
  pebble.emit('appmessage', { payload: { RequestId: 101, ApprovalId: approval.ApprovalId + 1, ApprovalDecision: 1 } });
  pebble.emit('appmessage', { payload: { RequestId: 101, ApprovalId: approval.ApprovalId, ApprovalDecision: '1' } });
  assert.equal(pebble.actionInvocations.length, 0, 'missing/stale/wrong-ID/string decisions are ignored');
  assert.equal(FakeXMLHttpRequest.instances.length, 1, 'malformed decisions do not replay prompt to model');

  emitActionApproval(pebble, 101, approval.ApprovalId, 1);
  assert.equal(pebble.actionInvocations.length, 1, 'valid numeric allow invokes exactly once');
  invocation = pebble.actionInvocations[0];
  assert.equal(invocation.request.plugin, uuid);
  assert.equal(invocation.request.action, 'set_light');
  assert.equal(JSON.stringify(invocation.request.args), JSON.stringify(args), 'invocation uses approved argument snapshot');
  assert.ok(timers.activeDelays().indexOf(30000) !== -1, 'native timeout starts only after approval');
  assert.ok(pebble.messages.some(function(message) {
    return message.ApprovalCancel === 1 && Number(message.RequestId) === 101 && message.ApprovalId === approval.ApprovalId;
  }), 'allow closes the watch approval prompt by ID');
  emitActionApproval(pebble, 101, approval.ApprovalId, 1);
  assert.equal(pebble.actionInvocations.length, 1, 'duplicate allow cannot invoke twice');
  invocation.resolve({ ok: true, text: 'Living room light is off', refreshed: ['lights'] });

  followUp = FakeXMLHttpRequest.last();
  followUpBody = JSON.parse(followUp.body);
  promptOccurrences = collectStringValues(followUpBody.input).split('Run plugin action').length - 1;
  assert.equal(promptOccurrences, 1, 'approval decisions do not replay original request text');
  outputs = followUpBody.input.filter(function(item) { return item.type === 'function_call_output'; });
  assert.equal(outputs.length, 1);
  envelope = JSON.parse(outputs[0].output);
  assert.equal(envelope.result.pluginUuid, uuid);
  assert.equal(envelope.result.action, 'set_light');
  assert.equal(envelope.result.text, 'Living room light is off');
  assert.equal(JSON.stringify(envelope.result.refreshed), JSON.stringify(['lights']));
  followUp.respond(200, { output_text: 'Living room light is off.' });
  flushManualSends(pebble);
  answer = pebble.messages.filter(function(message) { return message.ResponseChunk !== undefined; })
    .map(function(message) { return message.ResponseChunk; }).join('');
  assert.match(answer, /Living room light is off/);
  assert.ok(pebble.messages.some(function(message) { return message.ResponseDone === 1; }));
});

test('approval denial returns not-run result without native invocation or repeat prompt', function() {
  var uuid = '35345678-1234-4234-8234-123456789abc';
  var args = { on: true };
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: 'https://offline.invalid/v1/responses', ApiKey: 'offline-key', Model: 'offline-model',
      MaxToolCalls: 2,
      PluginActionsJson: JSON.stringify([{ plugin: uuid, action: 'turn_on', confirm: true }])
    })
  }, true, { plugins: [pluginAction(uuid, 'turn_on', {
    type: 'object', properties: { on: { type: 'boolean' } }, required: ['on']
  })] });
  var pebble = harness.pebble;
  var call;
  var approval;
  var deniedFollowUp;
  var secondFollowUp;
  var body;
  var outputs;
  var approvalCount;

  pebble.emit('ready');
  flushManualSends(pebble);
  call = beginPluginActionCall(pebble, 111, args);
  respondWithActionCall(call.request, call.tools[0], args, 'deny-once');
  flushManualSends(pebble);
  approval = actionApprovalMessage(pebble, 111);
  assert.ok(approval);
  emitActionApproval(pebble, 111, approval.ApprovalId, 0);
  deniedFollowUp = FakeXMLHttpRequest.last();
  assert.equal(pebble.actionInvocations.length, 0, 'numeric deny never invokes action');
  body = JSON.parse(deniedFollowUp.body);
  outputs = body.input.filter(function(entry) { return entry.type === 'function_call_output'; });
  assert.equal(outputs.length, 1);
  assert.match(outputs[0].output, /denied|declined|not run/i, 'model receives denied/not-run result');

  approvalCount = pebble.messages.filter(function(message) { return message.ApprovalRequest === 1; }).length;
  respondWithActionCall(deniedFollowUp, call.tools[0], args, 'deny-repeat');
  secondFollowUp = FakeXMLHttpRequest.last();
  assert.equal(pebble.actionInvocations.length, 0, 'denied action stays blocked for current request');
  assert.equal(pebble.messages.filter(function(message) { return message.ApprovalRequest === 1; }).length, approvalCount,
    'denied action is not prompted again');
  body = JSON.parse(secondFollowUp.body);
  outputs = body.input.filter(function(entry) { return entry.type === 'function_call_output'; });
  assert.ok(outputs.some(function(entry) { return /not run|denied|declined/i.test(entry.output); }));

  secondFollowUp.respond(200, { output_text: 'No changes were made.' });
  flushManualSends(pebble);
  assert.ok(pebble.messages.some(function(message) {
    return message.ResponseChunk !== undefined && /No changes were made/.test(message.ResponseChunk);
  }), 'final answer reaches watch');
});

test('expired confirmation clears approval and late allow cannot invoke action', function() {
  var uuid = '36345678-1234-4234-8234-123456789abc';
  var args = { on: false };
  var timers = createManualTimers();
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: 'https://offline.invalid/v1/responses', ApiKey: 'offline-key', Model: 'offline-model',
      MaxToolCalls: 1,
      PluginActionsJson: JSON.stringify([{ plugin: uuid, action: 'turn_off', confirm: true }])
    })
  }, true, { plugins: [pluginAction(uuid, 'turn_off', {
    type: 'object', properties: { on: { type: 'boolean' } }, required: ['on']
  })], timers: timers });
  var pebble = harness.pebble;
  var call;
  var approval;
  var requestCount;

  pebble.emit('ready');
  flushManualSends(pebble);
  call = beginPluginActionCall(pebble, 121, args);
  respondWithActionCall(call.request, call.tools[0], args, 'expired-confirmation');
  flushManualSends(pebble);
  approval = actionApprovalMessage(pebble, 121);
  assert.ok(approval);
  assert.equal(timers.runDelay(60000), true, 'approval deadline fires deterministically');
  assert.equal(pebble.actionInvocations.length, 0, 'approval timeout never invokes action');
  assert.ok(pebble.messages.some(function(message) {
    return message.ApprovalCancel === 1 && Number(message.RequestId) === 121 && message.ApprovalId === approval.ApprovalId;
  }), 'timeout closes the stale watch prompt by ID');
  assert.equal(FakeXMLHttpRequest.instances.length, 2, 'timeout returns not-run result to model');
  assert.ok(JSON.parse(FakeXMLHttpRequest.last().body).input.some(function(entry) {
    return entry.type === 'function_call_output' && /timed out|not run/i.test(entry.output);
  }), 'model receives timeout/not-run result');
  requestCount = FakeXMLHttpRequest.instances.length;
  emitActionApproval(pebble, 121, approval.ApprovalId, 1);
  assert.equal(pebble.actionInvocations.length, 0, 'late allow is stale after timeout');
  assert.equal(FakeXMLHttpRequest.instances.length, requestCount, 'late allow starts no provider request');
  assert.equal(timers.activeDelays().indexOf(60000), -1, 'expired approval timer is cleared');
  flushManualSends(pebble);
  assert.equal(pebble.messages.filter(function(message) { return message.ApprovalRequest === 1; }).length, 1,
    'expired approval cannot be requeued as a ghost prompt');
});

test('canceling approval then starting new request ignores late old allow', function() {
  var uuid = '37345678-1234-4234-8234-123456789abc';
  var args = { on: true };
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: 'https://offline.invalid/v1/responses', ApiKey: 'offline-key', Model: 'offline-model',
      MaxToolCalls: 1,
      PluginActionsJson: JSON.stringify([{ plugin: uuid, action: 'turn_on', confirm: true }])
    })
  }, true, { plugins: [pluginAction(uuid, 'turn_on', {
    type: 'object', properties: { on: { type: 'boolean' } }, required: ['on']
  })] });
  var pebble = harness.pebble;
  var call;
  var approval;
  var nextRequest;
  var answer;

  pebble.emit('ready');
  flushManualSends(pebble);
  call = beginPluginActionCall(pebble, 131, args);
  respondWithActionCall(call.request, call.tools[0], args, 'cancel-pending-approval');
  flushManualSends(pebble);
  approval = actionApprovalMessage(pebble, 131);
  assert.ok(approval);
  pebble.emit('appmessage', { payload: { RequestCancel: 1, RequestId: 131 } });
  assert.ok(pebble.messages.some(function(message) {
    return message.ApprovalCancel === 1 && Number(message.RequestId) === 131 && message.ApprovalId === approval.ApprovalId;
  }), 'request cancellation closes its watch prompt by ID');
  pebble.emit('appmessage', { payload: { RequestId: 132, RequestText: 'new safe prompt' } });
  nextRequest = FakeXMLHttpRequest.last();
  assert.equal(FakeXMLHttpRequest.instances.length, 2, 'new request proceeds independently');
  emitActionApproval(pebble, 131, approval.ApprovalId, 1);
  assert.equal(pebble.actionInvocations.length, 0, 'late approval cannot invoke canceled request action');
  assert.equal(FakeXMLHttpRequest.instances.length, 2, 'old approval does not disrupt current request');
  nextRequest.respond(200, { output_text: 'New request completed.' });
  flushManualSends(pebble);
  answer = pebble.messages.filter(function(message) { return message.ResponseChunk !== undefined; })
    .map(function(message) { return message.ResponseChunk; }).join('');
  assert.match(answer, /New request completed/);
});

test('oversized action confirmation detail fails closed without showing prompt or invoking', function() {
  var uuid = '38345678-1234-4234-8234-123456789abc';
  var args = { payload: new Array(701).join('x') };
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: 'https://offline.invalid/v1/responses', ApiKey: 'offline-key', Model: 'offline-model',
      MaxToolCalls: 1,
      PluginActionsJson: JSON.stringify([{ plugin: uuid, action: 'send_payload', confirm: true }])
    })
  }, true, { plugins: [pluginAction(uuid, 'send_payload', {
    type: 'object', properties: { payload: { type: 'string', maxLength: 1000 } },
    required: ['payload'], additionalProperties: false
  })] });
  var pebble = harness.pebble;
  var call;
  var followUp;
  var body;
  var outputs;

  pebble.emit('ready');
  flushManualSends(pebble);
  call = beginPluginActionCall(pebble, 141, args);
  respondWithActionCall(call.request, call.tools[0], args, 'oversized-confirm');
  assert.equal(pebble.messages.some(function(message) { return message.ApprovalRequest === 1; }), false,
    'oversized detail is never shown on watch');
  assert.equal(pebble.actionInvocations.length, 0, 'oversized detail fails closed');
  followUp = FakeXMLHttpRequest.last();
  assert.notEqual(followUp, call.request, 'model receives confirmation-detail error');
  body = JSON.parse(followUp.body);
  outputs = body.input.filter(function(entry) { return entry.type === 'function_call_output'; });
  assert.equal(outputs.length, 1);
  assert.match(outputs[0].output, /approval|confirm|detail|600|large|limit/i);
});

test('plugin source opt-in does not enable any plugin actions', function() {
  var uuid = '33345678-1234-4234-8234-123456789abc';
  var plugin = {
    uuid: uuid,
    name: 'Actions and source',
    sources: [{ category: 'weather', items: ['location'], properties: { temperature: ['numericValue'] } }],
    actions: [{ name: 'set_switch', description: 'Set switch', parameters: {
      type: 'object', properties: { on: { type: 'boolean' } }, required: ['on']
    } }]
  };
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: 'https://offline.invalid/v1/responses', ApiKey: 'offline-key', Model: 'offline-model',
      MaxToolCalls: 4,
      PluginActionsJson: '[]',
      PluginSourcesJson: JSON.stringify([{ plugin: uuid, category: 'weather', item: 'location' }])
    })
  }, true, { plugins: [plugin] });
  var pebble = harness.pebble;
  var call;

  pebble.emit('ready');
  flushManualSends(pebble);
  call = beginPluginActionCall(pebble, 42, {});
  assert.equal(call.tools.length, 0, 'source selection cannot implicitly select plugin action');
  assert.equal(pebble.actionInvocations.length, 0);
});

test('action schema rejects Hue enum, missing required, and Todoist conditional arguments before invocation', function() {
  var hueUuid = '42345678-1234-4234-8234-123456789abc';
  var todoUuid = '52345678-1234-4234-8234-123456789abc';
  var hueSchema = {
    type: 'object', properties: {
      item: { type: 'string', enum: ['home_lights', 'room_lights', 'light'] },
      instanceId: { type: 'string' }, on: { type: 'boolean' }
    }, required: ['item', 'instanceId', 'on']
  };
  var todoistSchema = {
    type: 'object', properties: {
      title: { type: 'string', minLength: 1 }, due_iso: { type: 'string', format: 'date-time' },
      timezone: { type: 'string', minLength: 1 }, notify_before_ms: { type: 'integer', minimum: 0 }
    }, required: ['title'],
    allOf: [{ if: { required: ['due_iso'] }, then: { required: ['timezone'] } }],
    additionalProperties: false
  };
  var cases = [
    { plugin: hueUuid, action: 'set_hue', schema: hueSchema,
      args: { item: 'invalid_lights', instanceId: 'living-room', on: false }, pattern: /one of/ },
    { plugin: hueUuid, action: 'set_hue', schema: hueSchema,
      args: { item: 'light', instanceId: 'living-room' }, pattern: /Missing required argument/ },
    { plugin: todoUuid, action: 'create_task', schema: todoistSchema,
      args: { title: 'Water plants', due_iso: '2026-11-08T09:30:00Z' }, pattern: /Missing required argument.*timezone/ }
  ];
  var i;
  var item;
  var plugin;
  var harness;
  var actionCall;
  var tool;
  var followUp;
  var body;
  var outputs;

  for (i = 0; i < cases.length; i += 1) {
    item = cases[i];
    plugin = pluginAction(item.plugin, item.action, item.schema);
    harness = createBundleHarness({
      llm_thing_settings: JSON.stringify({
        Endpoint: 'https://offline.invalid/v1/responses', ApiKey: 'offline-key', Model: 'offline-model',
        MaxToolCalls: 1,
        PluginActionsJson: JSON.stringify([{ plugin: item.plugin, action: item.action }])
      })
    }, true, { plugins: [plugin] });
    harness.pebble.emit('ready');
    flushManualSends(harness.pebble);
    actionCall = beginPluginActionCall(harness.pebble, 50 + i, item.args);
    assert.equal(actionCall.tools.length, 1, 'selected action is offered');
    tool = actionCall.tools[0];
    respondWithActionCall(actionCall.request, tool, item.args, 'invalid-action-' + i);
    assert.equal(harness.pebble.actionInvocations.length, 0, 'invalid arguments never reach native API');

    followUp = FakeXMLHttpRequest.last();
    assert.notEqual(followUp, actionCall.request, 'validation error is sent to model');
    body = JSON.parse(followUp.body);
    outputs = body.input.filter(function(entry) { return entry.type === 'function_call_output'; });
    assert.equal(outputs.length, 1);
    assert.match(outputs[0].output, item.pattern, 'model receives schema validation error');
  }
});

test('zero tool budget blocks selected plugin actions before native invocation', function() {
  var uuid = '62345678-1234-4234-8234-123456789abc';
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: 'https://offline.invalid/v1/responses', ApiKey: 'offline-key', Model: 'offline-model',
      MaxToolCalls: 0, PluginActionsJson: JSON.stringify([{ plugin: uuid, action: 'set_switch' }])
    })
  }, true, { plugins: [pluginAction(uuid, 'set_switch', { type: 'object', properties: {} })] });
  var call;

  harness.pebble.emit('ready');
  flushManualSends(harness.pebble);
  call = beginPluginActionCall(harness.pebble, 61, {});
  assert.equal(call.tools.length, 0);
  assert.equal(harness.pebble.actionInvocations.length, 0);
});

test('unknown plugin action failure is not retried and blocks repeated action in same request', function() {
  var uuid = '72345678-1234-4234-8234-123456789abc';
  var args = { enabled: true };
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: 'https://offline.invalid/v1/responses', ApiKey: 'offline-key', Model: 'offline-model',
      MaxToolCalls: 2, PluginActionsJson: JSON.stringify([{ plugin: uuid, action: 'enable_device' }])
    })
  }, true, { plugins: [pluginAction(uuid, 'enable_device', {
    type: 'object', properties: { enabled: { type: 'boolean' } }, required: ['enabled']
  })] });
  var pebble = harness.pebble;
  var call;
  var tool;
  var firstFollowUp;
  var secondFollowUp;
  var outputs;
  var body;

  pebble.emit('ready');
  flushManualSends(pebble);
  call = beginPluginActionCall(pebble, 71, args);
  tool = call.tools[0];
  respondWithActionCall(call.request, tool, args, 'unknown-result-1');
  assert.equal(pebble.actionInvocations.length, 1);
  pebble.actionInvocations[0].reject({ code: 'TIMEOUT', message: 'outcome unknown' });
  firstFollowUp = FakeXMLHttpRequest.last();
  assert.equal(FakeXMLHttpRequest.instances.length, 2, 'native failure does not cause automatic provider retry');

  respondWithActionCall(firstFollowUp, tool, args, 'unknown-result-2');
  secondFollowUp = FakeXMLHttpRequest.last();
  assert.equal(FakeXMLHttpRequest.instances.length, 3, 'blocked repeated call returns to model without native retry');
  assert.equal(pebble.actionInvocations.length, 1, 'uncertain action is not invoked twice in same request');
  body = JSON.parse(secondFollowUp.body);
  outputs = body.input.filter(function(entry) { return entry.type === 'function_call_output'; });
  assert.ok(outputs.some(function(entry) { return /unknown|uncertain|already|failed/i.test(entry.output); }),
    'model gets blocked/unknown-outcome explanation');

  secondFollowUp.respond(200, { output_text: 'The action result is unknown.' });
  flushManualSends(pebble);
});

test('canceling in-flight plugin action suppresses callbacks but does not claim action was undone', function() {
  var uuid = '82345678-1234-4234-8234-123456789abc';
  var args = { enabled: true };
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: 'https://offline.invalid/v1/responses', ApiKey: 'offline-key', Model: 'offline-model',
      MaxToolCalls: 1, PluginActionsJson: JSON.stringify([{ plugin: uuid, action: 'enable_device' }])
    })
  }, true, { plugins: [pluginAction(uuid, 'enable_device', {
    type: 'object', properties: { enabled: { type: 'boolean' } }, required: ['enabled']
  })] });
  var pebble = harness.pebble;
  var call;
  var afterCancel;

  pebble.emit('ready');
  flushManualSends(pebble);
  call = beginPluginActionCall(pebble, 81, args);
  respondWithActionCall(call.request, call.tools[0], args, 'cancel-action');
  assert.equal(pebble.actionInvocations.length, 1, 'action already entered native API');
  pebble.emit('appmessage', { payload: { RequestCancel: 1, RequestId: 81 } });
  afterCancel = pebble.messages.length;
  pebble.actionInvocations[0].resolve({ ok: true, text: 'Completed', refreshed: [] });

  assert.equal(FakeXMLHttpRequest.instances.length, 1, 'late resolution does not start provider follow-up');
  assert.equal(pebble.messages.length, afterCancel, 'late resolution does not produce watch answer');
  assert.equal(pebble.actionInvocations.length, 1, 'cancellation suppresses callbacks; it does not undo invocation');
});

test('action mutation recovery retry uses final-answer-only request and never reexecutes action', function() {
  var uuid = '92345678-1234-4234-8234-123456789abc';
  var args = { enabled: false };
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: 'https://offline.invalid/v1/responses', ApiKey: 'offline-key', Model: 'offline-model',
      MaxToolCalls: 2, PluginActionsJson: JSON.stringify([{ plugin: uuid, action: 'set_device', confirm: true }])
    })
  }, true, { plugins: [pluginAction(uuid, 'set_device', {
    type: 'object', properties: { enabled: { type: 'boolean' } }, required: ['enabled']
  })] });
  var pebble = harness.pebble;
  var call;
  var approval;
  var actionFollowUp;
  var failedResponseMessages;
  var retryRequest;
  var retryBody;
  var responseOutputs;

  pebble.emit('ready');
  flushManualSends(pebble);
  call = beginPluginActionCall(pebble, 91, args);
  respondWithActionCall(call.request, call.tools[0], args, 'retry-action');
  flushManualSends(pebble);
  approval = actionApprovalMessage(pebble, 91);
  assert.ok(approval, 'mutation waits for explicit watch approval');
  emitActionApproval(pebble, 91, approval.ApprovalId, 1);
  assert.equal(pebble.actionInvocations.length, 1);
  pebble.actionInvocations[0].resolve({ ok: true, text: 'Device updated', refreshed: ['devices'] });
  actionFollowUp = FakeXMLHttpRequest.last();
  actionFollowUp.respond(401, 'offline unauthorized');
  flushManualSends(pebble);
  assert.ok(pebble.messages.some(function(message) { return message.RetryAvailable === 1; }),
    'watch receives retry affordance for bounded action result');
  failedResponseMessages = pebble.messages.length;

  pebble.emit('appmessage', { payload: { RequestRetry: 91, RequestId: 92 } });
  retryRequest = FakeXMLHttpRequest.last();
  assert.equal(FakeXMLHttpRequest.instances.length, 3, 'watch retry starts one recovery model request');
  retryBody = JSON.parse(retryRequest.body);
  assert.equal(retryBody.tools, undefined, 'recovery request cannot execute tools');
  responseOutputs = retryBody.input.filter(function(entry) { return entry.type === 'function_call_output'; });
  assert.ok(responseOutputs.length > 0, 'completed action result remains in recovery context');
  assert.match(responseOutputs[0].output, /Device updated/);
  assert.equal(pebble.actionInvocations.length, 1, 'retry does not invoke completed action again');

  retryRequest.respond(200, { output_text: 'The device was updated.' });
  flushManualSends(pebble);
  assert.ok(pebble.messages.slice(failedResponseMessages).some(function(message) {
    return message.ResponseChunk !== undefined && /device was updated/i.test(message.ResponseChunk);
  }), 'recovery answer is delivered to watch');
});

test('built PebbleKit bundle syncs stored Response Sound setting on ready', function() {
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({ SpeakerFeedbackEnabled: true })
  });

  harness.pebble.emit('ready');

  assert.equal(harness.pebble.messages[0].SpeakerFeedbackEnabled, 1);
});

test('built PebbleKit bundle normalizes and persists Speaker Volume configmessage changes', function() {
  var harness = createBundleHarness();
  var pebble = harness.pebble;
  var stored;

  pebble.emit('ready');
  assert.equal(pebble.messages[0].PlaybackVolume, 45);
  assert.equal(saveDraft(pebble, { PlaybackVolume: '90' }).ok, true);
  stored = JSON.parse(harness.localStorage.getItem('llm_thing_settings'));
  assert.equal(stored.PlaybackVolume, 90);
  assert.equal(pebble.messages[pebble.messages.length - 1].PlaybackVolume, 90);

  assert.equal(saveDraft(pebble, { PlaybackVolume: '55' }).ok, true);
  stored = JSON.parse(harness.localStorage.getItem('llm_thing_settings'));
  assert.equal(stored.PlaybackVolume, 45);
  assert.equal(pebble.messages[pebble.messages.length - 1].PlaybackVolume, 45);
});

test('built PebbleKit bundle normalizes and persists Response Sound configmessage changes', function() {
  var harness = createBundleHarness();
  var pebble = harness.pebble;
  var stored;

  pebble.emit('ready');
  assert.equal(saveDraft(pebble, { SpeakerFeedbackEnabled: '1' }).ok, true);
  stored = JSON.parse(harness.localStorage.getItem('llm_thing_settings'));
  assert.equal(stored.SpeakerFeedbackEnabled, true);
  assert.equal(pebble.messages[pebble.messages.length - 1].SpeakerFeedbackEnabled, 1);

  assert.equal(saveDraft(pebble, { SpeakerFeedbackEnabled: '0' }).ok, true);
  stored = JSON.parse(harness.localStorage.getItem('llm_thing_settings'));
  assert.equal(stored.SpeakerFeedbackEnabled, false);
  assert.equal(pebble.messages[pebble.messages.length - 1].SpeakerFeedbackEnabled, 0);
});

test('loading saved chat cancels pending model error delivery and replaces history', function() {
  var endpoint = 'https://offline.invalid/v1/responses';
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: endpoint,
      ApiKey: 'offline-key',
      Model: 'offline-model',
      PreserveChats: true,
      MaxToolCalls: 0
    }),
    llm_thing_saved_chats_v1: savedChatsFixture()
  }, true);
  var pebble = harness.pebble;
  var request;
  var body;
  var transcript;
  var messagesBeforeLoad;
  var loadedMessages;
  var nextRequest;
  var nextBody;

  pebble.emit('ready');
  flushManualSends(pebble);

  pebble.emit('appmessage', { payload: { PastChatLoad: 'old-fixture' } });
  flushManualSends(pebble);

  pebble.emit('appmessage', { payload: { RequestId: 1, RequestText: 'waiting for model response' } });
  assert.equal(FakeXMLHttpRequest.instances.length, 1, 'request reaches bundled XHR adapter');
  request = FakeXMLHttpRequest.last();
  assert.equal(request.url, endpoint);
  body = JSON.parse(request.body);
  body = JSON.stringify(body.input);
  assert.ok(body.indexOf('old loaded user history') !== -1, 'in-flight request starts with old saved history');
  assert.ok(body.indexOf('waiting for model response') !== -1, 'in-flight request includes its prompt');
  flushManualSends(pebble);

  request.respond(401, { error: { message: 'offline unauthorized' } });
  assert.ok(pebble.pendingSendCount() > 0, 'model error awaits AppMessage delivery');

  messagesBeforeLoad = pebble.messages.length;
  pebble.emit('appmessage', { payload: { PastChatLoad: 'saved-fixture' } });
  flushManualSends(pebble);

  assert.equal(pebble.messages.some(function(message) {
    return message.ResponseError !== undefined && Number(message.RequestId) === 1;
  }), false, 'cancelled model error never arrives after saved-chat load');
  loadedMessages = pebble.messages.slice(messagesBeforeLoad);
  transcript = loadedMessages.filter(function(message) {
    return message.PastChatTextChunk !== undefined;
  }).map(function(message) {
    return message.PastChatTextChunk;
  }).join('');
  assert.ok(transcript.indexOf('loaded user history') !== -1, 'saved user message delivered');
  assert.ok(transcript.indexOf('loaded assistant history') !== -1, 'saved assistant message delivered');
  assert.ok(pebble.messages.some(function(message) { return message.PastChatTextDone === 1; }), 'saved transcript completed');

  pebble.emit('appmessage', { payload: { RequestId: 2, RequestText: 'prompt two' } });
  assert.equal(FakeXMLHttpRequest.instances.length, 2, 'next prompt reaches bundled XHR adapter');
  nextRequest = FakeXMLHttpRequest.last();
  nextBody = JSON.parse(nextRequest.body);
  body = JSON.stringify(nextBody.input);
  assert.ok(body.indexOf('loaded user history') !== -1, 'next request includes loaded user history');
  assert.ok(body.indexOf('loaded assistant history') !== -1, 'next request includes loaded assistant history');
  assert.ok(body.indexOf('prompt two') !== -1, 'next request includes new prompt');
  assert.equal(body.indexOf('old loaded user history'), -1, 'old chat history was replaced');
  assert.equal(body.indexOf('old loaded assistant history'), -1, 'old assistant history was replaced');
  assert.equal(body.indexOf('waiting for model response'), -1, 'failed request prompt was not added to new history');
});

test('live bundle response formats large thinking and bold text within font-size budget', function() {
  var endpoint = 'https://offline.invalid/v1/responses';
  var promptControls = '\u0003\u0004';
  var rawControls = '\u0001\u0002\u0003\u0004\u0005\u0006';
  var thinking = 'analysis ' + new Array(31).join('thought ');
  var answer = '**' + rawControls + new Array(401).join('\ud83d\ude00bold text ') + '**';
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: endpoint,
      ApiKey: 'offline-key',
      Model: 'offline-model',
      MaxToolCalls: 0,
      ShowThinking: true,
      FontSize: 28
    })
  }, true);
  var pebble = harness.pebble;
  var prompt = 'question ' + promptControls;
  var request;
  var requestBody;
  var chunks;
  var reconstructed;
  var noticeIndex;
  var styles;
  var i;

  pebble.emit('ready');
  flushManualSends(pebble);
  pebble.emit('appmessage', { payload: { RequestId: 7, RequestText: prompt } });
  assert.equal(FakeXMLHttpRequest.instances.length, 1, 'live request uses fake XHR');
  request = FakeXMLHttpRequest.last();
  requestBody = JSON.parse(request.body);
  assert.ok(collectStringValues(requestBody.input).indexOf(promptControls) !== -1, 'input prompt control markers reach model request');
  flushManualSends(pebble);

  request.respond(200, {
    output_text: answer,
    output: [{ type: 'reasoning', summary: [{ text: thinking }] }]
  });
  flushManualSends(pebble);

  chunks = pebble.messages.filter(function(message) {
    return message.ResponseChunk !== undefined;
  }).map(function(message) {
    return message.ResponseChunk;
  });
  reconstructed = chunks.join('');
  assert.ok(chunks.length > 1, 'response is delivered in chunks');
  chunks.forEach(function(chunk) {
    assert.ok(Buffer.byteLength(chunk, 'utf8') <= 400, 'chunk stays within AppMessage byte limit');
    assert.equal(hasUnpairedSurrogate(chunk), false, 'chunk contains no unpaired surrogate');
    assert.equal(/[\ud800-\udbff]$/.test(chunk), false, 'chunk does not end with high surrogate');
    assert.equal(/^[\udc00-\udfff]/.test(chunk), false, 'chunk does not start with low surrogate');
  });
  assert.ok(reconstructed.length <= 2400, 'FontSize 28 response respects character budget');
  assert.ok(reconstructed.indexOf('\n\n[Truncated]') !== -1, 'truncation notice is present');
  assert.equal(/[\u0003\u0004]/.test(reconstructed), false, 'raw prompt markers do not leak into display output');
  assert.ok(reconstructed.indexOf('\u0001') !== -1 && reconstructed.indexOf('\u0002') !== -1, 'formatted bold markers remain');
  assert.equal(reconstructed.indexOf('\u0005'), -1, 'oversized answer omits reasoning instead of opening small-text style');
  assert.equal(reconstructed.indexOf('\u0006'), -1, 'oversized answer omits reasoning style closer');
  assert.equal(reconstructed.indexOf('Thinking:\n'), -1, 'oversized answer omits reasoning section');
  assert.ok(pebble.messages.some(function(message) {
    return message.ResponseDone === 1 && Number(message.RequestId) === 7;
  }), 'formatted response transfer completes');

  noticeIndex = reconstructed.indexOf('\n\n[Truncated]');
  styles = { bold: false, small: false, prompt: false };
  for (i = 0; i < noticeIndex; i += 1) {
    if (reconstructed.charAt(i) === '\u0001') {
      styles.bold = true;
    } else if (reconstructed.charAt(i) === '\u0002') {
      styles.bold = false;
    } else if (reconstructed.charAt(i) === '\u0003') {
      styles.prompt = true;
    } else if (reconstructed.charAt(i) === '\u0004') {
      styles.prompt = false;
    } else if (reconstructed.charAt(i) === '\u0005') {
      styles.small = true;
    } else if (reconstructed.charAt(i) === '\u0006') {
      styles.small = false;
    }
  }
  assert.deepEqual(styles, { bold: false, small: false, prompt: false }, 'truncation notice follows all style closers');
  assert.equal(reconstructed.substring(noticeIndex), '\n\n[Truncated]', 'truncation notice remains plain text at response end');
});

test('28pt display preserves concise answer when long reasoning exceeds character budget', function() {
  var endpoint = 'https://offline.invalid/v1/responses';
  var thinking = 'analysis ' + new Array(601).join('reasoning detail ');
  var answer = '**Remember the milk.**';
  var harness = createBundleHarness({
    llm_thing_settings: JSON.stringify({
      Endpoint: endpoint,
      ApiKey: 'offline-key',
      Model: 'offline-model',
      MaxToolCalls: 0,
      ShowThinking: true,
      FontSize: 28
    })
  }, true);
  var pebble = harness.pebble;
  var request;
  var chunks;
  var reconstructed;
  var noticeIndex;
  var state = { bold: false, prompt: false, small: false };
  var i;
  var ch;

  pebble.emit('ready');
  flushManualSends(pebble);
  pebble.emit('appmessage', { payload: { RequestId: 8, RequestText: 'question' } });
  request = FakeXMLHttpRequest.last();
  request.respond(200, {
    output_text: answer,
    output: [{ type: 'reasoning', summary: [{ text: thinking }] }]
  });
  flushManualSends(pebble);

  chunks = pebble.messages.filter(function(message) {
    return message.ResponseChunk !== undefined;
  }).map(function(message) {
    return message.ResponseChunk;
  });
  reconstructed = chunks.join('');
  assert.ok(chunks.length > 1, 'response is delivered in chunks');
  chunks.forEach(function(chunk) {
    assert.ok(Buffer.byteLength(chunk, 'utf8') <= 400, 'chunk stays within AppMessage byte limit');
    assert.equal(hasUnpairedSurrogate(chunk), false, 'chunk contains no unpaired surrogate');
  });
  assert.ok(reconstructed.length <= 2400, 'FontSize 28 response respects character budget');
  assert.ok(reconstructed.indexOf('Remember the milk.') !== -1,
    'concise answer is preserved when reasoning alone exceeds the display budget');
  assert.ok(reconstructed.indexOf('\u0001') !== -1 && reconstructed.indexOf('\u0002') !== -1,
    'answer bold markers remain');
  assert.ok(reconstructed.indexOf('\u0005') !== -1 && reconstructed.indexOf('\u0006') !== -1,
    'thinking style markers remain balanced when answer and trimmed reasoning both fit');
  assert.ok(reconstructed.indexOf('\u0005') < reconstructed.indexOf('\u0006'),
    'thinking style opens before it closes');
  noticeIndex = reconstructed.indexOf('\n\n[Truncated]');
  assert.ok(noticeIndex !== -1, 'long reasoning is truncated');
  for (i = 0; i < noticeIndex; i += 1) {
    ch = reconstructed.charAt(i);
    if (ch === '\u0001') {
      state.bold = true;
    } else if (ch === '\u0002') {
      state.bold = false;
    } else if (ch === '\u0003') {
      state.prompt = true;
    } else if (ch === '\u0004') {
      state.prompt = false;
    } else if (ch === '\u0005') {
      state.small = true;
    } else if (ch === '\u0006') {
      state.small = false;
    }
  }
  assert.deepEqual(state, { bold: false, prompt: false, small: false },
    'truncation notice follows all style closers');
  assert.equal(reconstructed.substring(noticeIndex), '\n\n[Truncated]',
    'truncation notice remains plain text at response end');
  assert.ok(pebble.messages.some(function(message) {
    return message.ResponseDone === 1 && Number(message.RequestId) === 8;
  }), 'formatted response transfer completes');
});
