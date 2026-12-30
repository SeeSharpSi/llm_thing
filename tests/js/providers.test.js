'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var providers = require('../../src/pkjs/providers');

test('ensureProviders migrates legacy main and audio settings into saved providers', function() {
  var settings = {
    Endpoint: 'https://main.invalid/v1',
    ApiKey: 'main-key',
    Model: 'main-model',
    ProviderHeadersJson: JSON.stringify({ origin: 'https://main.invalid', rows: [{ name: 'X-Main', value: 'one' }] }),
    AudioEndpoint: 'https://audio.invalid/v1',
    AudioApiKey: 'audio-key',
    AudioModel: 'lfm3-audio-2b',
    AudioHeadersJson: JSON.stringify({ origin: 'https://audio.invalid', rows: [{ name: 'X-Audio', value: 'two' }] }),
    ProvidersJson: '[]'
  };

  providers.ensureProviders(settings);
  var list = providers.parseList(settings.ProvidersJson);
  assert.equal(list.length, 2);
  assert.equal(list[0].endpoint, 'https://main.invalid/v1');
  assert.equal(list[0].name, 'main.invalid');
  assert.equal(list[0].apiKey, 'main-key');
  assert.deepEqual(list[0].models, ['main-model']);
  assert.deepEqual(list[0].headers, [{ name: 'X-Main', value: 'one' }]);
  assert.equal(list[1].endpoint, 'https://audio.invalid/v1');
  assert.equal(list[1].name, 'audio.invalid');
  assert.equal(list[1].apiKey, 'audio-key');
  assert.deepEqual(list[1].models, ['lfm3-audio-2b']);
  assert.equal(settings.MainProviderId, list[0].id);
  assert.equal(settings.AudioProviderId, list[1].id);
});

test('ensureProviders reuses an identical main provider for audio', function() {
  var settings = {
    Endpoint: 'https://same.invalid/v1',
    ApiKey: 'same-key',
    Model: 'text-model',
    ProviderHeadersJson: '[]',
    AudioEndpoint: 'https://same.invalid/v1',
    AudioApiKey: 'same-key',
    AudioModel: 'audio-model',
    AudioHeadersJson: '[]',
    ProvidersJson: '[]'
  };

  providers.ensureProviders(settings);
  var list = providers.parseList(settings.ProvidersJson);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].models, ['text-model', 'audio-model']);
  assert.equal(settings.MainProviderId, settings.AudioProviderId);
});

test('applySelections resolves each role independently and clears audio when none selected', function() {
  var settings = {
    ProvidersJson: JSON.stringify([
      { id: 'main', name: 'Main', endpoint: 'https://main.invalid/v1', apiKey: 'main-key',
        headers: [{ name: 'X-Main', value: 'one' }], models: ['text'] },
      { id: 'voice', name: 'Voice', endpoint: 'https://voice.invalid/v1', apiKey: 'voice-key',
        headers: [{ name: 'X-Voice', value: 'two' }], models: ['lfm3-audio-2b'] },
      { id: 'transcribe', name: 'Transcribe', endpoint: 'https://asr.invalid/v1', apiKey: 'asr-key',
        headers: [{ name: 'X-ASR', value: 'three' }], models: ['cohere-transcribe'] },
      { id: 'tts', name: 'TTS', endpoint: 'https://tts.invalid/v1', apiKey: 'tts-key',
        headers: [{ name: 'X-TTS', value: 'four' }], models: ['tts-model'] }
    ]),
    MainProviderId: 'main',
    AudioProviderId: 'voice',
    TranscriptionProviderId: 'transcribe',
    TtsProviderId: 'tts',
    Model: 'text',
    AudioModel: 'lfm3-audio-2b',
    TranscriptionModel: 'cohere-transcribe',
    TtsModel: 'tts-model',
    Endpoint: '',
    ApiKey: '',
    ProviderHeadersJson: '[]',
    AudioEndpoint: '',
    AudioApiKey: '',
    AudioHeadersJson: '[]'
  };

  providers.applySelections(settings);
  assert.equal(settings.Endpoint, 'https://main.invalid/v1');
  assert.equal(settings.ApiKey, 'main-key');
  assert.deepEqual(JSON.parse(settings.ProviderHeadersJson), {
    origin: 'https://main.invalid', rows: [{ name: 'X-Main', value: 'one' }]
  });
  assert.equal(settings.AudioEndpoint, 'https://voice.invalid/v1');
  assert.equal(settings.AudioApiKey, 'voice-key');
  assert.deepEqual(JSON.parse(settings.AudioHeadersJson), {
    origin: 'https://voice.invalid', rows: [{ name: 'X-Voice', value: 'two' }]
  });
  assert.equal(settings.Model, 'text');
  assert.equal(settings.AudioModel, 'lfm3-audio-2b');
  assert.equal(settings.TranscriptionEndpoint, 'https://asr.invalid/v1');
  assert.equal(settings.TranscriptionApiKey, 'asr-key');
  assert.deepEqual(JSON.parse(settings.TranscriptionHeadersJson), {
    origin: 'https://asr.invalid', rows: [{ name: 'X-ASR', value: 'three' }]
  });
  assert.equal(settings.TranscriptionModel, 'cohere-transcribe');
  assert.equal(settings.TtsEndpoint, 'https://tts.invalid/v1');
  assert.equal(settings.TtsApiKey, 'tts-key');
  assert.deepEqual(JSON.parse(settings.TtsHeadersJson), {
    origin: 'https://tts.invalid', rows: [{ name: 'X-TTS', value: 'four' }]
  });
  assert.equal(settings.TtsModel, 'tts-model');

  settings.AudioProviderId = '';
  settings.TranscriptionProviderId = '';
  settings.TtsProviderId = '';
  providers.applySelections(settings);
  assert.equal(settings.AudioEndpoint, '');
  assert.equal(settings.AudioApiKey, '');
  assert.equal(settings.AudioHeadersJson, '[]');
  assert.equal(settings.TranscriptionEndpoint, '');
  assert.equal(settings.TranscriptionApiKey, '');
  assert.equal(settings.TranscriptionHeadersJson, '[]');
  assert.equal(settings.TtsEndpoint, '');
  assert.equal(settings.TtsApiKey, '');
  assert.equal(settings.TtsHeadersJson, '[]');
});

test('serializeList escapes inline-script special characters and parses back', function() {
  var list = [{ id: 'p1', name: "A $' provider </script>", endpoint: 'https://example.test/v1', apiKey: 'key$&', headers: [], models: [] }];
  var encoded = providers.serializeList(list);
  assert.ok(encoded.indexOf('$') === -1);
  assert.ok(encoded.indexOf('<') === -1);
  var parsed = providers.parseList(encoded);
  assert.equal(parsed[0].name, "A $' provider </script>");
  assert.equal(parsed[0].apiKey, 'key$&');
});

test('parseList normalizes malformed provider entries and gives unique ids', function() {
  var list = providers.parseList(JSON.stringify([
    { id: 'same', name: 'One', endpoint: ' https://one.invalid/v1 ', apiKey: ' one ', headers: [{ name: ' X-A ', value: ' v ' }], models: ['a', 'a', ' b '] },
    { id: 'same', name: '', endpoint: 'https://two.invalid/v1', models: 'bad' },
    null
  ]));
  assert.equal(list.length, 3);
  assert.equal(list[0].endpoint, 'https://one.invalid/v1');
  assert.equal(list[0].apiKey, 'one');
  assert.deepEqual(list[0].headers, [{ name: 'X-A', value: 'v' }]);
  assert.deepEqual(list[0].models, ['a', 'b']);
  assert.notEqual(list[0].id, list[1].id);
  assert.equal(list[1].name, 'Provider 2');
  assert.deepEqual(list[1].models, []);
  assert.equal(providers.parseList('{bad').length, 0);
});
