'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('node:fs');
var path = require('node:path');
var createFakePebble = require('./helpers/fake_pebble');
var load = require('./helpers/load_with_stubs');

var root = path.resolve(__dirname, '../..');
var watchPath = path.join(root, 'src/pkjs/watch');
var packageJson = require('../../package.json');
var config = require('../../src/pkjs/config');
var settings = require('../../src/pkjs/settings');

function configItems(items, result) {
  result = result || [];
  (items || []).forEach(function(item) {
    if (item.messageKey) {
      result.push(item);
    }
    if (item.items) {
      configItems(item.items, result);
    }
  });
  return result;
}

function allConfigItems(items, result) {
  result = result || [];
  (items || []).forEach(function(item) {
    result.push(item);
    if (item.items) {
      allConfigItems(item.items, result);
    }
  });
  return result;
}

test.afterEach(function() {
  delete global.Pebble;
  load.clearModule(watchPath);
});

test('configuration keys are unique and declared in manifest', function() {
  var manifestKeys = packageJson.pebble.messageKeys;
  var configured = configItems(config);
  var configuredKeys = configured.map(function(item) { return item.messageKey; });

  assert.equal(new Set(manifestKeys).size, manifestKeys.length);
  assert.equal(new Set(configuredKeys).size, configuredKeys.length);
  configuredKeys.forEach(function(key) {
    assert.ok(manifestKeys.indexOf(key) !== -1, key + ' missing from package.json');
  });
});

test('configuration defaults normalize to runtime defaults', function() {
  var values = {};
  configItems(config).forEach(function(item) {
    values[item.messageKey] = item.defaultValue;
  });

  var normalized = settings.extend(settings.DEFAULT_SETTINGS, values);
  Object.keys(settings.DEFAULT_SETTINGS).forEach(function(key) {
    assert.deepEqual(normalized[key], settings.DEFAULT_SETTINGS[key], key + ' default differs');
  });

  var apiModeItem = configItems(config).filter(function(item) {
    return item.messageKey === 'ApiMode';
  })[0];
  assert.equal(apiModeItem.defaultValue, settings.DEFAULT_SETTINGS.ApiMode);
  assert.deepEqual(apiModeItem.options.map(function(option) { return option.value; }), Object.keys(settings.API_MODES));
});

test('MCP discovery timeout UI matches phone-side default and bounds', function() {
  var item = configItems(config).filter(function(configItem) {
    return configItem.messageKey === 'McpDiscoveryTimeoutMs';
  })[0];

  assert.ok(item);
  assert.equal(item.label, 'MCP Discovery Timeout (ms)');
  assert.equal(item.defaultValue, 3000);
  assert.equal(item.attributes.type, 'number');
  assert.equal(item.attributes.min, 1000);
  assert.equal(item.attributes.max, 30000);
  assert.equal(settings.DEFAULT_SETTINGS.McpDiscoveryTimeoutMs, 3000);
  assert.equal(settings.extend(settings.DEFAULT_SETTINGS, { McpDiscoveryTimeoutMs: 999 }).McpDiscoveryTimeoutMs, 1000);
  assert.equal(settings.extend(settings.DEFAULT_SETTINGS, { McpDiscoveryTimeoutMs: 30001 }).McpDiscoveryTimeoutMs, 30000);
});

test('configuration uses saved providers with provider and model selectors', function() {
  var providersItem = configItems(config).filter(function(item) { return item.messageKey === 'ProvidersJson'; })[0];
  var mainItem = configItems(config).filter(function(item) { return item.messageKey === 'MainProviderId'; })[0];
  var audioItem = configItems(config).filter(function(item) { return item.messageKey === 'AudioProviderId'; })[0];
  var modelItem = configItems(config).filter(function(item) { return item.messageKey === 'Model'; })[0];
  var audioModelItem = configItems(config).filter(function(item) { return item.messageKey === 'AudioModel'; })[0];
  var transcriptionItem = configItems(config).filter(function(item) { return item.messageKey === 'TranscriptionProviderId'; })[0];
  var transcriptionToggle = configItems(config).filter(function(item) { return item.messageKey === 'CustomTranscription'; })[0];
  var transcriptionModelItem = configItems(config).filter(function(item) { return item.messageKey === 'TranscriptionModel'; })[0];
  var ttsItem = configItems(config).filter(function(item) { return item.messageKey === 'TtsProviderId'; })[0];
  var ttsToggle = configItems(config).filter(function(item) { return item.messageKey === 'CustomTts'; })[0];
  var ttsModelItem = configItems(config).filter(function(item) { return item.messageKey === 'TtsModel'; })[0];
  var ttsPromptItem = configItems(config).filter(function(item) { return item.messageKey === 'TtsPrompt'; })[0];

  assert.equal(providersItem.type, 'providers_manager');
  assert.equal(providersItem.defaultValue, settings.DEFAULT_SETTINGS.ProvidersJson);
  assert.equal(mainItem.type, 'model_choice');
  assert.equal(mainItem.providersKey, 'ProvidersJson');
  assert.equal(mainItem.modelKey, 'Model');
  assert.equal(mainItem.defaultValue, settings.DEFAULT_SETTINGS.MainProviderId);
  assert.equal(audioItem.type, 'provider_choice');
  assert.equal(audioItem.modelKey, 'AudioModel');
  assert.equal(audioItem.allowNone, true);
  assert.equal(audioItem.defaultValue, settings.DEFAULT_SETTINGS.AudioProviderId);
  assert.equal(transcriptionItem.type, audioItem.type);
  assert.equal(transcriptionItem.providersKey, 'ProvidersJson');
  assert.equal(transcriptionItem.modelKey, 'TranscriptionModel');
  assert.equal(transcriptionItem.allowNone, true);
  assert.equal(transcriptionItem.defaultValue, settings.DEFAULT_SETTINGS.TranscriptionProviderId);
  assert.equal(transcriptionToggle.type, 'toggle');
  assert.equal(transcriptionToggle.defaultValue, false);
  assert.equal(ttsItem.type, audioItem.type);
  assert.equal(ttsItem.providersKey, 'ProvidersJson');
  assert.equal(ttsItem.modelKey, 'TtsModel');
  assert.equal(ttsItem.allowNone, true);
  assert.equal(ttsItem.defaultValue, settings.DEFAULT_SETTINGS.TtsProviderId);
  assert.equal(ttsToggle.type, 'toggle');
  assert.equal(ttsToggle.defaultValue, false);
  assert.equal(ttsPromptItem.type, 'input');
  assert.equal(ttsPromptItem.defaultValue, '');
  assert.equal(modelItem.type, 'input');
  assert.equal(modelItem.attributes.type, 'hidden');
  assert.equal(modelItem.defaultValue, settings.DEFAULT_SETTINGS.Model);
  assert.equal(audioModelItem.type, 'input');
  assert.equal(audioModelItem.attributes.type, 'hidden');
  assert.equal(audioModelItem.defaultValue, settings.DEFAULT_SETTINGS.AudioModel);
  assert.equal(transcriptionModelItem.type, 'input');
  assert.equal(transcriptionModelItem.attributes.type, 'hidden');
  assert.equal(transcriptionModelItem.defaultValue, settings.DEFAULT_SETTINGS.TranscriptionModel);
  assert.equal(ttsModelItem.type, 'input');
  assert.equal(ttsModelItem.attributes.type, 'hidden');
  assert.equal(ttsModelItem.defaultValue, settings.DEFAULT_SETTINGS.TtsModel);
});

test('transient ConfigAction replaces the persistent DeleteAllPastChats control', function() {
  var manifestKeys = packageJson.pebble.messageKeys;
  var configured = configItems(config);
  var configuredKeys = configured.map(function(item) { return item.messageKey; });
  var actionItems = configured.filter(function(item) { return item.messageKey === 'ConfigAction'; });
  var allItems = allConfigItems(config);
  var deleteButtons = allItems.filter(function(item) {
    return item.type === 'button' && item.id === 'DeleteAllPastChats';
  });

  assert.ok(manifestKeys.indexOf('ConfigAction') !== -1, 'ConfigAction missing from package.json');
  assert.equal(actionItems.length, 1);
  assert.equal(actionItems[0].attributes.type, 'hidden');
  assert.equal(actionItems[0].defaultValue, '');

  assert.equal(manifestKeys.indexOf('DeleteAllPastChats'), -1);
  configured.forEach(function(item) {
    assert.notEqual(item.messageKey, 'DeleteAllPastChats');
    assert.ok(!('messageKey' in item && item.defaultValue === '0' && item.attributes && item.attributes.type === 'hidden'),
      'legacy hidden DeleteAllPastChats control remains');
  });
  assert.equal(deleteButtons.length, 1);
  assert.equal(deleteButtons[0].messageKey, undefined);

  assert.equal(settings.DEFAULT_SETTINGS.DeleteAllPastChats, undefined);
  assert.equal(settings.DEFAULT_SETTINGS.ConfigAction, undefined);
});

test('watch settings sync excludes phone-only settings and secrets', function() {
  global.Pebble = createFakePebble();
  var watch = require(watchPath);

  watch.syncWatchSettings(settings.DEFAULT_SETTINGS);

  assert.deepEqual(Object.keys(global.Pebble.messages[0]).sort(), [
    'AudioMode', 'ConfirmPlayback', 'CustomTranscription', 'BackgroundColor', 'BoldTextColor', 'BuzzStrength', 'FontSize',
    'PlaybackVolume', 'PreserveChats', 'PromptBackgroundColor', 'ScrollLines',
    'ShowInputContextSize', 'ShowOutputContextSize', 'SpeakerFeedbackEnabled', 'StartDictationQuickLaunch',
    'TextColor', 'TouchScrollEnabled'
  ].sort());
  assert.equal(global.Pebble.messages[0].SpeakerFeedbackEnabled, 0);
  assert.equal(global.Pebble.messages[0].PlaybackVolume, 45);
  assert.equal(global.Pebble.messages[0].ApiKey, undefined);
  assert.equal(global.Pebble.messages[0].AudioApiKey, undefined);
  assert.equal(global.Pebble.messages[0].AudioMode, 0);
  assert.equal(global.Pebble.messages[0].CustomTranscription, 0);
  assert.equal(global.Pebble.messages[0].ConfirmPlayback, 0);
  assert.equal(global.Pebble.messages[0].McpServersJson, undefined);
  assert.equal(global.Pebble.messages[0].McpDiscoveryTimeoutMs, undefined);
  assert.equal(global.Pebble.messages[0].PluginSourcesJson, undefined);
  assert.equal(global.Pebble.messages[0].PluginActionsJson, undefined);
  assert.equal(global.Pebble.messages[0].DeleteAllPastChats, undefined);
  assert.equal(global.Pebble.messages[0].ConfigAction, undefined);
});

test('Speaker Volume setting offers stepped levels around the medium default', function() {
  var volumeItem = configItems(config).filter(function(item) {
    return item.messageKey === 'PlaybackVolume';
  })[0];
  var experimental = config.filter(function(item) {
    return item.type === 'section' && item.items.some(function(sectionItem) {
      return sectionItem.type === 'heading' && sectionItem.defaultValue === 'Experimental';
    });
  })[0];
  var audioSectionItems = experimental.items.slice(
    experimental.items.findIndex(function(item) {
      return item.type === 'heading' && item.defaultValue === 'Audio';
    }) + 1,
    experimental.items.findIndex(function(item) {
      return item.type === 'heading' && item.defaultValue === 'Transcription';
    })
  );

  assert.ok(volumeItem);
  assert.ok(audioSectionItems.indexOf(volumeItem) !== -1);
  assert.equal(volumeItem.type, 'select');
  assert.equal(volumeItem.label, 'Speaker Volume');
  assert.equal(volumeItem.defaultValue, '45');
  assert.deepEqual(volumeItem.options.map(function(option) { return option.value; }),
    settings.PLAYBACK_VOLUMES.map(String));
  assert.equal(settings.DEFAULT_SETTINGS.PlaybackVolume, 45);
  assert.ok(packageJson.pebble.messageKeys.indexOf('PlaybackVolume') !== -1);
});

test('Response Sound is a default-off Watch Display toggle with a declared key', function() {
  var configured = configItems(config);
  var soundToggle = configured.filter(function(item) {
    return item.messageKey === 'SpeakerFeedbackEnabled';
  })[0];
  var watchDisplay = config.filter(function(item) {
    return item.type === 'section' && item.items.some(function(sectionItem) {
      return sectionItem.type === 'heading' && sectionItem.defaultValue === 'Watch Display';
    });
  })[0];

  assert.ok(soundToggle);
  assert.ok(watchDisplay.items.indexOf(soundToggle) !== -1);
  assert.equal(soundToggle.type, 'toggle');
  assert.equal(soundToggle.label, 'Response Sound');
  assert.equal(soundToggle.defaultValue, false);
  assert.ok(packageJson.pebble.messageKeys.indexOf('SpeakerFeedbackEnabled') !== -1);
});

test('Health Info setting and watch protocol are declared consistently', function() {
  var healthItem = configItems(config).filter(function(item) {
    return item.messageKey === 'HealthToolEnabled';
  })[0];
  var keys = packageJson.pebble.messageKeys;

  assert.equal(healthItem.label, 'Health Info');
  assert.equal(healthItem.defaultValue, false);
  assert.ok(packageJson.pebble.capabilities.indexOf('health') !== -1);
  ['HealthQueryMask', 'HealthAverageScope', 'HealthSessionOffset'].forEach(function(key) {
    assert.ok(keys.indexOf(key) !== -1, key + ' missing from package.json');
  });
  assert.equal(keys.indexOf('HealthIncludeHeartRate'), -1);
});

test('Sleep Tool setting is declared as a default-off built-in toggle', function() {
  var sleepItem = configItems(config).filter(function(item) {
    return item.messageKey === 'SleepToolEnabled';
  })[0];

  assert.ok(sleepItem);
  assert.equal(sleepItem.type, 'toggle');
  assert.equal(sleepItem.label, 'Sleep Tool');
  assert.equal(sleepItem.defaultValue, false);
});

test('Pebble Memory is disabled by default and follows plugin sources and actions', function() {
  var configured = configItems(config);
  var toggle = configured.filter(function(item) {
    return item.messageKey === 'PebbleMemoryToolEnabled';
  })[0];
  var mcpSection = config.filter(function(item) {
    return item.type === 'section' && item.items.some(function(sectionItem) {
      return sectionItem.messageKey === 'McpServersJson';
    });
  })[0];

  assert.equal(toggle.label, 'Pebble Memory');
  assert.equal(toggle.defaultValue, false);
  assert.ok(mcpSection);
  assert.deepEqual(mcpSection.items.map(function(item) { return item.messageKey; }), [
    'McpServersJson',
    'McpDiscoveryTimeoutMs',
    'PluginSourcesJson',
    'PluginActionsJson',
    'MemoriesJson'
  ]);
  assert.equal(mcpSection.items[1].type, 'input');
  assert.equal(mcpSection.items[2].type, 'plugin_sources');
  assert.equal(mcpSection.items[3].type, 'plugin_actions');
  assert.equal(mcpSection.items[4].type, 'memory_manager');
  assert.equal(config[config.length - 1].type, 'submit');
});

test('experimental section is last before submit', function() {
  var experimental = config.filter(function(item) {
    return item.type === 'section' && item.items.some(function(sectionItem) {
      return sectionItem.type === 'heading' && sectionItem.defaultValue === 'Experimental';
    });
  })[0];

  assert.ok(experimental);
  assert.equal(config.indexOf(experimental), config.length - 2);
  assert.equal(config[config.length - 1].type, 'submit');
});

test('settings backup section sits before the final MCP and memory section without a message key', function() {
  var backupSection = config.filter(function(item) {
    return item.type === 'section' && item.items.some(function(sectionItem) {
      return sectionItem.type === 'heading' && sectionItem.defaultValue === 'Settings Backup';
    });
  })[0];
  var backupItem;
  var mcpSection = config.filter(function(item) {
    return item.type === 'section' && item.items.some(function(sectionItem) {
      return sectionItem.messageKey === 'McpServersJson';
    });
  })[0];

  assert.ok(backupSection);
  assert.ok(mcpSection);
  assert.equal(config.indexOf(backupSection), config.indexOf(mcpSection) - 1);
  assert.deepEqual(backupSection.items.map(function(item) { return item.type; }), ['heading', 'settings_io']);
  backupItem = backupSection.items[1];
  assert.equal(backupItem.id, 'SettingsIo');
  assert.equal(backupItem.defaultValue, '');
  assert.ok(!('messageKey' in backupItem));
  assert.equal(backupSection.items[0].messageKey, undefined);
  assert.deepEqual(mcpSection.items.map(function(item) { return item.messageKey; }), [
    'McpServersJson',
    'McpDiscoveryTimeoutMs',
    'PluginSourcesJson',
    'PluginActionsJson',
    'MemoriesJson'
  ]);
});

test('Plugin Sources is default-off metadata selection with phone-only persistence', function() {
  var item = configItems(config).filter(function(configItem) { return configItem.messageKey === 'PluginSourcesJson'; })[0];
  assert.ok(item);
  assert.equal(item.type, 'plugin_sources');
  assert.equal(item.defaultValue, '[]');
  assert.equal(settings.DEFAULT_SETTINGS.PluginSourcesJson, '[]');
  assert.ok(packageJson.pebble.messageKeys.indexOf('PluginSourcesJson') !== -1);
});

test('Plugin Actions is independent and default-off with phone-only persistence', function() {
  var item = configItems(config).filter(function(configItem) { return configItem.messageKey === 'PluginActionsJson'; })[0];
  assert.ok(item);
  assert.equal(item.type, 'plugin_actions');
  assert.equal(item.defaultValue, '[]');
  assert.equal(settings.DEFAULT_SETTINGS.PluginActionsJson, '[]');
  assert.ok(packageJson.pebble.messageKeys.indexOf('PluginActionsJson') !== -1);
});

test('plugin approval protocol keys stay ordered without adding approval settings', function() {
  var keys = packageJson.pebble.messageKeys;
  var pluginActionsIndex = keys.indexOf('PluginActionsJson');
  var approvalStart = keys.indexOf('ApprovalRequest');
  var approvalKeys = [
    'PluginActionsJson',
    'ApprovalRequest',
    'ApprovalId',
    'ApprovalTitle',
    'ApprovalDetail',
    'ApprovalDecision',
    'ApprovalCancel'
  ];

  assert.ok(pluginActionsIndex !== -1);
  assert.ok(approvalStart > pluginActionsIndex);
  assert.deepEqual(keys.slice(approvalStart, approvalStart + approvalKeys.length - 1), approvalKeys.slice(1));
  assert.equal(settings.DEFAULT_SETTINGS.PluginSourcesJson, '[]');
  assert.equal(settings.DEFAULT_SETTINGS.PluginActionsJson, '[]');
  approvalKeys.slice(1).forEach(function(key) {
    assert.equal(Object.prototype.hasOwnProperty.call(settings.DEFAULT_SETTINGS, key), false, key + ' must not be a setting');
  });
});

test('generated message-key artifacts are internally consistent', function() {
  var expected = packageJson.pebble.messageKeys.slice().sort();
  var appInfo = JSON.parse(fs.readFileSync(path.join(root, 'build/appinfo.json'), 'utf8'));
  var jsKeys = JSON.parse(fs.readFileSync(path.join(root, 'build/js/message_keys.json'), 'utf8'));
  var header = fs.readFileSync(path.join(root, 'build/include/message_keys.auto.h'), 'utf8');
  var headerKeys = [];
  var match;
  var pattern = /MESSAGE_KEY_([A-Za-z0-9_]+)/g;

  while ((match = pattern.exec(header)) !== null) {
    headerKeys.push(match[1]);
  }

  var generatedKeys = Object.keys(jsKeys).sort();
  var cSource = fs.readFileSync(path.join(root, 'src/c/llm_thing2.c'), 'utf8');
  var referencedCKeys = [];
  var referencePattern = /MESSAGE_KEY_([A-Za-z0-9_]+)/g;

  while ((match = referencePattern.exec(cSource)) !== null) {
    if (referencedCKeys.indexOf(match[1]) === -1) {
      referencedCKeys.push(match[1]);
    }
  }

  assert.deepEqual(Object.keys(appInfo.appKeys).sort(), expected);
  assert.deepEqual(headerKeys.sort(), generatedKeys);
  assert.deepEqual(generatedKeys, expected);
  generatedKeys.forEach(function(key) {
    assert.ok(expected.indexOf(key) !== -1, key + ' generated but undeclared');
  });
  referencedCKeys.forEach(function(key) {
    assert.ok(generatedKeys.indexOf(key) !== -1, key + ' used by C but not generated');
  });
});

test('watch text protocol marker constants match C renderer', function() {
  var watchSource = fs.readFileSync(path.join(root, 'src/pkjs/watch.js'), 'utf8');
  var cSource = fs.readFileSync(path.join(root, 'src/c/llm_thing2.c'), 'utf8');
  var pairs = [
    ['WATCH_BOLD_ON', 'TEXT_BOLD_ON', '0001', '01'],
    ['WATCH_BOLD_OFF', 'TEXT_BOLD_OFF', '0002', '02'],
    ['WATCH_PROMPT_ON', 'TEXT_PROMPT_ON', '0003', '03'],
    ['WATCH_PROMPT_OFF', 'TEXT_PROMPT_OFF', '0004', '04'],
    ['WATCH_SMALL_ON', 'TEXT_SMALL_ON', '0005', '05'],
    ['WATCH_SMALL_OFF', 'TEXT_SMALL_OFF', '0006', '06']
  ];

  pairs.forEach(function(pair) {
    assert.match(watchSource, new RegExp(pair[0] + " = '\\\\u" + pair[2] + "'"));
    assert.match(cSource, new RegExp(pair[1] + " '\\\\x" + pair[3] + "'"));
  });
});
