var providers = require('./providers');

var SETTINGS_KEY = 'llm_thing_settings';
var DEFAULT_MAX_TOOL_CALLS = 4;
var DEFAULT_REQUEST_TIMEOUT_MS = 60000;
var DEFAULT_MCP_DISCOVERY_TIMEOUT_MS = 3000;
var DEFAULT_PLAYBACK_VOLUME = 45;
var PLAYBACK_VOLUMES = [15, 30, 45, 60, 75, 90, 100];
var MAX_CHAT_HISTORY_MESSAGES = 16;
var MAX_CHAT_HISTORY_MESSAGE_CHARS = 3000;
var MAX_CHAT_HISTORY_TOTAL_CHARS = 12000;
var MAX_RETRY_AFTER_MS = 5000;
var MAX_SOURCES_URLS = 5;
var API_MODES = { 'auto': 'auto', 'responses': 'responses', 'chat-completions': 'chat-completions', 'messages': 'messages' };
var REASONING_EFFORTS = { '': '', 'none': 'none', 'minimal': 'minimal', 'low': 'low', 'medium': 'medium', 'high': 'high' };

var DEFAULT_SETTINGS = {
  Endpoint: 'https://opencode.ai/zen/go/v1',
  ApiKey: '',
  ProviderHeadersJson: '[]',
  ProvidersJson: '[]',
  MainProviderId: '',
  AudioProviderId: '',
  AudioHeadersJson: '[]',
  Model: 'gpt-4.1-mini',
  RequestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
  McpDiscoveryTimeoutMs: DEFAULT_MCP_DISCOVERY_TIMEOUT_MS,
  SystemPrompt: 'You are a helpful assistant. Keep answers concise for a watch screen. The current date-time is $DATETIME.',
  PerformanceDiagnostics: false,
  CodeMode: false,
  AudioMode: false,
  CustomTranscription: false,
  CustomTts: false,
  AudioEndpoint: '',
  AudioApiKey: '',
  AudioModel: '',
  TranscriptionProviderId: '',
  TranscriptionModel: '',
  TranscriptionEndpoint: '',
  TranscriptionApiKey: '',
  TranscriptionHeadersJson: '[]',
  TtsProviderId: '',
  TtsModel: '',
  TtsEndpoint: '',
  TtsApiKey: '',
  TtsHeadersJson: '[]',
  TtsPrompt: '',
  SpokenReplies: false,
  AudioVoice: '',
  ConfirmPlayback: false,
  PlaybackVolume: DEFAULT_PLAYBACK_VOLUME,
  StreamResponses: false,
  ShowThinking: false,
  ShowInputContextSize: false,
  ShowOutputContextSize: false,
  PreserveChats: false,
  WebSearchEnabled: false,
  GeolocationToolEnabled: false,
  TimelineToolEnabled: false,
  HealthToolEnabled: false,
  SleepToolEnabled: false,
  PebbleMemoryToolEnabled: false,
  MaxToolCalls: DEFAULT_MAX_TOOL_CALLS,
  ApiMode: 'auto',
  MaxOutputTokens: 0,
  ReasoningEffort: '',
  FontSize: 18,
  BuzzStrength: 1,
  SpeakerFeedbackEnabled: false,
  ScrollLines: 3,
  TouchScrollEnabled: true,
  StartDictationQuickLaunch: false,
  TextColor: 0x000000,
  BackgroundColor: 0xFFFFFF,
  PromptBackgroundColor: 0xAAAAAA,
  BoldTextColor: 0x000000,
  McpServersJson: '[]',
  PluginSourcesJson: '[]',
  PluginActionsJson: '[]'
};

var diagnostics = false;

function logDebug(message) {
  if (diagnostics) { console.log('[llm_thing] ' + message); }
}

function clampNumber(value, min, max, fallback) {
  var number = parseInt(value, 10);

  if (isNaN(number)) {
    return fallback;
  }

  if (number < min) {
    return min;
  }

  if (number > max) {
    return max;
  }

  return number;
}

function minNumber(value, min, fallback) {
  var number = parseInt(value, 10);

  if (isNaN(number)) {
    return fallback;
  }

  if (number < min) {
    return min;
  }

  return number;
}

function normalizeMcpDiscoveryTimeoutMs(value) {
  return clampNumber(value, 1000, 30000, DEFAULT_MCP_DISCOVERY_TIMEOUT_MS);
}

function normalizePlaybackVolume(value) {
  var number = parseInt(value, 10);
  return PLAYBACK_VOLUMES.indexOf(number) !== -1 ? number : DEFAULT_PLAYBACK_VOLUME;
}

function extend(base, extra) {
  var result = {};
  var key;
  var value;

  for (key in base) {
    if (base.hasOwnProperty(key)) {
      result[key] = base[key];
    }
  }

  if (extra) {
    for (key in extra) {
      if (extra.hasOwnProperty(key) && extra[key] !== undefined && extra[key] !== null) {
        value = extra[key];
        if (typeof value === 'object' && value.hasOwnProperty('value')) {
          value = value.value;
        }
        if (value !== '[object Object]') {
          result[key] = value;
        }
      }
    }
  }

  result.PerformanceDiagnostics = result.PerformanceDiagnostics === true || result.PerformanceDiagnostics === 1 || result.PerformanceDiagnostics === '1';
  result.CodeMode = result.CodeMode === true || result.CodeMode === 1 || result.CodeMode === '1';
  ['AudioMode', 'SpokenReplies', 'ConfirmPlayback', 'CustomTranscription', 'CustomTts'].forEach(function(key) {
    result[key] = result[key] === true || result[key] === 1 || result[key] === '1';
  });
  if (result.AudioMode) {
    result.CustomTranscription = false;
    result.CustomTts = false;
  } else {
    result.SpokenReplies = false;
  }
  result.StreamResponses = result.StreamResponses === true || result.StreamResponses === 1 || result.StreamResponses === '1';
  result.ShowThinking = result.ShowThinking === true || result.ShowThinking === 1 || result.ShowThinking === '1';
  result.ShowInputContextSize = result.ShowInputContextSize === true || result.ShowInputContextSize === 1 || result.ShowInputContextSize === '1';
  result.ShowOutputContextSize = result.ShowOutputContextSize === true || result.ShowOutputContextSize === 1 || result.ShowOutputContextSize === '1';
  result.PreserveChats = result.PreserveChats === true || result.PreserveChats === 1 || result.PreserveChats === '1';
  result.WebSearchEnabled = result.WebSearchEnabled === true || result.WebSearchEnabled === 1 || result.WebSearchEnabled === '1';
  result.GeolocationToolEnabled = result.GeolocationToolEnabled === true || result.GeolocationToolEnabled === 1 || result.GeolocationToolEnabled === '1';
  result.TimelineToolEnabled = result.TimelineToolEnabled === true || result.TimelineToolEnabled === 1 || result.TimelineToolEnabled === '1';
  result.HealthToolEnabled = result.HealthToolEnabled === true || result.HealthToolEnabled === 1 || result.HealthToolEnabled === '1';
  result.SleepToolEnabled = result.SleepToolEnabled === true || result.SleepToolEnabled === 1 || result.SleepToolEnabled === '1';
  result.PebbleMemoryToolEnabled = result.PebbleMemoryToolEnabled === true || result.PebbleMemoryToolEnabled === 1 || result.PebbleMemoryToolEnabled === '1';
  result.StartDictationQuickLaunch = result.StartDictationQuickLaunch === true || result.StartDictationQuickLaunch === 1 || result.StartDictationQuickLaunch === '1';
  result.SpeakerFeedbackEnabled = result.SpeakerFeedbackEnabled === true || result.SpeakerFeedbackEnabled === 1 || result.SpeakerFeedbackEnabled === '1';
  result.TouchScrollEnabled = result.TouchScrollEnabled === true || result.TouchScrollEnabled === 1 || result.TouchScrollEnabled === '1';
  result.ProvidersJson = providers.normalizeJson(result.ProvidersJson);
  result.MainProviderId = typeof result.MainProviderId === 'string' ? result.MainProviderId : '';
  result.AudioProviderId = typeof result.AudioProviderId === 'string' ? result.AudioProviderId : '';
  result.TranscriptionProviderId = typeof result.TranscriptionProviderId === 'string' ? result.TranscriptionProviderId : '';
  result.TranscriptionModel = typeof result.TranscriptionModel === 'string' ? result.TranscriptionModel : '';
  result.TtsProviderId = typeof result.TtsProviderId === 'string' ? result.TtsProviderId : '';
  result.TtsModel = typeof result.TtsModel === 'string' ? result.TtsModel : '';
  result.TtsPrompt = typeof result.TtsPrompt === 'string' ? result.TtsPrompt : '';
  result.ApiMode = API_MODES.hasOwnProperty(result.ApiMode) ? API_MODES[result.ApiMode] : 'auto';
  result.MaxOutputTokens = clampNumber(result.MaxOutputTokens, 0, 100000, 0);
  result.ReasoningEffort = REASONING_EFFORTS.hasOwnProperty(result.ReasoningEffort) && result.ReasoningEffort !== undefined && result.ReasoningEffort !== null
    ? REASONING_EFFORTS[result.ReasoningEffort]
    : '';
  result.MaxToolCalls = clampNumber(result.MaxToolCalls, 0, 16, DEFAULT_MAX_TOOL_CALLS);
  result.RequestTimeoutMs = minNumber(result.RequestTimeoutMs, 1000, DEFAULT_REQUEST_TIMEOUT_MS);
  result.McpDiscoveryTimeoutMs = normalizeMcpDiscoveryTimeoutMs(result.McpDiscoveryTimeoutMs);
  result.PlaybackVolume = normalizePlaybackVolume(result.PlaybackVolume);
  result.FontSize = clampNumber(result.FontSize, 14, 28, 18);
  if (result.FontSize !== 14 && result.FontSize !== 18 && result.FontSize !== 24 && result.FontSize !== 28) {
    result.FontSize = 18;
  }
  result.BuzzStrength = clampNumber(result.BuzzStrength, 0, 3, 1);
  result.ScrollLines = clampNumber(result.ScrollLines, 1, 10, 3);
  return result;
}

// Clay saved a second, flat copy of the form. Never merge its credentials
// into a newer record: an empty field there may be an intentional deletion.
function readRecord(key) {
  var text = localStorage.getItem(key);
  var raw;
  try {
    raw = JSON.parse(text || 'null');
  } catch (e) { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { return null; }
  var fields = {};
  Object.keys(DEFAULT_SETTINGS).forEach(function(name) {
    if (!Object.prototype.hasOwnProperty.call(raw, name)) { return; }
    var value = raw[name];
    if (value && typeof value === 'object') { value = value.value; }
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      fields[name] = value;
    }
  });
  return Object.keys(fields).length ? fields : null;
}

function hasProviderConfig(record) {
  var keys = ['Endpoint', 'ApiKey', 'Model', 'ProviderHeadersJson', 'ProvidersJson',
    'MainProviderId', 'AudioProviderId', 'AudioEndpoint', 'AudioApiKey', 'AudioModel', 'AudioHeadersJson',
    'TranscriptionProviderId', 'TranscriptionEndpoint', 'TranscriptionApiKey', 'TranscriptionModel',
    'TranscriptionHeadersJson', 'TtsProviderId', 'TtsEndpoint', 'TtsApiKey', 'TtsModel', 'TtsHeadersJson'];
  var i;
  if (!record || typeof record !== 'object') { return false; }
  for (i = 0; i < keys.length; i += 1) {
    if (Object.prototype.hasOwnProperty.call(record, keys[i])) { return true; }
  }
  return false;
}

function loadSettings(context) {
  var stored;
  var legacy;
  try {
    stored = readRecord(SETTINGS_KEY);
    legacy = stored ? null : readRecord('clay-settings');
  } catch (error) {
    if (context === 'startup') { console.log('[llm_thing] settings source: unavailable'); }
    if (context === 'configuration') {
      var unavailable = new Error('Phone storage unavailable. Reopen settings.');
      unavailable.publicMessage = unavailable.message;
      throw unavailable;
    }
    return extend(DEFAULT_SETTINGS, null);
  }
  if (context === 'startup') {
    console.log('[llm_thing] settings source: ' + (stored ? 'current' : legacy ? 'legacy' : 'defaults'));
  }
  // A legacy form without an endpoint must never send a saved key to
  // the default provider. Multi-provider entries carry their own endpoints.
  if (legacy && !trim(legacy.Endpoint)) {
    delete legacy.ApiKey;
    delete legacy.ProviderHeadersJson;
  }
  var record = stored || legacy;
  var base = extend(DEFAULT_SETTINGS, record);
  var settings;
  if (!record) {
    settings = base;
  } else {
    if (legacy || hasProviderConfig(record)) { providers.ensureProviders(base); }
    settings = providers.applySelections(base);
    if (legacy) { saveSettings(settings); }
  }
  diagnostics = settings.PerformanceDiagnostics;
  return settings;
}

function saveSettings(settings) {
  try {
    var normalized = providers.applySelections(extend(DEFAULT_SETTINGS, settings));
    var serialized = JSON.stringify(normalized);
    localStorage.setItem(SETTINGS_KEY, serialized);
    if (localStorage.getItem(SETTINGS_KEY) !== serialized) { return false; }
    diagnostics = normalized.PerformanceDiagnostics;
    return true;
  } catch (e) {
    return false;
  }
}

function trim(value) {
  return String(value || '').replace(/^\s+|\s+$/g, '');
}

function splitCsv(value) {
  var items = String(value || '').split(',');
  var result = [];
  var item;
  var i;

  for (i = 0; i < items.length; i += 1) {
    item = trim(items[i]);
    if (item) {
      result.push(item);
    }
  }

  return result;
}

function safeJson(value) {
  try {
    return JSON.stringify(value);
  } catch (e) {
    return 'null';
  }
}

function truncate(value, maxLength) {
  value = String(value || '');
  if (value.length <= maxLength) {
    return value;
  }

  return value.substring(0, maxLength - 3).replace(/[\ud800-\udbff]$/, '') + '...';
}

function collectTextFromContent(content) {
  var text = '';
  var i;

  if (typeof content === 'string') {
    return content;
  }

  if (!content) {
    return '';
  }

  if (content.text) {
    return String(content.text);
  }

  if (content.output_text) {
    return String(content.output_text);
  }

  if (content.content) {
    return collectTextFromContent(content.content);
  }

  if (!content.length) {
    return '';
  }

  for (i = 0; i < content.length; i += 1) {
    if (typeof content[i] === 'string') {
      text += content[i];
    } else if (content[i].text) {
      text += content[i].text;
    } else if (content[i].content) {
      text += collectTextFromContent(content[i].content);
    }
  }

  return text;
}

module.exports = {
  DEFAULT_SETTINGS: DEFAULT_SETTINGS,
  DEFAULT_MAX_TOOL_CALLS: DEFAULT_MAX_TOOL_CALLS,
  DEFAULT_REQUEST_TIMEOUT_MS: DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_MCP_DISCOVERY_TIMEOUT_MS: DEFAULT_MCP_DISCOVERY_TIMEOUT_MS,
  DEFAULT_PLAYBACK_VOLUME: DEFAULT_PLAYBACK_VOLUME,
  PLAYBACK_VOLUMES: PLAYBACK_VOLUMES,
  MAX_CHAT_HISTORY_MESSAGES: MAX_CHAT_HISTORY_MESSAGES,
  MAX_CHAT_HISTORY_MESSAGE_CHARS: MAX_CHAT_HISTORY_MESSAGE_CHARS,
  MAX_CHAT_HISTORY_TOTAL_CHARS: MAX_CHAT_HISTORY_TOTAL_CHARS,
  MAX_RETRY_AFTER_MS: MAX_RETRY_AFTER_MS,
  MAX_SOURCES_URLS: MAX_SOURCES_URLS,
  API_MODES: API_MODES,
  REASONING_EFFORTS: REASONING_EFFORTS,
  logDebug: logDebug,
  clampNumber: clampNumber,
  minNumber: minNumber,
  normalizeMcpDiscoveryTimeoutMs: normalizeMcpDiscoveryTimeoutMs,
  normalizePlaybackVolume: normalizePlaybackVolume,
  extend: extend,
  loadSettings: loadSettings,
  saveSettings: saveSettings,
  trim: trim,
  splitCsv: splitCsv,
  safeJson: safeJson,
  truncate: truncate,
  collectTextFromContent: collectTextFromContent
};
