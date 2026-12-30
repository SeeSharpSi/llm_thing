'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var vm = require('node:vm');
var drafts = require('../../src/pkjs/config_drafts');
var providers = require('../../src/pkjs/providers');

function fixture() {
  var mainHeaders = JSON.stringify({
    origin: 'https://main.example',
    rows: [{ name: 'X-Main', value: 'main-header-secret' }]
  });
  var audioHeaders = JSON.stringify({
    origin: 'https://voice.example',
    rows: [{ name: 'X-Audio', value: 'audio-header-secret' }]
  });
  var providerList = [
    {
      id: 'main',
      name: 'Main',
      endpoint: 'https://main.example/v1',
      apiKey: 'main-key-secret',
      headers: [{ name: 'X-Main', value: 'main-header-secret' }],
      models: ['model-one']
    },
    {
      id: 'voice',
      name: 'Voice',
      endpoint: 'https://voice.example/v1',
      apiKey: 'audio-key-secret',
      headers: [{ name: 'X-Audio', value: 'audio-header-secret' }],
      models: ['model-audio']
    },
    {
      id: 'blank',
      name: 'Blank',
      endpoint: 'https://blank.example/v1',
      apiKey: '',
      headers: [{ name: 'X-Blank', value: '' }],
      models: []
    }
  ];
  var mcpServers = [
    {
      enabled: true,
      label: 'Home',
      url: 'https://mcp.example/mcp',
      description: 'Main server',
      allowedTools: 'search',
      readOnlyTools: 'lookup',
      maxToolCalls: '2',
      authorization: 'mcp-auth-secret',
      headers: [
        { name: 'X-Mcp', value: 'mcp-header-secret' },
        { name: 'X-Empty', value: '' }
      ]
    },
    {
      enabled: false,
      label: 'Label only',
      url: '',
      description: '',
      allowedTools: '',
      readOnlyTools: '',
      maxToolCalls: '',
      authorization: '',
      headers: [{ name: 'X-None', value: '' }]
    }
  ];

  return {
    Endpoint: 'https://main.example/v1',
    ApiKey: 'main-key-secret',
    ProviderHeadersJson: mainHeaders,
    AudioEndpoint: 'https://voice.example/v1',
    AudioApiKey: 'audio-key-secret',
    AudioHeadersJson: audioHeaders,
    TranscriptionEndpoint: '',
    TranscriptionApiKey: '',
    TranscriptionHeadersJson: '[]',
    TtsEndpoint: '',
    TtsApiKey: '',
    TtsHeadersJson: '[]',
    MainProviderId: 'main',
    AudioProviderId: 'voice',
    TranscriptionProviderId: '',
    TtsProviderId: '',
    Model: 'model-one',
    ProvidersJson: JSON.stringify(providerList),
    McpServersJson: JSON.stringify(mcpServers),
    PluginSourcesJson: JSON.stringify([{ plugin: 'u1', category: 'calendar', item: 'today' }]),
    PluginActionsJson: JSON.stringify([{ plugin: 'u1', action: 'set_on' }]),
    SystemPrompt: 'Be brief.',
    FontSize: 18,
    ShowThinking: false,
    TextColor: 0,
    MaxOutputTokens: 0,
    PlaybackVolume: 45,
    MemoriesJson: JSON.stringify([{ id: 'm1', text: 'memory-secret' }])
  };
}

function parseProviders(settingsValue) {
  return JSON.parse(settingsValue.ProvidersJson);
}

function parseServers(settingsValue) {
  return JSON.parse(settingsValue.McpServersJson);
}

function changedError(fn, pattern) {
  assert.throws(fn, function(error) {
    assert.equal(typeof error.publicMessage, 'string');
    assert.ok(error.publicMessage.length > 0);
    assert.match(error.publicMessage, pattern || /changed|endpoint|origin|credential/i);
    assert.equal(error.message, error.publicMessage);
    return true;
  });
}

test('redact returns a flat safe draft with string JSON fields and credential markers', function() {
  var current = fixture();
  var before = JSON.stringify(current);
  var draft = drafts.redact(current);
  var text = JSON.stringify(draft);
  var providerList;
  var servers;

  assert.equal(JSON.stringify(current), before);
  ['main-key-secret', 'main-header-secret', 'audio-key-secret', 'audio-header-secret',
    'mcp-auth-secret', 'mcp-header-secret', 'memory-secret'].forEach(function(secret) {
    assert.equal(text.indexOf(secret), -1, secret + ' leaked');
  });
  ['ApiKey', 'AudioApiKey', 'TranscriptionApiKey', 'TtsApiKey', 'ProviderHeadersJson',
    'AudioHeadersJson', 'TranscriptionHeadersJson', 'TtsHeadersJson', 'MemoriesJson',
    'ConfigAction', 'ModelListJson'].forEach(function(key) {
    assert.equal(Object.prototype.hasOwnProperty.call(draft, key), false, key + ' should not be in draft');
  });

  assert.equal(typeof draft.ProvidersJson, 'string');
  assert.equal(typeof draft.McpServersJson, 'string');
  assert.equal(typeof draft.PluginSourcesJson, 'string');
  assert.equal(typeof draft.PluginActionsJson, 'string');
  assert.equal(draft.FontSize, 18);
  assert.equal(draft.Endpoint, 'https://main.example/v1');

  providerList = parseProviders(draft);
  assert.equal(providerList[0].apiKey, '');
  assert.equal(providerList[0].hasApiKey, true);
  assert.deepEqual(providerList[0].headers, [{ name: 'X-Main', value: '', hasValue: true }]);
  assert.deepEqual(providerList[1].headers, [{ name: 'X-Audio', value: '', hasValue: true }]);
  assert.equal(providerList[2].apiKey, '');
  assert.equal(Object.prototype.hasOwnProperty.call(providerList[2], 'hasApiKey'), false);
  assert.deepEqual(providerList[2].headers, [{ name: 'X-Blank', value: '' }]);

  servers = parseServers(draft);
  assert.equal(servers[0].authorization, '');
  assert.equal(servers[0].hasAuthorization, true);
  assert.deepEqual(servers[0].headers, [
    { name: 'X-Mcp', value: '', hasValue: true },
    { name: 'X-Empty', value: '' }
  ]);
  assert.equal(servers[1].authorization, '');
  assert.equal(Object.prototype.hasOwnProperty.call(servers[1], 'hasAuthorization'), false);
  assert.deepEqual(servers[1].headers, [{ name: 'X-None', value: '' }]);
});

test('redact tolerates malformed JSON fields and rejects non-object input', function() {
  var draft = drafts.redact({
    ProvidersJson: '{bad',
    McpServersJson: '{bad',
    PluginSourcesJson: []
  });

  assert.equal(draft.ProvidersJson, '[]');
  assert.equal(draft.McpServersJson, '[]');
  assert.equal(draft.PluginSourcesJson, '[]');
  [null, undefined, [], 'x', 42].forEach(function(value) {
    assert.throws(function() { drafts.redact(value); }, function(error) {
      assert.equal(typeof error.publicMessage, 'string');
      return true;
    });
  });
});

test('restore round trips unchanged draft credentials without exposing markers', function() {
  var current = fixture();
  var draft = drafts.redact(current);
  var restored = drafts.restore(draft, current);
  var restoredProviders = parseProviders(restored);
  var restoredServers = parseServers(restored);
  var text = restored.ProvidersJson + restored.McpServersJson;

  assert.equal(restoredProviders[0].apiKey, 'main-key-secret');
  assert.equal(restoredProviders[0].headers[0].value, 'main-header-secret');
  assert.equal(restoredProviders[1].apiKey, 'audio-key-secret');
  assert.equal(restoredProviders[1].headers[0].value, 'audio-header-secret');
  assert.equal(restoredProviders[2].apiKey, '');
  assert.equal(restoredServers[0].authorization, 'mcp-auth-secret');
  assert.equal(restoredServers[0].headers[0].value, 'mcp-header-secret');
  assert.equal(restoredServers[0].headers[1].value, '');
  assert.equal(restoredServers[1].authorization, '');
  assert.equal(text.indexOf('hasApiKey'), -1);
  assert.equal(text.indexOf('hasValue'), -1);
  assert.equal(text.indexOf('hasAuthorization'), -1);
  assert.equal(restored.ApiKey, 'main-key-secret');
  assert.equal(restored.AudioApiKey, 'audio-key-secret');
  assert.equal(restored.FontSize, 18);
  assert.equal(restored.Endpoint, 'https://main.example/v1');
});

test('restore applies edited non-secret values and memories', function() {
  var current = fixture();
  var draft = drafts.redact(current);
  var restored;

  draft.FontSize = 24;
  draft.ShowThinking = true;
  draft.SystemPrompt = 'Changed prompt.';
  draft.PluginSourcesJson = '[]';
  draft.MemoriesJson = '[{"id":"m2","text":"edited"}]';
  restored = drafts.restore(draft, current);

  assert.equal(restored.FontSize, 24);
  assert.equal(restored.ShowThinking, true);
  assert.equal(restored.SystemPrompt, 'Changed prompt.');
  assert.equal(restored.PluginSourcesJson, '[]');
  assert.equal(restored.MemoriesJson, '[{"id":"m2","text":"edited"}]');
});

test('restore rejects changed provider endpoints when a stored credential marker remains', function() {
  var current = fixture();
  var draft = drafts.redact(current);
  var list = parseProviders(draft);

  list[0].endpoint = 'https://other.example/v1';
  draft.ProvidersJson = JSON.stringify(list);
  changedError(function() { drafts.restore(draft, current); }, /endpoint|origin/i);
  changedError(function() { drafts.restoreProvider(list[0], current); }, /endpoint|origin/i);

  list[0].endpoint = 'https://main.example/v2';
  draft.ProvidersJson = JSON.stringify(list);
  assert.equal(parseProviders(drafts.restore(draft, current))[0].apiKey, 'main-key-secret',
    'same origin is unchanged scope');
});

test('restore rejects changed provider identity when markers remain', function() {
  var current = fixture();
  var draft = drafts.redact(current);
  var list = parseProviders(draft);

  list[0].id = 'different-id';
  draft.ProvidersJson = JSON.stringify(list);
  changedError(function() { drafts.restore(draft, current); }, /provider/i);
});

test('restore does not move stored headers to renamed header names', function() {
  var current = fixture();
  var draft = drafts.redact(current);
  var list = parseProviders(draft);
  var restored;

  list[0].headers[0].name = 'X-Renamed';
  draft.ProvidersJson = JSON.stringify(list);
  restored = parseProviders(drafts.restore(draft, current));
  assert.deepEqual(restored[0].headers, [{ name: 'X-Renamed', value: '' }]);
});

test('restore accepts replacement or clears when endpoint markers are absent', function() {
  var current = fixture();
  var draft = drafts.redact(current);
  var list = parseProviders(draft);
  var restored;

  list[0].endpoint = 'https://other.example/v1';
  list[0].apiKey = 'replacement-key';
  list[0].headers = [{ name: 'X-Main', value: 'replacement-header' }];
  draft.ProvidersJson = JSON.stringify(list);
  restored = parseProviders(drafts.restore(draft, current));
  assert.equal(restored[0].apiKey, 'replacement-key');
  assert.equal(restored[0].headers[0].value, 'replacement-header');

  draft = drafts.redact(current);
  list = parseProviders(draft);
  list[0].endpoint = 'https://other.example/v1';
  delete list[0].hasApiKey;
  list[0].apiKey = '';
  list[0].headers = [{ name: 'X-Main', value: '' }];
  draft.ProvidersJson = JSON.stringify(list);
  restored = drafts.restore(draft, current);
  assert.equal(parseProviders(restored)[0].apiKey, '');
  assert.equal(parseProviders(restored)[0].headers[0].value, '');
});

test('provider marker with false value clears the stored secret', function() {
  var current = fixture();
  var draft = drafts.redact(current);
  var list = parseProviders(draft);

  list[0].hasApiKey = false;
  list[0].headers[0].hasValue = false;
  draft.ProvidersJson = JSON.stringify(list);
  assert.equal(parseProviders(drafts.restore(draft, current))[0].apiKey, '');
  assert.equal(parseProviders(drafts.restore(draft, current))[0].headers[0].value, '');
});

test('changed provider endpoint clears legacy flat credentials when no marker remains', function() {
  var current = fixture();
  var draft = drafts.redact(current);
  var list = parseProviders(draft);
  var restored;

  list[0].endpoint = 'https://other.example/v1';
  delete list[0].hasApiKey;
  list[0].headers = [{ name: 'X-Main', value: '' }];
  draft.ProvidersJson = JSON.stringify(list);
  draft.Endpoint = 'https://other.example/v1';
  restored = drafts.restore(draft, current);
  assert.equal(restored.ApiKey, '');
  assert.equal(restored.ProviderHeadersJson, '[]');
});

test('restore rejects changed MCP URLs with credential markers and supports replacement or clear', function() {
  var current = fixture();
  var draft = drafts.redact(current);
  var servers = parseServers(draft);
  var restored;

  servers[0].url = 'https://evil.example/mcp';
  draft.McpServersJson = JSON.stringify(servers);
  changedError(function() { drafts.restore(draft, current); }, /URL/i);
  changedError(function() { drafts.restoreServer(servers[0], current); }, /URL/i);

  servers = parseServers(draft);
  servers[0].url = 'https://evil.example/mcp';
  servers[0].authorization = 'new-auth';
  servers[0].headers = [{ name: 'X-Mcp', value: 'new-header' }];
  draft.McpServersJson = JSON.stringify(servers);
  restored = parseServers(drafts.restore(draft, current));
  assert.equal(restored[0].authorization, 'new-auth');
  assert.equal(restored[0].headers[0].value, 'new-header');

  draft = drafts.redact(current);
  servers = parseServers(draft);
  servers[0].url = 'https://evil.example/mcp';
  delete servers[0].hasAuthorization;
  servers[0].authorization = '';
  servers[0].headers = [{ name: 'X-Mcp', value: '' }];
  draft.McpServersJson = JSON.stringify(servers);
  restored = parseServers(drafts.restore(draft, current));
  assert.equal(restored[0].authorization, '');
  assert.equal(restored[0].headers[0].value, '');
});

test('restoreServer matches by URL or empty-URL label and compares headers case-insensitively', function() {
  var current = fixture();
  var draft = drafts.redact(current);
  var servers = parseServers(draft);
  var restoredServer;

  servers[0].label = 'Renamed';
  servers[0].headers[0].name = 'x-mcp';
  restoredServer = drafts.restoreServer(servers[0], current);
  assert.equal(restoredServer.authorization, 'mcp-auth-secret');
  assert.equal(restoredServer.headers[0].name, 'x-mcp');
  assert.equal(restoredServer.headers[0].value, 'mcp-header-secret');

  servers = parseServers(draft);
  servers[1].label = 'LABEL ONLY';
  restoredServer = drafts.restoreServer(servers[1], current);
  assert.equal(restoredServer.label, 'LABEL ONLY');

  servers[1].label = 'Changed label';
  restoredServer = drafts.restoreServer(servers[1], current);
  assert.equal(restoredServer.authorization, '');
  assert.equal(restoredServer.label, 'Changed label');
});

test('restoreServer does not move stored headers to renamed header names', function() {
  var current = fixture();
  var draft = drafts.redact(current);
  var servers = parseServers(draft);
  var restoredServer;

  servers[0].headers = [{ name: 'X-Other', value: '', hasValue: true }];
  restoredServer = drafts.restoreServer(servers[0], current);
  assert.deepEqual(restoredServer.headers, [{ name: 'X-Other', value: '' }]);
});

test('restore validates malformed drafts and JSON fields with safe public errors', function() {
  var current = fixture();
  var draft = drafts.redact(current);

  [null, undefined, [], 'x'].forEach(function(value) {
    assert.throws(function() { drafts.restore(value, current); }, function(error) {
      assert.equal(typeof error.publicMessage, 'string');
      return true;
    });
    assert.throws(function() { drafts.restore(draft, value); }, function(error) {
      assert.equal(typeof error.publicMessage, 'string');
      return true;
    });
  });
  draft.ProvidersJson = '{bad';
  changedError(function() { drafts.restore(draft, current); }, /provider/i);
  draft = drafts.redact(current);
  draft.McpServersJson = '{bad';
  changedError(function() { drafts.restore(draft, current); }, /MCP/i);
  draft = drafts.redact(current);
  draft.FontSize = { value: 24 };
  changedError(function() { drafts.restore(draft, current); }, /setting/i);
});

test('restore ignores unknown and prototype-polluting keys', function() {
  var current = fixture();
  var draft = drafts.redact(current);
  var evil = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"Unknown":"x","FontSize":24}');

  Object.keys(evil).forEach(function(key) {
    Object.defineProperty(draft, key, {
      value: evil[key],
      enumerable: true,
      configurable: true,
      writable: true
    });
  });
  var restored = drafts.restore(draft, current);
  assert.equal(restored.FontSize, 24);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(restored, 'Unknown'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(restored, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(restored, 'constructor'), false);
});

test('exportBackup keeps the compatibility envelope and excludes secrets, providers, and memory', function() {
  var current = fixture();
  var draft = drafts.redact(current);
  var backup;
  var text;
  var servers;

  draft.FontSize = 28;
  backup = drafts.exportBackup(draft);
  text = JSON.stringify(backup);
  assert.equal(backup.app, 'llm_thing');
  assert.equal(backup.version, 1);
  assert.equal(typeof backup.settings, 'object');
  assert.equal(backup.settings.FontSize, 28);
  assert.equal(backup.settings.Endpoint, 'https://main.example/v1');
  assert.equal(typeof backup.settings.McpServersJson, 'string');
  assert.equal(typeof backup.settings.PluginSourcesJson, 'string');

  ['main-key-secret', 'main-header-secret', 'audio-key-secret', 'audio-header-secret',
    'mcp-auth-secret', 'mcp-header-secret', 'memory-secret'].forEach(function(secret) {
    assert.equal(text.indexOf(secret), -1, secret + ' leaked');
  });
  ['ApiKey', 'AudioApiKey', 'TranscriptionApiKey', 'TtsApiKey', 'ProviderHeadersJson',
    'AudioHeadersJson', 'TranscriptionHeadersJson', 'TtsHeadersJson', 'ProvidersJson',
    'MemoriesJson', 'ConfigAction', 'ModelListJson'].forEach(function(key) {
    assert.equal(Object.prototype.hasOwnProperty.call(backup.settings, key), false, key);
  });

  servers = JSON.parse(backup.settings.McpServersJson);
  assert.equal(servers[0].authorization, '');
  assert.equal(servers[0].headers[0].value, '');
  assert.equal(text.indexOf('hasAuthorization'), -1);
  assert.equal(text.indexOf('hasValue'), -1);
  assert.equal(text.indexOf('hasApiKey'), -1);
});

test('exportBackup turns malformed MCP JSON into an empty array and ignores arbitrary keys', function() {
  var backup = drafts.exportBackup(JSON.parse(
    '{"__proto__":{"polluted":true},"Unknown":"x","FontSize":24,"McpServersJson":"{bad"}'
  ));
  assert.equal(backup.settings.McpServersJson, '[]');
  assert.equal(backup.settings.FontSize, 24);
  assert.equal(backup.settings.Unknown, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(backup.settings, '__proto__'), false);
  [null, [], 'x'].forEach(function(value) {
    assert.throws(function() { drafts.exportBackup(value); }, function(error) {
      assert.equal(typeof error.publicMessage, 'string');
      return true;
    });
  });
});

test('importBackup preserves draft providers and memories while applying supported values', function() {
  var draft = drafts.redact(fixture());
  var providersJson = draft.ProvidersJson;
  var memories = draft.MemoriesJson;
  var backup = {
    app: 'llm_thing',
    version: 1,
    settings: {
      FontSize: '24',
      ShowThinking: 'true',
      TextColor: '123456',
      MaxOutputTokens: '512',
      SystemPrompt: 'Imported prompt',
      ApiKey: 'imported-secret',
      ProvidersJson: '[]',
      MemoriesJson: '[]',
      ConfigAction: 'delete_saved_chats',
      UnknownSetting: 'ignored'
    }
  };
  var imported;
  var text;

  imported = drafts.importBackup(backup, draft);
  text = JSON.stringify(imported);
  assert.equal(imported.ProvidersJson, providersJson);
  assert.equal(imported.MemoriesJson, memories);
  assert.equal(imported.FontSize, '24');
  assert.equal(imported.ShowThinking, true);
  assert.equal(imported.TextColor, 123456);
  assert.equal(imported.MaxOutputTokens, 512);
  assert.equal(imported.SystemPrompt, 'Imported prompt');
  assert.equal(imported.UnknownSetting, undefined);
  assert.equal(text.indexOf('imported-secret'), -1);
  assert.notEqual(imported, draft);
  assert.equal(draft.FontSize, 18);
});

test('importBackup accepts plain objects, value wrappers, settings wrappers, and version strings', function() {
  var draft = drafts.redact(fixture());
  var imported;

  assert.equal(drafts.importBackup({ FontSize: '24' }, draft).FontSize, '24');
  assert.equal(drafts.importBackup({ value: JSON.stringify({ FontSize: '24' }) }, draft).FontSize, '24');
  assert.equal(drafts.importBackup({
    app: 'llm_thing', version: '1', settings: { value: JSON.stringify({ FontSize: '24' }) }
  }, draft).FontSize, '24');
  assert.equal(drafts.importBackup(JSON.stringify({
    app: 'llm_thing', version: 1, settings: { FontSize: '24' }
  }), draft).FontSize, '24');
  imported = drafts.importBackup({ ShowThinking: 0 }, draft);
  assert.equal(imported.ShowThinking, false);
});

test('importBackup validates values like the legacy import instead of corrupting the draft', function() {
  var draft = drafts.redact(fixture());
  var imported = drafts.importBackup({
    settings: {
      FontSize: '30',
      ShowThinking: 'yes',
      TextColor: 16777216,
      MaxOutputTokens: 'not-a-number',
      ApiMode: 'bogus',
      ReasoningEffort: 'bogus',
      ShowInputContextSize: '1',
      PluginSourcesJson: { not: 'a string' }
    }
  }, draft);

  assert.equal(imported.FontSize, 18);
  assert.equal(imported.ShowThinking, false);
  assert.equal(imported.TextColor, 0);
  assert.equal(imported.MaxOutputTokens, 0);
  assert.equal(imported.ApiMode, undefined);
  assert.equal(imported.ShowInputContextSize, true);
  assert.equal(imported.PluginSourcesJson, draft.PluginSourcesJson);
});

test('importBackup rejects malformed envelopes and oversized or cyclic input with safe errors', function() {
  var draft = drafts.redact(fixture());
  var cyclic = {};
  cyclic.self = cyclic;

  changedError(function() { drafts.importBackup('', draft); }, /Paste settings JSON/);
  changedError(function() { drafts.importBackup('{bad', draft); }, /Invalid JSON/);
  changedError(function() { drafts.importBackup('[]', draft); }, /must be an object/);
  changedError(function() { drafts.importBackup(null, draft); }, /must be an object/);
  changedError(function() { drafts.importBackup(42, draft); }, /must be an object/);
  changedError(function() { drafts.importBackup('"text"', draft); }, /must be an object/);
  changedError(function() { drafts.importBackup({ value: 'not json' }, draft); }, /Invalid JSON in value/);
  changedError(function() { drafts.importBackup({ app: 'other', version: 1, settings: {} }, draft); }, /different app/);
  changedError(function() { drafts.importBackup({ app: 'llm_thing', version: 2, settings: {} }, draft); }, /Unsupported settings version/);
  changedError(function() { drafts.importBackup({ app: 'llm_thing', version: 1, settings: [] }, draft); }, /settings object/);
  changedError(function() { drafts.importBackup({ app: 'llm_thing' }, draft); }, /missing a settings object/);
  changedError(function() { drafts.importBackup(cyclic, draft); }, /Invalid JSON/);
  changedError(function() { drafts.importBackup({ Endpoint: 'x'.repeat(512 * 1024) }, draft); }, /too large/);
  changedError(function() { drafts.importBackup({}, []); }, /settings draft/i);
});

test('importBackup preserves existing MCP credentials by matching URL and header name markers', function() {
  var current = fixture();
  var draft = drafts.redact(current);
  var exported = drafts.exportBackup(draft);
  var imported = drafts.importBackup(exported, draft);
  var servers = parseServers(imported);

  assert.equal(servers[0].authorization, '');
  assert.equal(servers[0].hasAuthorization, true);
  assert.deepEqual(servers[0].headers[0], { name: 'X-Mcp', value: '', hasValue: true });
  assert.equal(servers[1].headers[0].hasValue, undefined);

  var restored = parseServers(drafts.restore(imported, current));
  assert.equal(restored[0].authorization, 'mcp-auth-secret');
  assert.equal(restored[0].headers[0].value, 'mcp-header-secret');
  assert.equal(restored[1].authorization, '');
});

test('importBackup does not carry stored markers to changed MCP URLs and honors replacement values', function() {
  var current = fixture();
  var draft = drafts.redact(current);
  var imported;

  imported = drafts.importBackup({
    settings: {
      McpServersJson: JSON.stringify([{
        label: 'Home',
        url: 'https://other.example/mcp',
        authorization: '',
        headers: [{ name: 'X-Mcp', value: '' }]
      }])
    }
  }, draft);
  assert.equal(parseServers(imported)[0].hasAuthorization, undefined);
  assert.equal(parseServers(imported)[0].headers[0].hasValue, undefined);

  imported = drafts.importBackup({
    settings: {
      McpServersJson: JSON.stringify([{
        label: 'Home',
        url: 'https://other.example/mcp',
        authorization: 'replacement-auth',
        headers: [{ name: 'X-Mcp', value: 'replacement-header' }]
      }])
    }
  }, draft);
  assert.equal(parseServers(imported)[0].authorization, 'replacement-auth');
  assert.equal(parseServers(imported)[0].headers[0].value, 'replacement-header');
  assert.equal(parseServers(imported)[0].hasAuthorization, undefined);

  imported = drafts.importBackup({ settings: { McpServersJson: '[]' } }, draft);
  assert.equal(imported.McpServersJson, '[]');

  imported = drafts.importBackup({ settings: { McpServersJson: '{bad' } }, draft);
  assert.equal(imported.McpServersJson, draft.McpServersJson);
});

test('importBackup does not mutate its backup object and ignores prototype keys', function() {
  var current = fixture();
  var draft = drafts.redact(current);
  var backup = JSON.parse('{"settings":{"FontSize":"24","__proto__":{"polluted":true},"constructor":"x"}}');
  var before = JSON.stringify(backup);
  var imported = drafts.importBackup(backup, draft);

  assert.equal(JSON.stringify(backup), before);
  assert.equal(imported.FontSize, '24');
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(imported, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(imported, 'constructor'), false);
});

test('redact and restore use escaped provider JSON strings', function() {
  var current = fixture();
  var list = parseProviders(current);

  list[0].name = 'A $provider </script>';
  current.ProvidersJson = providers.serializeList(list);
  var draft = drafts.redact(current);
  assert.equal(draft.ProvidersJson.indexOf('<'), -1);
  assert.equal(draft.ProvidersJson.indexOf('$'), -1);
  var restored = drafts.restore(draft, current);
  assert.equal(parseProviders(restored)[0].name, 'A $provider </script>');
  assert.equal(parseProviders(restored)[0].apiKey, 'main-key-secret');
});

test('plain JSON objects from another realm are accepted while class instances are rejected', function() {
  var current = fixture();
  var draft = drafts.redact(current);
  var crossPlain = vm.runInNewContext('({ Endpoint: "https://cross.example/v1", FontSize: 24 })');
  var crossBackup = vm.runInNewContext('({ app: "llm_thing", version: 1, settings: { FontSize: "24" } })');
  var CrossThing = vm.runInNewContext('(class Thing { constructor() { this.FontSize = 24; } })');
  function LocalThing() { this.FontSize = 24; }

  assert.equal(drafts.redact(crossPlain).FontSize, 24);
  assert.equal(drafts.exportBackup(crossPlain).settings.FontSize, 24);
  assert.equal(drafts.importBackup(crossBackup, draft).FontSize, '24');
  assert.equal(drafts.restore(crossPlain, current).FontSize, 24);

  [new CrossThing(), new LocalThing()].forEach(function(instance) {
    assert.throws(function() { drafts.redact(instance); }, function(error) {
      assert.equal(error.publicMessage, 'Invalid settings.');
      return true;
    });
    assert.throws(function() { drafts.restore(instance, current); }, function(error) {
      assert.equal(error.publicMessage, 'Invalid settings draft.');
      return true;
    });
    assert.throws(function() { drafts.exportBackup(instance); }, function(error) {
      assert.equal(error.publicMessage, 'Invalid settings draft.');
      return true;
    });
    assert.throws(function() { drafts.importBackup(instance, draft); }, function(error) {
      assert.equal(typeof error.publicMessage, 'string');
      return true;
    });
  });
});

test('numeric MCP maxToolCalls values including zero survive redaction, restore, and backups', function() {
  var current = fixture();
  var draft;
  var servers;
  var restored;
  var backup;
  var backupServers;
  var imported;
  var importedServers;

  current.McpServersJson = JSON.stringify([
    {
      enabled: true, label: 'NumericZero', url: 'https://numeric.example/mcp',
      maxToolCalls: 0, authorization: 'numeric-auth',
      headers: [{ name: 'X-Numeric', value: 'numeric-header' }]
    },
    {
      enabled: 1, label: 'NumericPositive', url: 'https://positive.example/mcp',
      maxToolCalls: 5, authorization: 'positive-auth', headers: []
    },
    {
      enabled: false, label: 'StringZero', url: 'https://string.example/mcp',
      maxToolCalls: '0', authorization: 'string-auth', headers: []
    }
  ]);
  draft = drafts.redact(current);
  servers = parseServers(draft);
  assert.equal(servers[0].maxToolCalls, 0);
  assert.equal(servers[1].maxToolCalls, 5);
  assert.equal(servers[2].maxToolCalls, '0');
  assert.equal(drafts.restoreServer(servers[0], current).maxToolCalls, 0);
  assert.equal(drafts.restoreServer(servers[1], current).maxToolCalls, 5);
  assert.equal(drafts.restoreServer(servers[2], current).maxToolCalls, '0');

  restored = parseServers(drafts.restore(draft, current));
  assert.equal(restored[0].maxToolCalls, 0);
  assert.equal(restored[1].maxToolCalls, 5);
  assert.equal(restored[2].maxToolCalls, '0');
  assert.equal(restored[0].authorization, 'numeric-auth');

  backup = drafts.exportBackup(draft);
  backupServers = JSON.parse(backup.settings.McpServersJson);
  assert.equal(backupServers[0].maxToolCalls, 0);
  assert.equal(backupServers[1].maxToolCalls, 5);
  assert.equal(backupServers[2].maxToolCalls, '0');

  imported = drafts.importBackup(backup, draft);
  importedServers = parseServers(imported);
  assert.equal(importedServers[0].maxToolCalls, 0);
  assert.equal(importedServers[1].maxToolCalls, 5);
  assert.equal(importedServers[2].maxToolCalls, '0');
  importedServers = parseServers(drafts.restore(imported, current));
  assert.equal(importedServers[0].maxToolCalls, 0);
  assert.equal(importedServers[0].authorization, 'numeric-auth');
  assert.equal(importedServers[1].authorization, 'positive-auth');
});

function markerlessDuplicateServers(servers) {
  return servers.map(function(server) {
    var copy = Object.assign({}, server);
    delete copy.hasAuthorization;
    copy.headers = (copy.headers || []).map(function(header) {
      var row = Object.assign({}, header);
      delete row.hasValue;
      return row;
    });
    return copy;
  });
}

test('duplicated MCP URLs keep credentials with their labels and ambiguous markers fail closed', function() {
  var current = fixture();
  var draft;
  var servers;
  var restored;
  var imported;
  var ambiguousBackup;

  current.McpServersJson = JSON.stringify([
    {
      enabled: true, label: 'Alpha', url: 'https://shared.example/mcp',
      authorization: 'alpha-auth', headers: [{ name: 'X-Alpha', value: 'alpha-header' }]
    },
    {
      enabled: true, label: 'Beta', url: 'https://shared.example/mcp',
      authorization: 'beta-auth', headers: [{ name: 'X-Beta', value: 'beta-header' }]
    }
  ]);
  draft = drafts.redact(current);
  servers = parseServers(draft);
  assert.equal(servers[0].hasAuthorization, true);
  assert.equal(servers[1].hasAuthorization, true);

  restored = parseServers(drafts.restore(draft, current));
  assert.equal(restored[0].label, 'Alpha');
  assert.equal(restored[0].authorization, 'alpha-auth');
  assert.equal(restored[0].headers[0].value, 'alpha-header');
  assert.equal(restored[1].label, 'Beta');
  assert.equal(restored[1].authorization, 'beta-auth');
  assert.equal(restored[1].headers[0].value, 'beta-header');

  imported = drafts.importBackup(drafts.exportBackup(draft), draft);
  assert.equal(parseServers(imported)[0].hasAuthorization, true);
  assert.equal(parseServers(imported)[1].hasAuthorization, true);
  restored = parseServers(drafts.restore(imported, current));
  assert.equal(restored[0].authorization, 'alpha-auth');
  assert.equal(restored[1].authorization, 'beta-auth');
  assert.equal(restored[0].headers[0].value, 'alpha-header');
  assert.equal(restored[1].headers[0].value, 'beta-header');

  current.McpServersJson = JSON.stringify([
    {
      enabled: true, label: 'Twin', url: 'https://twin.example/mcp',
      authorization: 'twin-one', headers: [{ name: 'X-Twin', value: 'twin-header-one' }]
    },
    {
      enabled: true, label: 'Twin', url: 'https://twin.example/mcp',
      authorization: 'twin-two', headers: [{ name: 'X-Twin', value: 'twin-header-two' }]
    }
  ]);
  draft = drafts.redact(current);
  servers = parseServers(draft);
  assert.throws(function() { drafts.restore(draft, current); }, function(error) {
    assert.match(error.publicMessage, /ambiguous|multiple/i);
    assert.equal(error.message.indexOf('twin-one'), -1);
    return true;
  });
  assert.throws(function() { drafts.restoreServer(servers[0], current); }, function(error) {
    assert.match(error.publicMessage, /ambiguous|multiple/i);
    assert.equal(error.message.indexOf('twin-one'), -1);
    return true;
  });
  assert.throws(function() { drafts.importBackup(drafts.exportBackup(draft), draft); }, function(error) {
    assert.match(error.publicMessage, /ambiguous|multiple/i);
    assert.equal(error.message.indexOf('twin-one'), -1);
    return true;
  });

  servers = markerlessDuplicateServers(servers);
  draft.McpServersJson = JSON.stringify(servers);
  restored = parseServers(drafts.restore(draft, current));
  assert.equal(restored[0].authorization, '');
  assert.equal(restored[0].headers[0].value, '');
  assert.equal(restored[1].authorization, '');
  assert.equal(restored[1].headers[0].value, '');
  ambiguousBackup = drafts.exportBackup(draft);
  assert.doesNotThrow(function() {
    drafts.importBackup(ambiguousBackup, draft);
  });
});
