(function() {
  'use strict';

  var win = window;
  var doc = document;
  var CONFIG = Array.isArray(win.CONFIG) ? win.CONFIG : [];

  var MAX_PLUGIN_ENABLED = 16;
  var MAX_MEMORIES = 128;
  var WATCH_PREVIEW_KEYS = ['FontSize', 'BuzzStrength', 'TextColor', 'BackgroundColor', 'PromptBackgroundColor', 'BoldTextColor'];
  var WATCH_RESET_KEYS = ['FontSize', 'BuzzStrength', 'SpeakerFeedbackEnabled', 'ScrollLines', 'TouchScrollEnabled',
    'TextColor', 'BackgroundColor', 'PromptBackgroundColor', 'BoldTextColor', 'StartDictationQuickLaunch'];
  var NUMERIC_OUTPUT_KEYS = {
    MaxOutputTokens: true, RequestTimeoutMs: true, McpDiscoveryTimeoutMs: true, MaxToolCalls: true,
    ScrollLines: true, FontSize: true, BuzzStrength: true, PlaybackVolume: true
  };
  var FALLBACK_DEFAULTS = {
    Model: 'gpt-4.1-mini', MainProviderId: '', ApiMode: 'auto', MaxOutputTokens: 0, ReasoningEffort: '',
    RequestTimeoutMs: 60000, SystemPrompt: 'You are a helpful assistant. Keep answers concise for a watch screen. The current date-time is $DATETIME.',
    StreamResponses: false, PerformanceDiagnostics: false, ShowThinking: false, ShowInputContextSize: false,
    ShowOutputContextSize: false, PreserveChats: false, WebSearchEnabled: false, GeolocationToolEnabled: false,
    TimelineToolEnabled: false, HealthToolEnabled: false, SleepToolEnabled: false, PebbleMemoryToolEnabled: false,
    CodeMode: false, MaxToolCalls: 4, FontSize: '18', BuzzStrength: '1', SpeakerFeedbackEnabled: false,
    ScrollLines: 3, TouchScrollEnabled: true, TextColor: 0, BackgroundColor: 16777215,
    PromptBackgroundColor: 11184810, BoldTextColor: 0, StartDictationQuickLaunch: false,
    McpDiscoveryTimeoutMs: 3000, AudioMode: false, AudioProviderId: '', AudioModel: '', SpokenReplies: false,
    AudioVoice: '', ConfirmPlayback: false, PlaybackVolume: '45', CustomTranscription: false,
    TranscriptionProviderId: '', TranscriptionModel: '', CustomTts: false, TtsProviderId: '', TtsModel: '',
    TtsPrompt: ''
  };
  var MAX_PROVIDERS_FALLBACK_LABEL = 'Provider';
  var COMPATIBILITY_VALUES = { auto: true, compact: true, standard: true };

  var configItems = {};
  var configById = {};
  (function walk(items) {
    (items || []).forEach(function(item) {
      if (!item || typeof item !== 'object') { return; }
      if (item.messageKey && !configItems[item.messageKey]) { configItems[item.messageKey] = item; }
      if (item.id && !configById[item.id]) { configById[item.id] = item; }
      if (Array.isArray(item.items)) { walk(item.items); }
    });
  })(CONFIG);

  var metaByKey = {};
  var scalarKeys = [];
  Object.keys(configItems).forEach(function(key) {
    var item = configItems[key];
    if (['input', 'select', 'toggle', 'color', 'prompt_editor', 'model_choice', 'provider_choice'].indexOf(item.type) !== -1) {
      metaByKey[key] = item;
      scalarKeys.push(key);
    }
  });

  var state = {
    baseSettings: {},
    values: {},
    providers: [],
    mcpServers: [],
    memories: [],
    pluginSources: [],
    pluginActions: [],
    pluginExpanded: {},
    sources: [],
    actions: [],
    sourceStatus: '',
    actionStatus: '',
    pluginMessage: '',
    pluginMessageKind: '',
    pluginMessageError: false,
    providerMessage: '',
    vendorCounter: 0,
    saving: false,
    exporting: false,
    importing: false,
    previewBusy: false
  };
  var refs = {};
  var pebbleReady = false;
  var syncingToggles = false;
  var providerCounter = 0;

  function hasOwn(object, key) {
    return Object.prototype.hasOwnProperty.call(object || {}, key);
  }

  function trim(value) {
    return String(value === undefined || value === null ? '' : value).replace(/^\s+|\s+$/g, '');
  }

  function toBool(value) {
    return value === true || value === 1 || value === '1' || value === 'true';
  }

  function deepClone(value) {
    try { return JSON.parse(JSON.stringify(value)); } catch (e) { return {}; }
  }

  function clear(node) {
    if (!node) { return; }
    while (node.firstChild) { node.removeChild(node.firstChild); }
  }

  function make(tag, className, text) {
    var node = doc.createElement(tag);
    if (className) { node.className = className; }
    if (text !== undefined && text !== null) { node.textContent = String(text); }
    return node;
  }

  function setAttr(node, name, value) {
    if (value === undefined || value === null) { node.removeAttribute(name); }
    else { node.setAttribute(name, String(value)); }
  }

  function setHidden(node, hidden) {
    if (!node) { return; }
    node.hidden = !!hidden;
  }

  function closestAttr(element, attr) {
    while (element && element !== doc) {
      if (element.getAttribute && element.getAttribute(attr) !== null) { return element; }
      element = element.parentNode;
    }
    return null;
  }

  function closestId(element, id) {
    while (element && element !== doc) {
      if (element.id === id) { return element; }
      element = element.parentNode;
    }
    return null;
  }

  function fieldMeta(key) {
    return metaByKey[key] || configItems[key] || {};
  }

  function buttonMeta(id) {
    return configById[id] || {};
  }

  function defaultFor(key) {
    var meta = fieldMeta(key);
    if (meta && hasOwn(meta, 'defaultValue')) { return meta.defaultValue; }
    if (hasOwn(FALLBACK_DEFAULTS, key)) { return FALLBACK_DEFAULTS[key]; }
    return '';
  }

  function colorToInt(value) {
    var number;
    var text;
    if (typeof value === 'number' && isFinite(value)) {
      number = Math.floor(value);
      return number < 0 ? 0 : (number > 16777215 ? 16777215 : number);
    }
    text = trim(value);
    if (/^#[0-9a-f]{6}$/i.test(text)) { return parseInt(text.substring(1), 16); }
    if (/^#[0-9a-f]{3}$/i.test(text)) {
      return parseInt(text.charAt(1) + text.charAt(1) + text.charAt(2) + text.charAt(2) + text.charAt(3) + text.charAt(3), 16);
    }
    if (/^0x[0-9a-f]+$/i.test(text)) {
      number = parseInt(text, 16);
      return isFinite(number) && number >= 0 && number <= 16777215 ? number : 0;
    }
    if (/^\d+$/.test(text)) {
      number = parseInt(text, 10);
      return isFinite(number) && number >= 0 && number <= 16777215 ? number : 0;
    }
    return 0;
  }

  function colorToHex(value) {
    var number = colorToInt(value);
    return '#' + ('000000' + number.toString(16)).slice(-6);
  }

  function normalizeLoadedValue(key, raw) {
    var meta = fieldMeta(key);
    if (meta.type === 'toggle') { return toBool(raw); }
    if (meta.type === 'color') { return colorsafe(raw); }
    if (raw === undefined || raw === null) { return defaultFor(key); }
    if (meta.type === 'select') { return String(raw); }
    if (typeof raw === 'boolean') { return raw; }
    return raw;
  }

  function colorsafe(raw) {
    return colorToInt(raw);
  }

  function readDomValue(key, element) {
    var meta = fieldMeta(key);
    if (meta.type === 'toggle') { return !!element.checked; }
    if (meta.type === 'color') { return colorToInt(element.value); }
    return element.value;
  }

  function outputValue(key, value) {
    var meta = fieldMeta(key);
    if (meta.type === 'toggle') { return !!value; }
    if (meta.type === 'color') { return colorToInt(value); }
    if (NUMERIC_OUTPUT_KEYS[key]) {
      if (typeof value === 'number' && isFinite(value)) { return value; }
      if (typeof value === 'string' && trim(value) !== '' && isFinite(Number(value))) { return Number(value); }
      return value;
    }
    if (value === undefined || value === null) { return ''; }
    return typeof value === 'string' ? value : String(value);
  }

  function parseModelsValue(value) {
    var parts;
    var seen = {};
    var result = [];
    var i;
    var model;
    if (Array.isArray(value)) {
      parts = value;
    } else {
      parts = String(value || '').split(/[,\n]/);
    }
    for (i = 0; i < parts.length; i += 1) {
      model = trim(parts[i]);
      if (!model || seen['model:' + model]) { continue; }
      seen['model:' + model] = true;
      result.push(model);
    }
    return result;
  }

  function normalizeContextWindowValue(value) {
    var number;
    if (typeof value === 'number') {
      number = value;
    } else if (typeof value === 'string' && /^\s*\d+\s*$/.test(value)) {
      number = Number(value);
    } else {
      return 0;
    }
    if (!isFinite(number) || number <= 0) { return 0; }
    number = Math.floor(number);
    return number > 0 && number <= 1000000000 ? number : 0;
  }

  function normalizeProfileValue(value) {
    var profile = {};
    var compatibility;
    var contextWindow;
    if (typeof value === 'string') { value = { compatibility: value }; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) { return profile; }
    if (hasOwn(value, 'compatibility')) {
      compatibility = trim(value.compatibility).toLowerCase();
      if (COMPATIBILITY_VALUES[compatibility]) { profile.compatibility = compatibility; }
    }
    contextWindow = normalizeContextWindowValue(
      hasOwn(value, 'contextWindow') ? value.contextWindow :
        (hasOwn(value, 'context_window') ? value.context_window :
          (hasOwn(value, 'maxModelLen') ? value.maxModelLen : value.max_model_len))
    );
    if (contextWindow) { profile.contextWindow = contextWindow; }
    if (hasOwn(value, 'nativeToolsSupported') &&
        (value.nativeToolsSupported === true || value.nativeToolsSupported === false)) {
      profile.nativeToolsSupported = value.nativeToolsSupported;
    } else if (hasOwn(value, 'tools') && (value.tools === true || value.tools === false)) {
      profile.nativeToolsSupported = value.tools;
    } else if (hasOwn(value, 'tool_calls') && (value.tool_calls === true || value.tool_calls === false)) {
      profile.nativeToolsSupported = value.tool_calls;
    } else if (value.capabilities && typeof value.capabilities === 'object' &&
        !Array.isArray(value.capabilities) &&
        (value.capabilities.tools === true || value.capabilities.tools === false)) {
      profile.nativeToolsSupported = value.capabilities.tools;
    } else if (Array.isArray(value.capabilities)) {
      profile.nativeToolsSupported = value.capabilities.some(function(item) {
        return typeof item === 'string' && /^(tools?|tool_calls|tool_use|function_calling)$/i.test(trim(item));
      });
    }
    return profile;
  }

  function parseModelProfiles(value) {
    var source = value;
    var profiles = {};
    var keys;
    var i;
    var key;
    var profile;
    if (typeof source === 'string') {
      try { source = JSON.parse(source); } catch (e) { source = {}; }
    }
    if (!source || typeof source !== 'object' || Array.isArray(source)) { return profiles; }
    keys = Object.keys(source).slice(0, 200);
    for (i = 0; i < keys.length; i += 1) {
      key = trim(keys[i]);
      if (!key || key.length > 256 || !hasOwn(source, keys[i])) { continue; }
      profile = normalizeProfileValue(source[keys[i]]);
      if (Object.keys(profile).length) {
        Object.defineProperty(profiles, key, { value: profile, enumerable: true, configurable: true, writable: true });
      }
    }
    return profiles;
  }

  function profileSourceOfProvider(source) {
    var keys = ['modelProfiles', 'modelMetadata', 'modelsMetadata', 'modelInfo', 'modelSettings'];
    var i;
    for (i = 0; i < keys.length; i += 1) {
      if (hasOwn(source, keys[i]) && source[keys[i]] !== undefined && source[keys[i]] !== null) {
        return source[keys[i]];
      }
    }
    return null;
  }

  function copyModelProfiles(value) {
    return parseModelProfiles(value);
  }

  function newProviderId() {
    var used = {};
    var id;
    state.providers.forEach(function(provider) { used[String(provider.id || '')] = true; });
    do {
      providerCounter += 1;
      id = 'p' + Date.now().toString(36) + providerCounter.toString(36);
    } while (used[id]);
    return id;
  }

  function makeMemoryId(value) {
    value = trim(value);
    if (value && value.length <= 64) { return value; }
    state.vendorCounter += 1;
    return 'memory-' + Date.now() + '-' + Math.floor(Math.random() * 1000000) + state.vendorCounter;
  }

  function stamp(value) {
    var number = typeof value === 'number' ? value : parseInt(value, 10);
    return isFinite(number) && number > 0 ? number : Date.now();
  }

  function parseProviders(value) {
    var raw = value;
    var list;
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw || '[]'); } catch (e) { raw = []; }
    }
    list = Array.isArray(raw) ? raw : [];
    return list.map(function(provider) {
      var source = provider && typeof provider === 'object' ? provider : {};
      var out = {
        id: trim(source.id) || newProviderId(),
        name: trim(source.name),
        endpoint: trim(source.endpoint),
        apiKey: trim(source.apiKey),
        headers: [],
        models: parseModelsValue(source.models)
      };
      var profiles = parseModelProfiles(profileSourceOfProvider(source));
      if (source.hasApiKey === true) { out.hasApiKey = true; }
      if (Object.keys(profiles).length) { out.modelProfiles = profiles; }
      out.headers = (Array.isArray(source.headers) ? source.headers : []).map(function(header) {
        var row = header && typeof header === 'object' ? header : {};
        var result = { name: trim(row.name), value: trim(row.value) };
        if (row.hasValue === true) { result.hasValue = true; }
        return result;
      });
      return out;
    });
  }

  function serializeProvider(provider) {
    var out = {
      id: trim(provider.id),
      name: trim(provider.name),
      endpoint: trim(provider.endpoint),
      apiKey: trim(provider.apiKey),
      headers: [],
      models: parseModelsValue(provider.models)
    };
    var profiles = copyModelProfiles(provider.modelProfiles);
    if (provider.hasApiKey === true) { out.hasApiKey = true; }
    if (Object.keys(profiles).length) { out.modelProfiles = profiles; }
    (provider.headers || []).forEach(function(header) {
      var name = trim(header.name);
      var value = trim(header.value);
      if (!name && !value && header.hasValue !== true) { return; }
      var row = { name: name, value: value };
      if (header.hasValue === true) { row.hasValue = true; }
      out.headers.push(row);
    });
    return out;
  }

  function serializeProviders() {
    return state.providers.map(serializeProvider);
  }

  var AUTH_MARKERS = ['hasAuthorization', 'hasToken', 'hasAuthToken'];

  function clearAuthMarkers(server) {
    var changed = false;
    AUTH_MARKERS.forEach(function(marker) {
      if (hasOwn(server, marker)) {
        delete server[marker];
        changed = true;
      }
    });
    return changed;
  }

  function authHasMarker(server) {
    return AUTH_MARKERS.some(function(marker) { return server[marker] === true; });
  }

  function emptyMcpServer() {
    return {
      enabled: false, label: '', url: '', description: '', allowedTools: '', readOnlyTools: '',
      maxToolCalls: '', authorization: '', headers: [], _status: '', _statusError: false, _statusOk: false
    };
  }

  function parseMcpServers(value) {
    var raw = value;
    var list;
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw || '[]'); } catch (e) { raw = []; }
    }
    list = Array.isArray(raw) ? raw : [];
    return list.map(function(server) {
      var source = server && typeof server === 'object' ? server : {};
      var out = emptyMcpServer();
      out.enabled = toBool(source.enabled);
      out.label = trim(source.label);
      out.url = trim(source.url);
      out.description = trim(source.description);
      out.allowedTools = trim(source.allowedTools);
      out.readOnlyTools = trim(source.readOnlyTools);
      out.maxToolCalls = trim(source.maxToolCalls);
      out.authorization = trim(source.authorization);
      AUTH_MARKERS.forEach(function(marker) {
        if (source[marker] === true) { out[marker] = true; }
      });
      out.headers = (Array.isArray(source.headers) ? source.headers : []).map(function(header) {
        var row = header && typeof header === 'object' ? header : {};
        var result = { name: trim(row.name), value: trim(row.value) };
        if (row.hasValue === true) { result.hasValue = true; }
        return result;
      });
      return out;
    });
  }

  function isBlankMcpServer(server) {
    if (server.enabled) { return false; }
    if (trim(server.label) || trim(server.url) || trim(server.description) || trim(server.allowedTools) ||
        trim(server.readOnlyTools) || trim(server.maxToolCalls) || trim(server.authorization)) { return false; }
    if (authHasMarker(server)) { return false; }
    return !(server.headers || []).some(function(header) {
      return trim(header.name) || trim(header.value) || header.hasValue === true;
    });
  }

  function serializeMcpServer(server) {
    var out = {
      enabled: !!server.enabled,
      label: trim(server.label),
      url: trim(server.url),
      description: trim(server.description),
      allowedTools: trim(server.allowedTools),
      readOnlyTools: trim(server.readOnlyTools),
      maxToolCalls: trim(server.maxToolCalls),
      authorization: trim(server.authorization),
      headers: []
    };
    AUTH_MARKERS.forEach(function(marker) {
      if (server[marker] === true) { out[marker] = true; }
    });
    (server.headers || []).forEach(function(header) {
      var name = trim(header.name);
      var value = trim(header.value);
      if (!name && !value && header.hasValue !== true) { return; }
      var row = { name: name, value: value };
      if (header.hasValue === true) { row.hasValue = true; }
      out.headers.push(row);
    });
    return out;
  }

  function serializeMcpServers() {
    var result = [];
    state.mcpServers.forEach(function(server) {
      if (isBlankMcpServer(server)) { return; }
      result.push(serializeMcpServer(server));
    });
    return result;
  }

  function parseMemories(value) {
    var raw = value;
    var list;
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw || '[]'); } catch (e) { raw = []; }
    }
    list = Array.isArray(raw) ? raw : [];
    return list.slice(0, MAX_MEMORIES).map(function(memory) {
      memory = memory && typeof memory === 'object' ? memory : {};
      return {
        id: makeMemoryId(memory.id),
        text: String(memory.text === undefined || memory.text === null ? '' : memory.text).substring(0, 500),
        createdAt: stamp(memory.createdAt),
        updatedAt: stamp(memory.updatedAt)
      };
    });
  }

  function collectMemories() {
    var result = [];
    state.memories.forEach(function(memory) {
      var text = trim(memory.text).substring(0, 500);
      if (!text) { return; }
      result.push({
        id: makeMemoryId(memory.id),
        text: text,
        createdAt: stamp(memory.createdAt),
        updatedAt: stamp(memory.updatedAt)
      });
    });
    return result;
  }

  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  function validUuid(value) {
    return typeof value === 'string' && UUID_RE.test(value);
  }

  function cleanSourceEntry(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || typeof entry.plugin !== 'string' ||
        typeof entry.category !== 'string' || typeof entry.item !== 'string') { return null; }
    var plugin = trim(entry.plugin).toLowerCase();
    if (!validUuid(plugin) || !entry.category || !entry.item) { return null; }
    return { plugin: plugin, category: entry.category, item: entry.item };
  }

  function cleanActionEntry(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || typeof entry.plugin !== 'string' ||
        typeof entry.action !== 'string') { return null; }
    if (hasOwn(entry, 'confirm') && typeof entry.confirm !== 'boolean') { return null; }
    var plugin = trim(entry.plugin).toLowerCase();
    if (!validUuid(plugin) || !entry.action) { return null; }
    var result = { plugin: plugin, action: entry.action };
    if (entry.confirm === true) { result.confirm = true; }
    return result;
  }

  function keyForSource(entry) {
    return JSON.stringify([entry.plugin, entry.category, entry.item]);
  }

  function keyForAction(entry) {
    return JSON.stringify([entry.plugin, entry.action]);
  }

  function parseSelectedSources(value) {
    var raw = value;
    var result = [];
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw || '[]'); } catch (e) { raw = []; }
    }
    if (!Array.isArray(raw)) { return result; }
    raw.forEach(function(entry) {
      if (result.length >= MAX_PLUGIN_ENABLED) { return; }
      var cleaned = cleanSourceEntry(entry);
      if (!cleaned) { return; }
      var key = keyForSource(cleaned);
      if (!result.some(function(choice) { return keyForSource(choice) === key; })) { result.push(cleaned); }
    });
    return result.slice(0, MAX_PLUGIN_ENABLED);
  }

  function parseSelectedActions(value) {
    var raw = value;
    var result = [];
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw || '[]'); } catch (e) { raw = []; }
    }
    if (!Array.isArray(raw)) { return result; }
    raw.forEach(function(entry) {
      var cleaned = cleanActionEntry(entry);
      if (!cleaned) { return; }
      var key = keyForAction(cleaned);
      var existing = -1;
      result.some(function(choice, index) {
        if (keyForAction(choice) === key) { existing = index; return true; }
        return false;
      });
      if (existing >= 0) {
        if (cleaned.confirm === true) { result[existing].confirm = true; }
      } else if (result.length < MAX_PLUGIN_ENABLED) {
        result.push(cleaned);
      }
    });
    return result;
  }

  function normalizeCatalogueSources(list) {
    if (!Array.isArray(list)) { return []; }
    var result = [];
    list.forEach(function(entry) {
      if (!entry || typeof entry !== 'object' || !validUuid(entry.plugin) ||
          typeof entry.category !== 'string' || typeof entry.item !== 'string' || !Array.isArray(entry.properties)) { return; }
      result.push({
        plugin: String(entry.plugin).toLowerCase(),
        pluginName: typeof entry.pluginName === 'string' ? entry.pluginName : 'Pebble plugin',
        category: entry.category,
        item: entry.item,
        properties: entry.properties.filter(function(prop) { return typeof prop === 'string'; })
      });
    });
    return result;
  }

  function normalizeCatalogueActions(list) {
    if (!Array.isArray(list)) { return []; }
    var result = [];
    list.forEach(function(entry) {
      if (!entry || typeof entry !== 'object' || !validUuid(entry.plugin) || typeof entry.action !== 'string' ||
          !Array.isArray(entry.arguments)) { return; }
      result.push({
        plugin: String(entry.plugin).toLowerCase(),
        pluginName: typeof entry.pluginName === 'string' ? entry.pluginName : 'Pebble plugin',
        action: entry.action,
        description: typeof entry.description === 'string' ? entry.description : '',
        arguments: entry.arguments.filter(function(arg) { return typeof arg === 'string'; })
      });
    });
    return result;
  }

  function findProvider(list, id) {
    var target = String(id === undefined || id === null ? '' : id);
    var i;
    for (i = 0; i < list.length; i += 1) {
      if (String(list[i].id || '') === target) { return list[i]; }
    }
    return null;
  }

  function providerModels(provider) {
    return parseModelsValue(provider && provider.models);
  }

  function humanize(value) {
    value = String(value || '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
    return value ? value.charAt(0).toUpperCase() + value.substring(1) : 'Source';
  }

  function errorText(error, fallback) {
    if (!error) { return fallback || 'Request failed.'; }
    if (typeof error === 'string') { return error; }
    if (typeof error.message === 'string' && error.message) { return error.message; }
    if (typeof error.error === 'string' && error.error) { return error.error; }
    return fallback || 'Request failed.';
  }

  function sendRequest(message) {
    return new Promise(function(resolve, reject) {
      var pebble = win.Pebble;
      if (!pebble || typeof pebble.sendMessage !== 'function') {
        reject(new Error('Pebble settings API unavailable.'));
        return;
      }
      function done(value) {
        if (value && typeof value === 'object') { resolve(value); }
        else { reject(new Error('Invalid response from phone.')); }
      }
      function fail(error) {
        reject(new Error(errorText(error, 'Settings request failed.')));
      }
      try {
        var result = pebble.sendMessage('pkjs', message);
        if (result && typeof result.then === 'function') {
          result.then(done, fail);
        } else if (result && typeof result === 'object') {
          done(result);
        } else {
          reject(new Error('Invalid response from phone.'));
        }
      } catch (e) {
        fail(e);
      }
    });
  }

  function setAppError(message) {
    var errorNode = doc.getElementById('app-error');
    if (!errorNode) { return; }
    errorNode.textContent = message || '';
    errorNode.hidden = !message;
  }

  function showFatal(message) {
    doc.getElementById('settings-loading').hidden = true;
    setAppError(message || 'Could not load settings.');
    var form = doc.getElementById('main-form');
    if (form) { form.hidden = true; }
    doc.body.classList.remove('loading');
  }

  function setSaveStatus(message, isError) {
    var node = refs.saveStatus;
    if (!node) { return; }
    node.textContent = message || '';
    node.className = 'save-status' + (message ? (isError ? ' error' : ' ok') : '');
  }

  function setBackupStatus(message, isError) {
    var node = refs.backupStatus;
    if (!node) { return; }
    node.textContent = message || '';
    node.className = 'settings-io-status' + (message ? (isError ? ' settings-io-error' : ' settings-io-ok') : '');
  }

  function setWatchStatus(message, isError) {
    if (!refs.watchStatus) { return; }
    refs.watchStatus.textContent = message || '';
    refs.watchStatus.className = 'watch-status' + (message ? (isError ? ' error' : ' ok') : '');
  }

  function setVoiceStatus(message, isError) {
    if (!refs.voiceStatus) { return; }
    refs.voiceStatus.textContent = message || '';
    refs.voiceStatus.className = 'voice-status' + (message ? (isError ? ' error' : ' ok') : '');
  }

  function setDeleteChatsStatus(message, isError) {
    if (!refs.deleteChatsStatus) { return; }
    refs.deleteChatsStatus.textContent = message || '';
    refs.deleteChatsStatus.className = 'description delete-status' + (message ? (isError ? ' error' : '') : '');
  }

  function providerStatusFor(provider) {
    return { text: provider._status || '', error: !!provider._statusError };
  }

  function setProviderStatus(provider, message, isError) {
    provider._status = message || '';
    provider._statusError = !!isError;
    if (!refs.providersList) { return; }
    var card = refs.providersList.querySelector('[data-provider="' + cssEscape(provider.id) + '"]');
    if (!card) { return; }
    var status = card.querySelector('[data-provider-status]');
    if (status) {
      status.textContent = message || '';
      status.className = 'provider-status' + (isError ? ' error' : (message ? ' ok' : ''));
    }
  }

  function cssEscape(value) {
    return String(value || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  function setMcpStatus(server, message, isError) {
    server._status = message || '';
    server._statusError = !!isError;
    server._statusOk = !isError && !!message;
    if (!refs.mcpList) { return; }
    var cards = refs.mcpList.querySelectorAll('[data-mcp-server]');
    var index = state.mcpServers.indexOf(server);
    if (index < 0 || !cards[index]) { return; }
    var status = cards[index].querySelector('[data-mcp-status]');
    if (status) {
      status.textContent = message || '';
      status.className = 'mcp-server-status' + (isError ? ' error' : (message ? ' ok' : ''));
    }
  }

  function createFieldContainer(key) {
    var meta = fieldMeta(key);
    var type = meta.type;
    var container = make('div', 'component');
    container.id = 'field-' + key;
    container.setAttribute('data-field', key);
    var labelText = meta.label || key;
    if (type === 'toggle') {
      container.className = 'component component-toggle';
      var label = make('label');
      label.appendChild(make('span', 'label', labelText));
      var inputWrap = make('span', 'input');
      var checkbox = make('input');
      checkbox.type = 'checkbox';
      checkbox.id = key;
      checkbox.setAttribute('data-message-key', key);
      checkbox.setAttribute('aria-label', labelText);
      var graphic = make('span', 'graphic');
      graphic.appendChild(make('span', 'slide'));
      graphic.appendChild(make('span', 'marker'));
      inputWrap.appendChild(checkbox);
      inputWrap.appendChild(graphic);
      label.appendChild(inputWrap);
      container.appendChild(label);
      if (meta.description) { container.appendChild(make('div', 'description', meta.description)); }
      refs.staticFields[key] = { key: key, type: 'toggle', input: checkbox, container: container };
      return container;
    }
    if (type === 'color') {
      container.className = 'component component-color';
      var colorLabel = make('label');
      colorLabel.appendChild(make('span', 'label', labelText));
      var colorInput = make('input');
      colorInput.type = 'color';
      colorInput.id = key;
      colorInput.setAttribute('data-message-key', key);
      colorInput.setAttribute('aria-label', labelText);
      colorLabel.appendChild(colorInput);
      container.appendChild(colorLabel);
      if (meta.description) { container.appendChild(make('div', 'description', meta.description)); }
      refs.staticFields[key] = { key: key, type: 'color', input: colorInput, container: container };
      return container;
    }
    if (type === 'select') {
      container.className = 'component component-select';
      var selectLabel = make('label');
      selectLabel.appendChild(make('span', 'label', labelText));
      var selectWrap = make('span', 'input');
      var select = make('select');
      select.id = key;
      select.setAttribute('data-message-key', key);
      select.setAttribute('aria-label', labelText);
      (meta.options || []).forEach(function(option) {
        var opt = make('option', '', option.label);
        opt.value = String(option.value);
        select.appendChild(opt);
      });
      selectWrap.appendChild(select);
      selectLabel.appendChild(selectWrap);
      container.appendChild(selectLabel);
      if (meta.description) { container.appendChild(make('div', 'description', meta.description)); }
      refs.staticFields[key] = { key: key, type: 'select', input: select, container: container };
      return container;
    }
    if (type === 'prompt_editor') {
      container.className = 'component component-input';
      var promptLabel = make('label');
      promptLabel.appendChild(make('span', 'label', labelText));
      var promptWrap = make('span', 'input');
      var textarea = make('textarea');
      textarea.id = key;
      textarea.rows = 6;
      textarea.setAttribute('data-message-key', key);
      textarea.setAttribute('aria-label', labelText);
      if (meta.attributes && meta.attributes.placeholder) { textarea.placeholder = meta.attributes.placeholder; }
      promptWrap.appendChild(textarea);
      promptLabel.appendChild(promptWrap);
      container.appendChild(promptLabel);
      if (meta.description) { container.appendChild(make('div', 'description', meta.description)); }
      refs.staticFields[key] = { key: key, type: 'prompt_editor', input: textarea, container: container };
      return container;
    }
    if (!type || (type === 'input' && meta.attributes && meta.attributes.type === 'hidden')) { return null; }
    container.className = 'component component-input';
    var inputLabel = make('label');
    inputLabel.appendChild(make('span', 'label', labelText));
    var inputWrap2 = make('span', 'input');
    var input = make('input');
    var attrs = meta.attributes || {};
    var inputType = attrs.type && attrs.type !== 'hidden' ? attrs.type : 'text';
    input.type = inputType;
    input.id = key;
    input.setAttribute('data-message-key', key);
    input.setAttribute('aria-label', labelText);
    if (attrs.min !== undefined) { input.min = String(attrs.min); }
    if (attrs.max !== undefined) { input.max = String(attrs.max); }
    if (attrs.step !== undefined) { input.step = String(attrs.step); }
    if (attrs.placeholder) { input.placeholder = attrs.placeholder; }
    if (inputType === 'text') {
      input.autocapitalize = 'none';
      input.spellcheck = false;
    }
    inputWrap2.appendChild(input);
    inputLabel.appendChild(inputWrap2);
    container.appendChild(inputLabel);
    if (meta.description) { container.appendChild(make('div', 'description', meta.description)); }
    refs.staticFields[key] = { key: key, type: 'input', input: input, container: container };
    return container;
  }

  function createButtonComponent(id) {
    var meta = buttonMeta(id);
    var container = make('div', 'component component-button');
    container.id = 'field-' + id;
    container.setAttribute('data-field', id);
    var button = make('button', '', meta.defaultValue || id);
    button.type = 'button';
    button.id = id;
    container.appendChild(button);
    if (meta.description) { container.appendChild(make('div', 'description', meta.description)); }
    return container;
  }

  function createChoiceBlock(providerKey, modelKey) {
    var meta = fieldMeta(providerKey);
    var root = make('div', 'component provider-choice');
    root.id = 'field-' + providerKey;
    root.setAttribute('data-field', providerKey);
    root.setAttribute('data-provider-choice', providerKey);
    root.appendChild(make('span', 'provider-choice-label', meta.label || 'Provider'));
    var providerField = make('label', 'provider-choice-field');
    providerField.appendChild(make('span', '', 'Provider'));
    var providerSelect = make('select');
    providerSelect.id = providerKey;
    providerSelect.setAttribute('data-provider-select', '');
    providerSelect.setAttribute('aria-label', 'Provider');
    providerField.appendChild(providerSelect);
    root.appendChild(providerField);
    var modelRow = make('label', 'provider-choice-field');
    modelRow.setAttribute('data-model-select-row', '');
    modelRow.appendChild(make('span', '', 'Model'));
    var modelSelect = make('select');
    modelSelect.id = modelKey + '-select';
    modelSelect.setAttribute('data-model-select', '');
    modelSelect.setAttribute('aria-label', 'Saved model');
    modelRow.appendChild(modelSelect);
    root.appendChild(modelRow);
    var customField = make('label', 'provider-choice-field');
    customField.appendChild(make('span', '', 'Custom model'));
    var modelInput = make('input');
    modelInput.type = 'text';
    modelInput.id = modelKey;
    modelInput.setAttribute('data-model-input', '');
    modelInput.placeholder = 'Model ID';
    modelInput.autocapitalize = 'none';
    modelInput.spellcheck = false;
    customField.appendChild(modelInput);
    root.appendChild(customField);
    if (meta.description) { root.appendChild(make('div', 'provider-choice-description', meta.description)); }
    var status = make('div', 'provider-choice-status');
    status.setAttribute('data-provider-choice-status', '');
    status.id = modelKey + '-status';
    status.setAttribute('role', 'status');
    root.appendChild(status);
    var def = {
      providerKey: providerKey,
      modelKey: modelKey,
      allowNone: meta.allowNone === true,
      root: root,
      providerSelect: providerSelect,
      modelSelect: modelSelect,
      modelSelectRow: modelRow,
      modelInput: modelInput,
      status: status
    };
    providerSelect.addEventListener('change', function() {
      var previous = trim(state.values[providerKey]);
      var next = trim(providerSelect.value);
      state.values[providerKey] = next;
      renderChoice(def, next !== previous);
    });
    modelSelect.addEventListener('change', function() {
      if (modelSelect.value) {
        state.values[modelKey] = trim(modelSelect.value);
        modelInput.value = state.values[modelKey];
      }
    });
    modelInput.addEventListener('input', function() {
      var value = trim(modelInput.value);
      state.values[modelKey] = value;
      var found = false;
      Array.prototype.forEach.call(modelSelect.options, function(option) {
        if (option.value === value) { found = true; }
      });
      modelSelect.value = found ? value : '';
    });
    return def;
  }

  function buildSkeleton() {
    var root = doc.getElementById('settings-root');
    clear(root);
    refs = {
      staticFields: {},
      fields: {},
      choices: {}
    };

    var connection = make('section', 'section connection');
    connection.id = 'connection';

    var providersComponent = make('div', 'component providers-manager');
    providersComponent.id = 'field-ProvidersJson';
    var providersDetails = make('details');
    providersDetails.id = 'providers-panel';
    providersDetails.setAttribute('data-panel', 'providers');
    var providersSummary = make('summary');
    providersSummary.appendChild(doc.createTextNode('Providers'));
    var providerSummarySpan = make('span');
    providerSummarySpan.id = 'main-provider-summary';
    providersSummary.appendChild(providerSummarySpan);
    providersDetails.appendChild(providersSummary);
    providersDetails.appendChild(make('p', 'providers-help',
      'Enter an endpoint and API key, then refresh models or enter model IDs separated by commas. Save once to use them for chat and audio.'));
    var providersList = make('div');
    providersList.setAttribute('data-providers-list', '');
    providersList.id = 'providers-list';
    providersDetails.appendChild(providersList);
    var addProviderButton = make('button', 'add-entry', 'Add Provider');
    addProviderButton.type = 'button';
    addProviderButton.setAttribute('data-provider-add', '');
    addProviderButton.id = 'add-provider';
    providersDetails.appendChild(addProviderButton);
    var providerStatus = make('p');
    providerStatus.setAttribute('role', 'status');
    providerStatus.setAttribute('data-provider-status', '');
    providerStatus.id = 'provider-status';
    providersDetails.appendChild(providerStatus);
    providersComponent.appendChild(providersDetails);
    connection.appendChild(providersComponent);
    refs.providersDetails = providersDetails;
    refs.providersList = providersList;
    refs.providerSummary = providerSummarySpan;
    refs.providerStatus = providerStatus;
    refs.fields.ProvidersJson = providersComponent;

    var modelMeta = fieldMeta('MainProviderId');
    var modelComponent = make('div', 'component model-choice');
    modelComponent.id = 'field-MainProviderId';
    modelComponent.setAttribute('data-field', 'MainProviderId');
    modelComponent.appendChild(make('span', 'model-choice-label', modelMeta.label || 'Model'));
    var modelSelect = make('select');
    modelSelect.id = 'Model';
    modelSelect.setAttribute('data-model-choice', '');
    modelSelect.setAttribute('aria-label', 'Model');
    modelComponent.appendChild(modelSelect);
    var modelDescription = make('div', 'model-choice-description', modelMeta.description || '');
    modelComponent.appendChild(modelDescription);
    var modelStatus = make('div', 'model-choice-status');
    modelStatus.id = 'model-choice-status';
    modelStatus.setAttribute('data-model-choice-status', '');
    modelStatus.setAttribute('role', 'status');
    modelComponent.appendChild(modelStatus);
    connection.appendChild(modelComponent);
    refs.modelSelect = modelSelect;
    refs.modelStatus = modelStatus;
    refs.fields.MainProviderId = modelComponent;
    root.appendChild(connection);

    function addPanel(id, title, hint) {
      var details = make('details', 'panel');
      details.id = id;
      details.setAttribute('data-panel', id);
      var summary = make('summary');
      var heading = make('div');
      heading.appendChild(doc.createTextNode(title));
      heading.appendChild(make('span', '', hint));
      summary.appendChild(heading);
      details.appendChild(summary);
      var body = make('div', 'section');
      details.appendChild(body);
      root.appendChild(details);
      return { details: details, body: body };
    }

    var conversation = addPanel('panel-conversation', 'Conversation', 'System prompt, thinking and chat history');
    ['SystemPrompt', 'ShowThinking', 'ShowInputContextSize', 'ShowOutputContextSize', 'PreserveChats'].forEach(function(key) {
      var node = createFieldContainer(key);
      if (node) { conversation.body.appendChild(node); refs.fields[key] = node; }
    });
    var deleteChatsComponent = createButtonComponent('DeleteAllPastChats');
    var deleteChatsStatus = make('p', 'description delete-status');
    deleteChatsStatus.id = 'delete-chats-status';
    deleteChatsStatus.setAttribute('role', 'status');
    deleteChatsComponent.appendChild(deleteChatsStatus);
    conversation.body.appendChild(deleteChatsComponent);
    refs.deleteChatsStatus = deleteChatsStatus;

    var watch = addPanel('panel-watch', 'Watch', 'Text, colors, scrolling and alerts');
    ['FontSize', 'BuzzStrength', 'SpeakerFeedbackEnabled', 'ScrollLines', 'TouchScrollEnabled',
      'TextColor', 'BackgroundColor', 'PromptBackgroundColor', 'BoldTextColor', 'StartDictationQuickLaunch'].forEach(function(key) {
      var node = createFieldContainer(key);
      if (node) { watch.body.appendChild(node); refs.fields[key] = node; }
    });
    var previewBlock = make('div', 'component watch-preview');
    previewBlock.id = 'field-watch-preview';
    previewBlock.appendChild(make('p', '', 'Preview shows your draft font size, all four colors and response buzz on the watch for 15 seconds, then the watch restores its previous look. Sound is not previewed.'));
    var previewActions = make('div', 'watch-preview-actions');
    var previewButton = make('button', '', 'Preview on Watch');
    previewButton.type = 'button';
    previewButton.id = 'preview-watch';
    previewButton.setAttribute('data-preview-watch', '');
    var restoreButton = make('button', '', 'End Preview');
    restoreButton.type = 'button';
    restoreButton.id = 'restore-preview';
    restoreButton.setAttribute('data-restore-preview', '');
    previewActions.appendChild(previewButton);
    previewActions.appendChild(restoreButton);
    previewBlock.appendChild(previewActions);
    var watchStatus = make('p', 'watch-status');
    watchStatus.id = 'watch-status';
    watchStatus.setAttribute('role', 'status');
    previewBlock.appendChild(watchStatus);
    watch.body.appendChild(previewBlock);
    var resetButton = createButtonComponent('ResetWatchDisplay');
    watch.body.appendChild(resetButton);
    refs.watchStatus = watchStatus;
    refs.previewButton = previewButton;
    refs.restoreButton = restoreButton;

    function toolSummary(kind, title, hint) {
      var summary = make('summary');
      summary.setAttribute('data-' + kind + '-toggle', '');
      var heading = make('div', '', title);
      heading.appendChild(make('span', '', hint));
      summary.appendChild(heading);
      return summary;
    }

    var tools = addPanel('panel-tools', 'Tools & memory', 'Permissions, plugins and MCP servers');
    var builtinComponent = make('details', 'component component-builtin-tools');
    builtinComponent.id = 'field-BuiltinTools';
    builtinComponent.setAttribute('data-field', 'BuiltinTools');
    builtinComponent.setAttribute('data-panel', 'builtin');
    builtinComponent.appendChild(toolSummary('builtin', 'Built-in Tools', 'Web access, location, health and more'));
    var builtinBody = make('div', 'builtin-body');
    builtinBody.setAttribute('data-builtin-body', '');
    builtinBody.appendChild(make('p', 'builtin-help', 'These tools run on this phone. Toggle them below; changes save with your settings.'));
    var builtinList = make('div', 'builtin-list');
    builtinList.setAttribute('data-builtin-list', '');
    ['WebSearchEnabled', 'GeolocationToolEnabled', 'TimelineToolEnabled', 'HealthToolEnabled', 'SleepToolEnabled',
      'PebbleMemoryToolEnabled', 'CodeMode', 'MaxToolCalls'].forEach(function(key) {
      var node = createFieldContainer(key);
      if (node) { builtinList.appendChild(node); refs.fields[key] = node; }
    });
    builtinBody.appendChild(builtinList);
    builtinComponent.appendChild(builtinBody);
    tools.body.appendChild(builtinComponent);
    refs.builtinDetails = builtinComponent;

    var memoryComponent = make('details', 'component component-memory-manager');
    memoryComponent.id = 'field-MemoriesJson';
    memoryComponent.setAttribute('data-field', 'MemoriesJson');
    memoryComponent.setAttribute('data-panel', 'memory');
    memoryComponent.appendChild(toolSummary('memory', 'Pebble Memory', 'Notes saved on your phone'));
    var memoryBody = make('div', 'memory-body');
    memoryBody.setAttribute('data-memory-body', '');
    memoryBody.appendChild(make('p', 'memory-help', 'Edit notes available to model. Empty notes are removed when saved.'));
    var memoryList = make('div', 'memory-list');
    memoryList.setAttribute('data-memory-list', '');
    memoryBody.appendChild(memoryList);
    var memoryAdd = make('button', 'memory-add', '+ New Note');
    memoryAdd.type = 'button';
    memoryAdd.setAttribute('data-memory-add', '');
    memoryBody.appendChild(memoryAdd);
    memoryComponent.appendChild(memoryBody);
    tools.body.appendChild(memoryComponent);
    refs.memoryDetails = memoryComponent;
    refs.memoryList = memoryList;
    refs.fields.MemoriesJson = memoryComponent;

    var pluginComponent = make('details', 'component component-plugin-sources');
    pluginComponent.id = 'field-PluginSourcesJson';
    pluginComponent.setAttribute('data-field', 'PluginSourcesJson');
    pluginComponent.setAttribute('data-panel', 'plugins');
    pluginComponent.appendChild(toolSummary('plugin', 'Plugins', 'Data and actions from other apps'));
    var pluginBody = make('div', 'plugin-sources-body');
    pluginBody.setAttribute('data-plugin-body', '');
    pluginBody.appendChild(make('p', 'plugin-sources-warning',
      'Enabled sources are read automatically. Returned data is sent to your configured model provider. Pebble OS permissions may still need approval.'));
    pluginBody.appendChild(make('p', 'plugin-sources-warning',
      'Sources are read-only. Enabled actions run automatically without confirmation unless Ask first is on. Ask first requires Confirm or Deny on watch. Actions can change external services. Arguments and results go to your model provider. Pebble may ask for permission. Canceling cannot undo an action already started.'));
    var pluginRefreshRow = make('div', 'plugin-refresh-row');
    var pluginRefreshButton = make('button', '', 'Refresh Plugins');
    pluginRefreshButton.type = 'button';
    pluginRefreshButton.id = 'refresh-catalogue';
    pluginRefreshButton.setAttribute('data-plugin-refresh', '');
    pluginRefreshRow.appendChild(pluginRefreshButton);
    pluginBody.appendChild(pluginRefreshRow);
    var pluginSourceStatus = make('p', 'plugin-sources-status');
    pluginSourceStatus.id = 'plugin-source-status';
    pluginSourceStatus.setAttribute('data-plugin-status', 'sources');
    pluginSourceStatus.setAttribute('role', 'status');
    pluginBody.appendChild(pluginSourceStatus);
    var pluginActionStatus = make('p', 'plugin-sources-status');
    pluginActionStatus.id = 'plugin-action-status';
    pluginActionStatus.setAttribute('data-plugin-status', 'actions');
    pluginActionStatus.setAttribute('role', 'status');
    pluginBody.appendChild(pluginActionStatus);
    var pluginList = make('div');
    pluginList.setAttribute('data-plugin-list', 'sources');
    pluginList.id = 'plugin-list';
    pluginBody.appendChild(pluginList);
    pluginComponent.appendChild(pluginBody);
    tools.body.appendChild(pluginComponent);
    refs.pluginDetails = pluginComponent;
    refs.pluginList = pluginList;
    refs.pluginSourceStatus = pluginSourceStatus;
    refs.pluginActionStatus = pluginActionStatus;
    refs.pluginRefreshButton = pluginRefreshButton;
    refs.fields.PluginSourcesJson = pluginComponent;

    var mcpComponent = make('details', 'component component-mcp-servers');
    mcpComponent.id = 'field-McpServersJson';
    mcpComponent.setAttribute('data-field', 'McpServersJson');
    mcpComponent.setAttribute('data-panel', 'mcp');
    mcpComponent.appendChild(toolSummary('mcp', 'MCP Servers', 'Connect to remote tools'));
    var mcpBody = make('div', 'mcp-body');
    mcpBody.setAttribute('data-mcp-body', '');
    mcpBody.appendChild(make('p', 'mcp-help', 'Remote MCP servers can receive prompt context during tool calls. Add only servers you trust.'));
    var mcpList = make('div');
    mcpList.setAttribute('data-mcp-list', '');
    mcpList.id = 'mcp-list';
    mcpBody.appendChild(mcpList);
    var mcpAdd = make('button', 'add-entry', 'Add MCP Server');
    mcpAdd.type = 'button';
    mcpAdd.setAttribute('data-mcp-add', '');
    mcpBody.appendChild(mcpAdd);
    mcpComponent.appendChild(mcpBody);
    tools.body.appendChild(mcpComponent);
    refs.mcpDetails = mcpComponent;
    refs.mcpList = mcpList;
    refs.fields.McpServersJson = mcpComponent;

    var advanced = addPanel('panel-advanced', 'Advanced', 'API mode, limits, streaming and diagnostics');
    ['ApiMode', 'MaxOutputTokens', 'ReasoningEffort', 'RequestTimeoutMs', 'McpDiscoveryTimeoutMs',
      'StreamResponses', 'PerformanceDiagnostics'].forEach(function(key) {
      var node = createFieldContainer(key);
      if (node) { advanced.body.appendChild(node); refs.fields[key] = node; }
    });
    var compatibilityNode = make('div', 'component component-select');
    compatibilityNode.id = 'field-ModelCompatibility';
    compatibilityNode.setAttribute('data-field', 'ModelCompatibility');
    var compatibilityLabel = make('label');
    compatibilityLabel.appendChild(make('span', 'label', 'Model Compatibility'));
    var compatibilityWrap = make('span', 'input');
    var compatibilitySelect = make('select');
    compatibilitySelect.id = 'ModelCompatibility';
    compatibilitySelect.setAttribute('data-model-compatibility', '');
    compatibilitySelect.setAttribute('aria-label', 'Model Compatibility');
    [['auto', 'Auto'], ['compact', 'Compact'], ['standard', 'Standard']].forEach(function(entry) {
      var option = make('option', '', entry[1]);
      option.value = entry[0];
      compatibilitySelect.appendChild(option);
    });
    compatibilitySelect.addEventListener('change', function() {
      setModelCompatibility(compatibilitySelect.value);
    });
    compatibilityWrap.appendChild(compatibilitySelect);
    compatibilityLabel.appendChild(compatibilityWrap);
    compatibilityNode.appendChild(compatibilityLabel);
    compatibilityNode.appendChild(make('div', 'description',
      'Applies to the selected model. Compact lowers request size for models with limited context or tool support.'));
    advanced.body.appendChild(compatibilityNode);
    refs.modelCompatibility = compatibilitySelect;
    refs.fields.ModelCompatibility = compatibilityNode;

    var backup = addPanel('panel-backup', 'Backup', 'Export or restore settings');
    var backupComponent = make('div', 'component component-settings-io');
    backupComponent.id = 'SettingsIo';
    backupComponent.setAttribute('data-field', 'SettingsIo');
    backupComponent.appendChild(make('p', 'settings-io-help',
      'Copy settings as JSON for backup, or paste a backup to restore values. API keys, provider credentials, MCP credentials, and Pebble Memory notes are not exported. Endpoint URLs are exported as entered. Review imported values, then tap Save Settings.'));
    var backupTextarea = make('textarea', 'settings-io-textarea');
    backupTextarea.setAttribute('data-settings-json', '');
    backupTextarea.setAttribute('rows', '8');
    backupTextarea.spellcheck = false;
    backupTextarea.setAttribute('autocapitalize', 'off');
    backupTextarea.setAttribute('autocomplete', 'off');
    backupTextarea.setAttribute('aria-label', 'Backup JSON');
    backupTextarea.placeholder = 'Settings JSON';
    backupComponent.appendChild(backupTextarea);
    var backupActions = make('div', 'settings-io-actions');
    var exportButton = make('button', 'settings-io-button', 'Export & Copy');
    exportButton.type = 'button';
    exportButton.setAttribute('data-settings-export', '');
    exportButton.id = 'export-settings';
    var importButton = make('button', 'settings-io-button', 'Import JSON');
    importButton.type = 'button';
    importButton.setAttribute('data-settings-import', '');
    importButton.id = 'import-settings';
    backupActions.appendChild(exportButton);
    backupActions.appendChild(importButton);
    backupComponent.appendChild(backupActions);
    var backupStatus = make('p', 'settings-io-status');
    backupStatus.setAttribute('data-settings-status', '');
    backupStatus.id = 'settings-io-status';
    backupStatus.setAttribute('role', 'status');
    backupComponent.appendChild(backupStatus);
    backup.body.appendChild(backupComponent);
    refs.backupTextarea = backupTextarea;
    refs.backupStatus = backupStatus;
    refs.exportButton = exportButton;
    refs.importButton = importButton;
    refs.fields.SettingsIo = backupComponent;

    var experimental = addPanel('panel-experimental', 'Experimental', 'Direct audio, transcription and speech');
    var audioModeNode = createFieldContainer('AudioMode');
    experimental.body.appendChild(audioModeNode);
    refs.fields.AudioMode = audioModeNode;
    var audioChoice = createChoiceBlock('AudioProviderId', 'AudioModel');
    experimental.body.appendChild(audioChoice.root);
    refs.fields.AudioProviderId = audioChoice.root;
    refs.choices.AudioProviderId = audioChoice;
    var spokenNode = createFieldContainer('SpokenReplies');
    experimental.body.appendChild(spokenNode);
    refs.fields.SpokenReplies = spokenNode;
    var customTranscriptionNode = createFieldContainer('CustomTranscription');
    experimental.body.appendChild(customTranscriptionNode);
    refs.fields.CustomTranscription = customTranscriptionNode;
    var transcriptionChoice = createChoiceBlock('TranscriptionProviderId', 'TranscriptionModel');
    experimental.body.appendChild(transcriptionChoice.root);
    refs.fields.TranscriptionProviderId = transcriptionChoice.root;
    refs.choices.TranscriptionProviderId = transcriptionChoice;
    var customTtsNode = createFieldContainer('CustomTts');
    experimental.body.appendChild(customTtsNode);
    refs.fields.CustomTts = customTtsNode;
    var ttsChoice = createChoiceBlock('TtsProviderId', 'TtsModel');
    experimental.body.appendChild(ttsChoice.root);
    refs.fields.TtsProviderId = ttsChoice.root;
    refs.choices.TtsProviderId = ttsChoice;
    var ttsPromptNode = createFieldContainer('TtsPrompt');
    experimental.body.appendChild(ttsPromptNode);
    refs.fields.TtsPrompt = ttsPromptNode;

    var audioVoiceNode = createFieldContainer('AudioVoice');
    if (audioVoiceNode) {
      var voiceInput = audioVoiceNode.querySelector('input');
      if (voiceInput) { voiceInput.setAttribute('list', 'AudioVoice-options'); }
      var voiceRow = make('div', 'voice-row');
      var loadVoices = make('button', '', 'Load Voices');
      loadVoices.type = 'button';
      loadVoices.id = 'load-voices';
      loadVoices.setAttribute('data-load-voices', '');
      voiceRow.appendChild(loadVoices);
      audioVoiceNode.appendChild(voiceRow);
      var voiceStatus = make('p', 'voice-status');
      voiceStatus.id = 'voice-status';
      voiceStatus.setAttribute('role', 'status');
      audioVoiceNode.appendChild(voiceStatus);
      var voiceList = make('datalist');
      voiceList.id = 'AudioVoice-options';
      audioVoiceNode.appendChild(voiceList);
      refs.voiceList = voiceList;
      refs.voiceStatus = voiceStatus;
      refs.voiceButton = loadVoices;
    }
    experimental.body.appendChild(audioVoiceNode);
    refs.fields.AudioVoice = audioVoiceNode;
    var confirmNode = createFieldContainer('ConfirmPlayback');
    experimental.body.appendChild(confirmNode);
    refs.fields.ConfirmPlayback = confirmNode;
    var volumeNode = createFieldContainer('PlaybackVolume');
    experimental.body.appendChild(volumeNode);
    refs.fields.PlaybackVolume = volumeNode;

    refs.panelDetails = Array.prototype.slice.call(root.querySelectorAll('details.panel'));
  }

  function initializeDefaults() {
    state.baseSettings = {};
    state.values = {};
    scalarKeys.forEach(function(key) {
      state.values[key] = normalizeLoadedValue(key, defaultFor(key));
    });
    state.providers = [];
    state.mcpServers = [emptyMcpServer()];
    state.memories = [];
    state.pluginSources = [];
    state.pluginActions = [];
    state.sources = [];
    state.actions = [];
  }

  function applySettings(settings) {
    var raw = settings && typeof settings === 'object' ? settings : {};
    captureOpenState();
    state.baseSettings = deepClone(raw);
    state.values = {};
    scalarKeys.forEach(function(key) {
      var value = hasOwn(raw, key) ? raw[key] : defaultFor(key);
      state.values[key] = normalizeLoadedValue(key, value);
    });
    state.providers = parseProviders(raw.ProvidersJson);
    state.mcpServers = parseMcpServers(raw.McpServersJson);
    if (!state.mcpServers.length) { state.mcpServers.push(emptyMcpServer()); }
    state.memories = parseMemories(raw.MemoriesJson);
    state.pluginSources = parseSelectedSources(raw.PluginSourcesJson);
    state.pluginActions = parseSelectedActions(raw.PluginActionsJson);
    state.pluginExpanded = state.pluginExpanded || {};
    renderAll();
    restoreOpenState();
  }

  function captureOpenState() {
    var map = {};
    if (!refs.panelDetails) { return; }
    refs.panelDetails.forEach(function(details) {
      if (details.id) { map[details.id] = !!details.open; }
    });
    if (refs.providersDetails) { refs.providersDetails.open = !!refs.providersDetails.open; map.providers = refs.providersDetails.open; }
    if (refs.builtinDetails) { map.builtin = !!refs.builtinDetails.open; }
    if (refs.memoryDetails) { map.memory = !!refs.memoryDetails.open; }
    if (refs.pluginDetails) { map.plugins = !!refs.pluginDetails.open; }
    if (refs.mcpDetails) { map.mcp = !!refs.mcpDetails.open; }
    state._open = map;
    capturePluginExpanded();
  }

  function restoreOpenState() {
    var map = state._open || {};
    if (!refs.panelDetails) { return; }
    refs.panelDetails.forEach(function(details) {
      if (details.id && hasOwn(map, details.id)) { details.open = !!map[details.id]; }
    });
    if (refs.providersDetails && hasOwn(map, 'providers')) { refs.providersDetails.open = !!map.providers; }
    if (refs.builtinDetails && hasOwn(map, 'builtin')) { refs.builtinDetails.open = !!map.builtin; }
    if (refs.memoryDetails && hasOwn(map, 'memory')) { refs.memoryDetails.open = !!map.memory; }
    if (refs.pluginDetails && hasOwn(map, 'plugins')) { refs.pluginDetails.open = !!map.plugins; }
    if (refs.mcpDetails && hasOwn(map, 'mcp')) { refs.mcpDetails.open = !!map.mcp; }
  }

  function capturePluginExpanded() {
    if (!refs.pluginList) { return; }
    Array.prototype.forEach.call(refs.pluginList.querySelectorAll('[data-plugin-group]'), function(group) {
      state.pluginExpanded[group.getAttribute('data-plugin-group')] = !!group.open;
    });
  }

  function syncStaticField(entry) {
    var value = state.values[entry.key];
    if (entry.type === 'toggle') {
      entry.input.checked = toBool(value);
    } else if (entry.type === 'color') {
      entry.input.value = colorToHex(value);
    } else if (entry.type === 'select') {
      entry.input.value = String(value === undefined || value === null ? '' : value);
    } else {
      entry.input.value = value === undefined || value === null ? '' : String(value);
    }
  }

  function syncStaticFields() {
    Object.keys(refs.staticFields).forEach(function(key) {
      syncStaticField(refs.staticFields[key]);
    });
  }

  function renderProviderHeaderRow(provider, row, index) {
    var rowNode = make('div', 'provider-header-row');
    rowNode.setAttribute('data-header-row', '');
    rowNode.setAttribute('data-header-index', String(index));
    var nameInput = make('input');
    nameInput.type = 'text';
    nameInput.setAttribute('data-header-name', '');
    nameInput.placeholder = 'Header name';
    nameInput.setAttribute('aria-label', 'Header name');
    nameInput.autocapitalize = 'none';
    nameInput.spellcheck = false;
    nameInput.maxLength = 96;
    nameInput.value = row.name || '';
    var valueInput = make('input');
    valueInput.type = 'password';
    valueInput.setAttribute('data-header-value', '');
    valueInput.setAttribute('aria-label', 'Header value');
    valueInput.autocomplete = 'off';
    valueInput.placeholder = row.hasValue === true ? 'Saved value (hidden). Type to replace.' : 'Value';
    valueInput.maxLength = 4096;
    valueInput.value = row.hasValue === true ? '' : (row.value || '');
    var removeButton = make('button', '', 'Remove');
    removeButton.type = 'button';
    removeButton.setAttribute('data-header-remove', '');
    rowNode.appendChild(nameInput);
    rowNode.appendChild(valueInput);
    rowNode.appendChild(removeButton);
    return rowNode;
  }

  function renderProviderCard(provider, index) {
    var card = make('div', 'provider-card');
    card.setAttribute('data-provider', provider.id);
    card.setAttribute('data-provider-id', provider.id);
    var head = make('div', 'provider-card-head');
    var title = make('strong');
    title.setAttribute('data-provider-title', '');
    title.textContent = trim(provider.name) || (MAX_PROVIDERS_FALLBACK_LABEL + ' ' + (index + 1));
    var removeProvider = make('button', '', 'Remove');
    removeProvider.type = 'button';
    removeProvider.setAttribute('data-provider-remove', '');
    head.appendChild(title);
    head.appendChild(removeProvider);
    card.appendChild(head);

    var nameLabel = make('label', '', 'Name');
    var nameInput = make('input');
    nameInput.type = 'text';
    nameInput.setAttribute('data-provider-field', 'name');
    nameInput.maxLength = 80;
    nameInput.placeholder = 'Provider name';
    nameInput.value = provider.name || '';
    nameLabel.appendChild(nameInput);
    card.appendChild(nameLabel);

    var endpointLabel = make('label', '', 'Endpoint URL');
    var endpointInput = make('input');
    endpointInput.type = 'url';
    endpointInput.setAttribute('data-provider-field', 'endpoint');
    endpointInput.autocapitalize = 'none';
    endpointInput.spellcheck = false;
    endpointInput.placeholder = 'https://example.com/v1';
    endpointInput.value = provider.endpoint || '';
    endpointLabel.appendChild(endpointInput);
    card.appendChild(endpointLabel);

    var keyLabel = make('label', '', 'API Key');
    var keyInput = make('input');
    keyInput.type = 'password';
    keyInput.setAttribute('data-provider-field', 'apiKey');
    keyInput.autocomplete = 'off';
    keyInput.placeholder = provider.hasApiKey === true ? 'Saved API key (hidden). Type to replace.' : 'sk-...';
    keyInput.value = provider.hasApiKey === true ? '' : (provider.apiKey || '');
    keyLabel.appendChild(keyInput);
    card.appendChild(keyLabel);

    var headersDetails = make('details', 'provider-headers-block');
    headersDetails.appendChild(make('summary', '', 'Extra Request Headers'));
    var headersWrap = make('div');
    headersWrap.setAttribute('data-provider-headers', '');
    (provider.headers || []).forEach(function(row, rowIndex) {
      headersWrap.appendChild(renderProviderHeaderRow(provider, row, rowIndex));
    });
    headersDetails.appendChild(headersWrap);
    var addHeader = make('button', '', 'Add header');
    addHeader.type = 'button';
    addHeader.setAttribute('data-provider-add-header', '');
    headersDetails.appendChild(addHeader);
    card.appendChild(headersDetails);

    var modelsLabel = make('label', '', 'Models');
    var modelsInput = make('input');
    modelsInput.type = 'text';
    modelsInput.setAttribute('data-provider-field', 'models');
    modelsInput.autocapitalize = 'none';
    modelsInput.spellcheck = false;
    modelsInput.placeholder = 'Comma-separated model IDs';
    modelsInput.value = parseModelsValue(provider.models).join(', ');
    modelsLabel.appendChild(modelsInput);
    card.appendChild(modelsLabel);

    var refreshRow = make('div', 'provider-refresh-row');
    var refreshButton = make('button', '', 'Refresh Models');
    refreshButton.type = 'button';
    refreshButton.setAttribute('data-provider-refresh', '');
    var testButton = make('button', '', 'Test');
    testButton.type = 'button';
    testButton.setAttribute('data-provider-test', '');
    var status = make('span', 'provider-status' + (provider._statusError ? ' error' : (provider._status ? ' ok' : '')));
    status.setAttribute('data-provider-status', '');
    status.setAttribute('role', 'status');
    status.textContent = provider._status || '';
    refreshRow.appendChild(refreshButton);
    refreshRow.appendChild(testButton);
    refreshRow.appendChild(status);
    card.appendChild(refreshRow);
    return card;
  }

  function renderProviders() {
    if (!refs.providersList) { return; }
    clear(refs.providersList);
    state.providers.forEach(function(provider, index) {
      refs.providersList.appendChild(renderProviderCard(provider, index));
    });
    if (refs.providerStatus) { refs.providerStatus.textContent = state.providerMessage || ''; }
  }

  function decodeModelValue(value) {
    try {
      var parsed = JSON.parse(value);
      if (Array.isArray(parsed) && parsed.length === 2) {
        return { providerId: String(parsed[0]), model: String(parsed[1]) };
      }
    } catch (e) {}
    return null;
  }

  function updateProviderSummary() {
    if (!refs.modelSelect || !refs.providerSummary) { return; }
    var option = refs.modelSelect.options[refs.modelSelect.selectedIndex];
    var label = option && option.parentNode && option.parentNode.label ? option.parentNode.label : '';
    refs.providerSummary.textContent = option && option.value ? label : 'Set up';
  }

  function syncModelCompatibility() {
    var select = refs.modelCompatibility;
    var provider;
    var model;
    var profile;
    var value = 'auto';
    if (!select) { return; }
    provider = findProvider(state.providers, trim(state.values.MainProviderId));
    model = trim(state.values.Model);
    if (provider && model && providerModels(provider).indexOf(model) !== -1) {
      provider.modelProfiles = provider.modelProfiles || {};
      profile = provider.modelProfiles[model];
      if (profile && COMPATIBILITY_VALUES[profile.compatibility]) {
        value = profile.compatibility;
      }
      select.disabled = false;
    } else {
      select.disabled = true;
    }
    select.value = value;
  }

  function setModelCompatibility(value) {
    var provider;
    var model;
    var profile;
    if (!COMPATIBILITY_VALUES[value]) { syncModelCompatibility(); return; }
    provider = findProvider(state.providers, trim(state.values.MainProviderId));
    model = trim(state.values.Model);
    if (!provider || !model || providerModels(provider).indexOf(model) === -1) {
      syncModelCompatibility();
      return;
    }
    provider.modelProfiles = provider.modelProfiles || {};
    profile = provider.modelProfiles[model] || {};
    profile.compatibility = value;
    provider.modelProfiles[model] = profile;
    syncModelCompatibility();
  }

  function renderModelChoice() {
    if (!refs.modelSelect) { return; }
    var select = refs.modelSelect;
    var list = state.providers;
    var selectedProvider = trim(state.values.MainProviderId);
    var selectedModel = trim(state.values.Model);
    var entries = [];
    var chosen = null;
    var placeholder;
    clear(select);
    list.forEach(function(provider, index) {
      var models = providerModels(provider);
      if (!models.length) { return; }
      var group = make('optgroup');
      group.label = trim(provider.name) || ('Provider ' + (index + 1));
      models.forEach(function(model) {
        var option = make('option', '', model);
        var providerId = String(provider.id || '');
        option.value = JSON.stringify([providerId, model]);
        group.appendChild(option);
        entries.push({ providerId: providerId, model: model, option: option, group: group });
        if (providerId === selectedProvider && model === selectedModel) {
          entries[entries.length - 1].selected = true;
        }
      });
      select.appendChild(group);
    });
    if (!entries.length) {
      var none = make('option', '', 'No saved models');
      none.value = '';
      select.appendChild(none);
      select.disabled = true;
      refs.modelStatus.textContent = list.length ? 'Add model IDs to a provider above.' : 'Add a provider above first.';
      refs.providerSummary.textContent = 'Set up';
      syncModelCompatibility();
      return;
    }
    select.disabled = false;
    var i;
    for (i = 0; i < entries.length; i += 1) {
      if (entries[i].providerId === selectedProvider && entries[i].model === selectedModel) {
        chosen = entries[i];
        break;
      }
    }
    if (!chosen) {
      placeholder = make('option', '', 'Choose a model');
      placeholder.value = '';
      select.insertBefore(placeholder, select.firstChild);
      Array.prototype.forEach.call(select.options, function(option) { option.selected = false; });
      placeholder.selected = true;
      select.value = '';
      if (findProvider(list, selectedProvider)) {
        refs.modelStatus.textContent = 'Choose a saved model for this provider.';
      } else {
        refs.modelStatus.textContent = 'Choose a saved model from a provider.';
      }
      refs.providerSummary.textContent = 'Choose model';
      syncModelCompatibility();
      return;
    }
    Array.prototype.forEach.call(select.options, function(option) { option.selected = false; });
    chosen.option.selected = true;
    select.value = chosen.option.value;
    refs.modelStatus.textContent = '';
    updateProviderSummary();
    syncModelCompatibility();
  }

  function renderChoice(def, resetModel) {
    var list = state.providers;
    var providerKey = def.providerKey;
    var modelKey = def.modelKey;
    var selected = trim(state.values[providerKey]);
    var selectedExists = !!findProvider(list, selected);
    var provider;
    var models;
    var current;
    var missingOption;
    clear(def.providerSelect);
    if (def.allowNone) {
      var noneOption = make('option', '', 'None');
      noneOption.value = '';
      def.providerSelect.appendChild(noneOption);
    }
    if (selected && !selectedExists) {
      missingOption = make('option', '', 'Choose a provider');
      missingOption.value = selected;
      def.providerSelect.appendChild(missingOption);
    } else if (!selected && !def.allowNone && list.length) {
      missingOption = make('option', '', 'Choose a provider');
      missingOption.value = '';
      def.providerSelect.appendChild(missingOption);
    }
    list.forEach(function(item, index) {
      var option = make('option', '', trim(item.name) || ('Provider ' + (index + 1)));
      option.value = String(item.id || '');
      def.providerSelect.appendChild(option);
    });
    def.providerSelect.value = selected;
    if (def.providerSelect.value !== selected && !selected && def.allowNone) { def.providerSelect.value = ''; }
    provider = findProvider(list, selected);
    models = provider ? providerModels(provider) : [];
    current = trim(state.values[modelKey]);
    if (resetModel && provider && selected) {
      var firstModel = models.length ? models[0] : '';
      if (current !== firstModel) {
        current = firstModel;
        state.values[modelKey] = current;
      }
    }
    clear(def.modelSelect);
    var customOption = make('option', '', models.length ? 'Custom model...' : 'No saved models');
    customOption.value = '';
    def.modelSelect.appendChild(customOption);
    models.forEach(function(model) {
      var option = make('option', '', model);
      option.value = model;
      def.modelSelect.appendChild(option);
    });
    def.modelSelect.disabled = !models.length;
    def.modelSelect.value = models.indexOf(current) !== -1 ? current : '';
    def.modelSelectRow.hidden = !models.length;
    def.modelInput.value = current;
    def.modelInput.disabled = provider ? false : (def.allowNone ? false : !list.length);
    def.providerSelect.disabled = !list.length && !def.allowNone;
    if (!list.length) {
      def.status.textContent = 'Add a provider above first.';
    } else if (selected && !provider) {
      def.status.textContent = 'Choose a saved provider.';
    } else {
      def.status.textContent = '';
    }
  }

  function refreshSelectors() {
    renderModelChoice();
    Object.keys(refs.choices).forEach(function(providerKey) {
      renderChoice(refs.choices[providerKey], false);
    });
  }

  function renderStaticAll() {
    syncStaticFields();
  }

  function renderPluginList() {
    if (!refs.pluginList) { return; }
    capturePluginExpanded();
    clear(refs.pluginList);
    var groups = [];
    var byPlugin = {};
    function groupFor(plugin, pluginName) {
      var existing = byPlugin[plugin];
      if (existing) {
        if ((!existing.name || existing.name === 'Unavailable plugin') && pluginName) { existing.name = pluginName; }
        return existing;
      }
      var details = make('details', 'plugin-source-group');
      details.setAttribute('data-plugin-group', plugin);
      details.open = state.pluginExpanded[plugin] === true;
      details.addEventListener('toggle', function() {
        state.pluginExpanded[plugin] = !!details.open;
      });
      var summary = make('summary', 'plugin-source-group-title');
      var name = make('span', 'plugin-source-group-name', pluginName || 'Unavailable plugin');
      var counts = make('span', 'plugin-plugin-counts');
      var sourceCount = make('span', 'plugin-plugin-count plugin-count-sources', '0/0 sources');
      var actionCount = make('span', 'plugin-plugin-count plugin-count-actions', '0/0 actions');
      counts.appendChild(sourceCount);
      counts.appendChild(doc.createTextNode(' '));
      counts.appendChild(actionCount);
      summary.appendChild(name);
      summary.appendChild(counts);
      var rows = make('div', 'plugin-source-rows');
      details.appendChild(summary);
      details.appendChild(rows);
      var group = {
        plugin: plugin,
        name: pluginName || 'Unavailable plugin',
        details: details,
        rows: rows,
        sourceCount: sourceCount,
        actionCount: actionCount,
        sourceDetails: null,
        actionDetails: null
      };
      byPlugin[plugin] = group;
      groups.push(group);
      refs.pluginList.appendChild(details);
      return group;
    }
    function countFor(plugin) {
      var result = { sourcesSelected: 0, sourcesTotal: 0, actionsSelected: 0, actionsTotal: 0 };
      state.sources.forEach(function(source) {
        if (source.plugin === plugin) { result.sourcesTotal += 1; }
      });
      state.actions.forEach(function(action) {
        if (action.plugin === plugin) { result.actionsTotal += 1; }
      });
      state.pluginSources.forEach(function(choice) {
        if (choice.plugin !== plugin) { return; }
        result.sourcesSelected += 1;
        if (!state.sources.some(function(source) {
          return source.plugin === choice.plugin && source.category === choice.category && source.item === choice.item;
        })) { result.sourcesTotal += 1; }
      });
      state.pluginActions.forEach(function(choice) {
        if (choice.plugin !== plugin) { return; }
        result.actionsSelected += 1;
        if (!state.actions.some(function(action) {
          return action.plugin === choice.plugin && action.action === choice.action;
        })) { result.actionsTotal += 1; }
      });
      return result;
    }
    function sourceSelected(source) {
      return state.pluginSources.some(function(choice) {
        return choice.plugin === source.plugin && choice.category === source.category && choice.item === source.item;
      });
    }
    function actionSelected(action) {
      var found = null;
      state.pluginActions.some(function(choice) {
        if (choice.plugin === action.plugin && choice.action === action.action) { found = choice; return true; }
        return false;
      });
      return found;
    }
    function ensureSourceDetails(group) {
      if (group.sourceDetails) { return group.sourceDetails; }
      var details = make('details', 'plugin-source-details');
      details.appendChild(make('summary', '', 'Source details'));
      var list = make('ul', 'plugin-source-detail-list');
      details.appendChild(list);
      group.details.appendChild(details);
      group.sourceDetails = list;
      return list;
    }
    function ensureActionDetails(group) {
      if (group.actionDetails) { return group.actionDetails; }
      var details = make('details', 'plugin-source-details');
      details.appendChild(make('summary', '', 'Action details'));
      var list = make('ul', 'plugin-source-detail-list');
      details.appendChild(list);
      group.details.appendChild(details);
      group.actionDetails = list;
      return list;
    }

    state.sources.forEach(function(source, sourceIndex) {
      var group = groupFor(source.plugin, source.pluginName);
      var selected = sourceSelected(source);
      var row = make('label', 'plugin-source-row');
      row.appendChild(make('span', 'plugin-source-title', humanize(source.item)));
      var switchWrap = make('span', 'plugin-source-switch');
      var checkbox = make('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selected;
      checkbox.setAttribute('data-plugin-index', String(sourceIndex));
      checkbox.setAttribute('data-plugin-kind', 'sources');
      checkbox.setAttribute('aria-label', 'Enable ' + source.pluginName + ': ' + humanize(source.item));
      switchWrap.appendChild(checkbox);
      switchWrap.appendChild(make('span', 'plugin-source-track'));
      row.appendChild(switchWrap);
      group.rows.appendChild(row);
      var detailList = ensureSourceDetails(group);
      if (!group.hasUuidDetail) {
        detailList.appendChild(make('li', '', 'Plugin UUID: ' + source.plugin));
        group.hasUuidDetail = true;
      }
      var detail = make('li', '', source.category + ' / ' + source.item + ': ' +
        (source.properties.length ? source.properties.join(', ') : 'No properties listed'));
      detail.setAttribute('data-source-key', keyForSource(source));
      detailList.appendChild(detail);
    });

    state.pluginSources.forEach(function(choice) {
      var available = state.sources.some(function(source) {
        return source.plugin === choice.plugin && source.category === choice.category && source.item === choice.item;
      });
      if (available) { return; }
      var group = groupFor(choice.plugin, 'Unavailable plugin');
      var row = make('div', 'plugin-source-unavailable');
      row.setAttribute('data-unavailable-key', keyForSource(choice));
      row.appendChild(make('span', 'plugin-source-title', humanize(choice.item)));
      row.appendChild(make('span', 'plugin-source-unavailable-label', 'Unavailable'));
      var remove = make('button', 'plugin-source-remove', 'Remove');
      remove.type = 'button';
      remove.setAttribute('data-plugin-remove', keyForSource(choice));
      remove.setAttribute('data-plugin-kind', 'sources');
      remove.setAttribute('aria-label', 'Remove unavailable source ' + choice.category + ' / ' + choice.item);
      row.appendChild(remove);
      group.rows.appendChild(row);
      var detailList = ensureSourceDetails(group);
      if (!group.hasUuidDetail) {
        detailList.appendChild(make('li', '', 'Plugin UUID: ' + choice.plugin));
        group.hasUuidDetail = true;
      }
      var detail = make('li', '', choice.category + ' / ' + choice.item + ' (unavailable)');
      detail.setAttribute('data-source-key', keyForSource(choice));
      detailList.appendChild(detail);
    });

    state.actions.forEach(function(action, actionIndex) {
      var group = groupFor(action.plugin, action.pluginName);
      if (group.rows.children.length && !group.dividerAdded) {
        group.rows.appendChild(make('hr', 'plugin-divider'));
        group.dividerAdded = true;
      }
      var selected = actionSelected(action);
      var row = make('div', 'plugin-source-row plugin-action-row');
      row.setAttribute('data-action-row', '');
      row.appendChild(make('span', 'plugin-source-title', humanize(action.action)));
      var controls = make('div', 'plugin-action-controls');
      var askLabel = make('label', 'plugin-action-ask-first');
      askLabel.setAttribute('data-ask-first-control', '');
      askLabel.hidden = !selected;
      askLabel.title = 'Require Confirm or Deny on watch before this action runs.';
      askLabel.appendChild(make('span', 'plugin-ask-first-text', 'Ask first'));
      var askSwitch = make('span', 'plugin-source-switch');
      var askCheckbox = make('input');
      askCheckbox.type = 'checkbox';
      askCheckbox.checked = !!(selected && selected.confirm === true);
      askCheckbox.disabled = !selected;
      askCheckbox.setAttribute('data-ask-first-index', String(actionIndex));
      askCheckbox.setAttribute('data-plugin-kind', 'actions');
      askCheckbox.setAttribute('aria-label', 'Ask before ' + action.pluginName + ': ' + action.action);
      askSwitch.appendChild(askCheckbox);
      askSwitch.appendChild(make('span', 'plugin-source-track'));
      askLabel.appendChild(askSwitch);
      controls.appendChild(askLabel);
      var enableLabel = make('label', 'plugin-source-switch plugin-action-enable');
      var enableCheckbox = make('input');
      enableCheckbox.type = 'checkbox';
      enableCheckbox.checked = !!selected;
      enableCheckbox.setAttribute('data-plugin-index', String(actionIndex));
      enableCheckbox.setAttribute('data-plugin-kind', 'actions');
      enableCheckbox.setAttribute('aria-label', 'Enable ' + action.pluginName + ': ' + humanize(action.action));
      enableLabel.appendChild(enableCheckbox);
      enableLabel.appendChild(make('span', 'plugin-source-track'));
      controls.appendChild(enableLabel);
      row.appendChild(controls);
      group.rows.appendChild(row);
      var detailList = ensureActionDetails(group);
      if (!group.hasUuidDetail) {
        detailList.appendChild(make('li', '', 'Plugin UUID: ' + action.plugin));
        group.hasUuidDetail = true;
      }
      var detail = make('li', '', 'Action ID: ' + action.action + '. ' + action.description + ' Arguments: ' +
        (action.arguments.length ? action.arguments.join(', ') : 'none'));
      detail.setAttribute('data-source-key', keyForAction(action));
      detailList.appendChild(detail);
    });

    state.pluginActions.forEach(function(choice) {
      var available = state.actions.some(function(action) {
        return action.plugin === choice.plugin && action.action === choice.action;
      });
      if (available) { return; }
      var group = groupFor(choice.plugin, 'Unavailable plugin');
      if (group.rows.children.length && !group.dividerAdded) {
        // no divider needed for action-only groups
      }
      var row = make('div', 'plugin-source-unavailable');
      row.setAttribute('data-unavailable-key', keyForAction(choice));
      row.appendChild(make('span', 'plugin-source-title', humanize(choice.action)));
      row.appendChild(make('span', 'plugin-source-unavailable-label', 'Unavailable'));
      var remove = make('button', 'plugin-source-remove', 'Remove');
      remove.type = 'button';
      remove.setAttribute('data-plugin-remove', keyForAction(choice));
      remove.setAttribute('data-plugin-kind', 'actions');
      remove.setAttribute('aria-label', 'Remove unavailable action ' + choice.action);
      row.appendChild(remove);
      group.rows.appendChild(row);
      var detailList = ensureActionDetails(group);
      if (!group.hasUuidDetail) {
        detailList.appendChild(make('li', '', 'Plugin UUID: ' + choice.plugin));
        group.hasUuidDetail = true;
      }
      var detail = make('li', '', 'Action ID: ' + choice.action + ' (unavailable)');
      detail.setAttribute('data-source-key', keyForAction(choice));
      detailList.appendChild(detail);
    });

    groups.forEach(function(group) {
      var counts = countFor(group.plugin);
      group.sourceCount.textContent = counts.sourcesSelected + '/' + counts.sourcesTotal + ' sources';
      group.actionCount.textContent = counts.actionsSelected + '/' + counts.actionsTotal + ' actions';
    });
    updatePluginStatuses();
  }

  function pluginStatusText(kind, count, catalogueLength, catalogueStatus) {
    var normal = kind === 'sources' ? 'Pebble plugin sources available' : 'Pebble plugin actions available';
    var parts = [count + ' of ' + MAX_PLUGIN_ENABLED + ' selected.'];
    var status = catalogueStatus || '';
    if (status === normal) {
      status = '';
    } else if (status.indexOf(normal) === 0) {
      status = status.substring(normal.length).replace(/^[\s.;:,\-]+/, '');
    }
    if (status) { parts.push(status); }
    if (!catalogueLength && !status) {
      parts.push(kind === 'sources' ? 'Plugin source catalogue unavailable on this phone.' : 'Plugin action catalogue unavailable on this phone.');
    }
    if (state.pluginMessageKind === kind && state.pluginMessage) { parts.push(state.pluginMessage); }
    return parts.join(' ');
  }

  function updatePluginStatuses() {
    if (refs.pluginSourceStatus) {
      var sourceText = pluginStatusText('sources', state.pluginSources.length, state.sources.length, state.sourceStatus);
      refs.pluginSourceStatus.textContent = sourceText;
      refs.pluginSourceStatus.className = 'plugin-sources-status' + (state.pluginMessageKind === 'sources' && state.pluginMessageError ? ' error' : '');
    }
    if (refs.pluginActionStatus) {
      var actionText = pluginStatusText('actions', state.pluginActions.length, state.actions.length, state.actionStatus);
      refs.pluginActionStatus.textContent = actionText;
      refs.pluginActionStatus.className = 'plugin-sources-status' + (state.pluginMessageKind === 'actions' && state.pluginMessageError ? ' error' : '');
    }
  }

  function renderMcpHeaderRow(server, header, index) {
    var row = make('div', 'mcp-header-row');
    row.setAttribute('data-mcp-header-row', '');
    row.setAttribute('data-mcp-header-index', String(index));
    var nameLabel = make('label');
    nameLabel.appendChild(make('span', 'mcp-label', 'Header Name'));
    var nameInput = make('input');
    nameInput.type = 'text';
    nameInput.setAttribute('data-mcp-header-field', 'name');
    nameInput.placeholder = 'X-API-Key';
    nameInput.autocapitalize = 'none';
    nameInput.spellcheck = false;
    nameInput.value = header.name || '';
    nameLabel.appendChild(nameInput);
    var valueLabel = make('label');
    valueLabel.appendChild(make('span', 'mcp-label', 'Header Value'));
    var valueInput = make('input');
    valueInput.type = 'password';
    valueInput.setAttribute('data-mcp-header-field', 'value');
    valueInput.placeholder = header.hasValue === true ? 'Saved value (hidden). Type to replace.' : 'Secret value';
    valueInput.autocomplete = 'off';
    valueInput.value = header.hasValue === true ? '' : (header.value || '');
    valueLabel.appendChild(valueInput);
    var remove = make('button', 'mcp-delete', '- Delete Header');
    remove.type = 'button';
    remove.setAttribute('data-mcp-header-delete', '');
    row.appendChild(nameLabel);
    row.appendChild(valueLabel);
    row.appendChild(remove);
    return row;
  }

  function renderMcpCard(server, index) {
    var card = make('div', 'mcp-server');
    card.setAttribute('data-mcp-server', '');
    card.setAttribute('data-mcp-server-index', String(index));
    var header = make('div', 'mcp-server-header');
    header.appendChild(make('span', 'mcp-server-title', 'Server ' + (index + 1)));
    var deleteButton = make('button', 'mcp-delete', '- Delete');
    deleteButton.type = 'button';
    deleteButton.setAttribute('data-mcp-delete', '');
    header.appendChild(deleteButton);
    card.appendChild(header);

    var enabledLabel = make('label', 'mcp-enabled');
    enabledLabel.appendChild(make('span', '', 'Enabled'));
    var enabled = make('input');
    enabled.type = 'checkbox';
    enabled.setAttribute('data-mcp-field', 'enabled');
    enabled.checked = !!server.enabled;
    enabledLabel.appendChild(enabled);
    card.appendChild(enabledLabel);

    function textField(field, label, placeholder, type, attrs) {
      var wrap = make('label');
      wrap.appendChild(make('span', 'mcp-label', label));
      var input = make('input');
      input.type = type || 'text';
      input.setAttribute('data-mcp-field', field);
      input.placeholder = placeholder || '';
      if (attrs && attrs.autocapitalize) { input.autocapitalize = attrs.autocapitalize; }
      if (attrs && attrs.spellcheck === false) { input.spellcheck = false; }
      if (attrs && attrs.autocomplete) { input.autocomplete = attrs.autocomplete; }
      if (attrs && attrs.min !== undefined) { input.min = String(attrs.min); }
      if (attrs && attrs.step !== undefined) { input.step = String(attrs.step); }
      var canShowValue = true;
      if (field === 'authorization') {
        canShowValue = !authHasMarker(server);
        input.placeholder = canShowValue ? (placeholder || 'Optional OAuth token') : 'Saved token (hidden). Type to replace.';
        input.value = canShowValue ? (server.authorization || '') : '';
      } else {
        input.value = server[field] === undefined || server[field] === null ? '' : String(server[field]);
      }
      wrap.appendChild(input);
      card.appendChild(wrap);
      return input;
    }

    textField('label', 'Label', 'deepwiki', 'text', {});
    textField('url', 'URL', 'https://example.com/mcp', 'url', {});
    textField('description', 'Description', 'What this server helps with', 'text', {});
    textField('allowedTools', 'Allowed Tools', 'ask_question,read_wiki_structure', 'text', {});
    textField('readOnlyTools', 'Independent Read-Only Tools', 'lookup,search', 'text', {});
    card.appendChild(make('p', '', 'Only list trusted tools that can run in parallel without changing data. Leave blank for serial calls.'));
    textField('maxToolCalls', 'Max Tool Calls', 'Global only', 'number', { min: 0, step: 1 });
    textField('authorization', 'Auth Token', 'Optional OAuth token', 'password', { autocomplete: 'off' });

    var headerList = make('div', 'mcp-header-list');
    headerList.setAttribute('data-mcp-header-list', '');
    (server.headers || []).forEach(function(row, rowIndex) {
      headerList.appendChild(renderMcpHeaderRow(server, row, rowIndex));
    });
    card.appendChild(headerList);
    var addHeader = make('button', 'mcp-add', '+ Add Custom Header');
    addHeader.type = 'button';
    addHeader.setAttribute('data-mcp-header-add', '');
    card.appendChild(addHeader);

    var actions = make('div', 'mcp-server-actions');
    var testButton = make('button', '', 'Test MCP');
    testButton.type = 'button';
    testButton.setAttribute('data-mcp-test', '');
    actions.appendChild(testButton);
    card.appendChild(actions);
    var status = make('p', 'mcp-server-status' + (server._statusError ? ' error' : (server._statusOk ? ' ok' : '')));
    status.setAttribute('data-mcp-status', '');
    status.setAttribute('role', 'status');
    status.textContent = server._status || '';
    card.appendChild(status);
    return card;
  }

  function renderMcpList() {
    if (!refs.mcpList) { return; }
    clear(refs.mcpList);
    state.mcpServers.forEach(function(server, index) {
      refs.mcpList.appendChild(renderMcpCard(server, index));
    });
  }

  function renderMemories() {
    if (!refs.memoryList) { return; }
    clear(refs.memoryList);
    state.memories.forEach(function(memory, index) {
      var note = make('div', 'memory-note');
      note.setAttribute('data-memory-note', '');
      note.setAttribute('data-memory-id', memory.id);
      note.setAttribute('data-memory-created', String(memory.createdAt));
      note.setAttribute('data-memory-updated', String(memory.updatedAt));
      var textarea = make('textarea');
      textarea.maxLength = 500;
      textarea.setAttribute('data-memory-field', 'text');
      textarea.value = memory.text || '';
      note.appendChild(textarea);
      var remove = make('button', 'memory-delete', '- Delete Note');
      remove.type = 'button';
      remove.setAttribute('data-memory-delete', '');
      remove.setAttribute('data-memory-index', String(index));
      note.appendChild(remove);
      refs.memoryList.appendChild(note);
    });
  }

  function updateMemoryVisibility() {
    setHidden(refs.fields.MemoriesJson, !toBool(state.values.PebbleMemoryToolEnabled));
  }

  function updateExperimentalVisibility() {
    var direct = toBool(state.values.AudioMode);
    var spoken = toBool(state.values.SpokenReplies);
    var transcription = toBool(state.values.CustomTranscription);
    var speech = toBool(state.values.CustomTts);
    setHidden(refs.fields.AudioProviderId, !direct);
    setHidden(refs.fields.SpokenReplies, !direct);
    setHidden(refs.fields.TranscriptionProviderId, !transcription);
    setHidden(refs.fields.TtsProviderId, !speech);
    setHidden(refs.fields.TtsPrompt, !speech);
    var voiceVisible = speech || (direct && spoken);
    setHidden(refs.fields.AudioVoice, !voiceVisible);
    setHidden(refs.fields.ConfirmPlayback, !voiceVisible);
    setHidden(refs.fields.PlaybackVolume, !voiceVisible);
  }

  function renderAll() {
    renderStaticAll();
    renderProviders();
    refreshSelectors();
    renderPluginList();
    renderMcpList();
    renderMemories();
    updateExperimentalVisibility();
    updateMemoryVisibility();
  }

  function buildFlatSettings() {
    var flat = deepClone(state.baseSettings || {});
    delete flat.ConfigAction;
    delete flat.ModelListJson;
    scalarKeys.forEach(function(key) {
      if (key === 'ConfigAction') { return; }
      flat[key] = outputValue(key, state.values[key]);
    });
    flat.ProvidersJson = JSON.stringify(serializeProviders());
    flat.McpServersJson = JSON.stringify(serializeMcpServers());
    flat.MemoriesJson = JSON.stringify(collectMemories());
    flat.PluginSourcesJson = JSON.stringify(state.pluginSources);
    flat.PluginActionsJson = JSON.stringify(state.pluginActions);
    return flat;
  }

  function watchPreviewSettings() {
    var subset = {};
    WATCH_PREVIEW_KEYS.forEach(function(key) {
      subset[key] = outputValue(key, state.values[key]);
    });
    return subset;
  }

  function updateToggleUI() {
    scalarKeys.forEach(function(key) {
      var entry = refs.staticFields[key];
      if (entry && entry.type === 'toggle') { entry.input.checked = toBool(state.values[key]); }
    });
  }

  function handleToggleChange(key) {
    if (syncingToggles) { return; }
    if (['AudioMode', 'SpokenReplies', 'CustomTranscription', 'CustomTts'].indexOf(key) !== -1) {
      syncingToggles = true;
      function setToggle(name, value) {
        if (toBool(state.values[name]) === value) { return; }
        state.values[name] = value;
        var entry = refs.staticFields[name];
        if (entry && entry.input) { entry.input.checked = value; }
      }
      if (key === 'AudioMode') {
        if (toBool(state.values.AudioMode)) {
          setToggle('CustomTranscription', false);
          setToggle('CustomTts', false);
        } else {
          setToggle('SpokenReplies', false);
        }
      } else if (key === 'CustomTranscription') {
        if (toBool(state.values.CustomTranscription)) {
          setToggle('AudioMode', false);
          setToggle('SpokenReplies', false);
        }
      } else if (key === 'SpokenReplies') {
        if (toBool(state.values.SpokenReplies)) {
          setToggle('CustomTts', false);
          setToggle('CustomTranscription', false);
          setToggle('AudioMode', true);
        }
      } else if (key === 'CustomTts') {
        if (toBool(state.values.CustomTts)) {
          setToggle('AudioMode', false);
          setToggle('SpokenReplies', false);
        }
      }
      syncingToggles = false;
      updateExperimentalVisibility();
    }
    if (key === 'PebbleMemoryToolEnabled') {
      updateMemoryVisibility();
    }
  }

  function resetWatchDisplay() {
    WATCH_RESET_KEYS.forEach(function(key) {
      state.values[key] = normalizeLoadedValue(key, defaultFor(key));
      var entry = refs.staticFields[key];
      if (entry) { syncStaticField(entry); }
    });
    setWatchStatus('Watch display defaults restored. Preview or save to apply.', false);
  }

  function copyText(text, callback) {
    var navigatorObject = win.navigator || {};
    var clipboard = navigatorObject.clipboard;
    var finished = false;
    function finish(ok) {
      if (finished) { return; }
      finished = true;
      callback(!!ok);
    }
    function execCopy() {
      var body = doc.body;
      var temporary;
      var copied = false;
      if (!body) { finish(false); return; }
      temporary = doc.createElement('textarea');
      temporary.value = text;
      temporary.setAttribute('readonly', 'readonly');
      temporary.style.position = 'fixed';
      temporary.style.top = '-1000px';
      temporary.style.opacity = '0';
      body.appendChild(temporary);
      try {
        temporary.focus();
        temporary.select();
        copied = typeof doc.execCommand === 'function' && doc.execCommand('copy') !== false;
      } catch (e) {
        copied = false;
      }
      body.removeChild(temporary);
      finish(copied);
    }
    if (clipboard && typeof clipboard.writeText === 'function') {
      try {
        var result = clipboard.writeText(text);
        if (result && typeof result.then === 'function') {
          result.then(function() { finish(true); }, execCopy);
        } else {
          finish(true);
        }
      } catch (e) {
        execCopy();
      }
      return;
    }
    execCopy();
  }

  function selectedManualCopy() {
    try {
      refs.backupTextarea.focus();
      refs.backupTextarea.select();
    } catch (e) {}
    setBackupStatus('Copy failed. Settings JSON is selected; copy it manually.', true);
  }

  async function handleExport() {
    if (state.exporting) { return; }
    state.exporting = true;
    if (refs.exportButton) { refs.exportButton.disabled = true; }
    try {
      var result = await sendRequest({ type: 'export', settings: buildFlatSettings() });
      if (!result || !result.ok) {
        setBackupStatus(result && result.error || 'Could not export settings.', true);
        return;
      }
      var text = JSON.stringify(result.backup, null, 2);
      refs.backupTextarea.value = text;
      copyText(text, function(copied) {
        if (copied) { setBackupStatus('Settings JSON copied to clipboard.', false); }
        else { selectedManualCopy(); }
      });
    } catch (error) {
      setBackupStatus(errorText(error, 'Could not export settings.'), true);
    } finally {
      state.exporting = false;
      if (refs.exportButton) { refs.exportButton.disabled = false; }
    }
  }

  async function handleImport() {
    if (state.importing) { return; }
    var text = trim(refs.backupTextarea.value);
    var parsed;
    if (!text) {
      setBackupStatus('Paste settings JSON to import.', true);
      return;
    }
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      setBackupStatus('Invalid JSON: ' + errorText(error, 'parse error'), true);
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setBackupStatus('Settings JSON must be an object.', true);
      return;
    }
    state.importing = true;
    if (refs.importButton) { refs.importButton.disabled = true; }
    try {
      var result = await sendRequest({ type: 'import', backup: parsed, settings: buildFlatSettings() });
      if (!result || !result.ok) {
        setBackupStatus(result && result.error || 'Could not import settings.', true);
        return;
      }
      if (result.settings && typeof result.settings === 'object') {
        applySettings(result.settings);
      }
      setBackupStatus('Imported settings. Tap Save Settings to apply.', false);
    } catch (error) {
      setBackupStatus(errorText(error, 'Could not import settings.'), true);
    } finally {
      state.importing = false;
      if (refs.importButton) { refs.importButton.disabled = false; }
    }
  }

  async function handleSave(event) {
    if (event && event.preventDefault) { event.preventDefault(); }
    if (state.saving) { return; }
    state.saving = true;
    var button = refs.saveButton;
    if (button) { button.disabled = true; }
    setSaveStatus('Saving...', false);
    try {
      var result = await sendRequest({ type: 'save', settings: buildFlatSettings() });
      if (!result || !result.ok) {
        setSaveStatus(result && result.error || 'Could not save settings.', true);
        return;
      }
      if (result.settings && typeof result.settings === 'object') {
        applySettings(result.settings);
      } else {
        renderAll();
      }
      setSaveStatus('Settings saved.', false);
      if (win.Pebble && typeof win.Pebble.close === 'function') {
        try { win.Pebble.close(); } catch (e) {}
      }
    } catch (error) {
      setSaveStatus(errorText(error, 'Could not save settings.'), true);
    } finally {
      state.saving = false;
      if (button) { button.disabled = false; }
    }
  }

  async function handleDeleteChats() {
    var confirmed = false;
    try {
      if (typeof win.confirm === 'function') {
        confirmed = win.confirm('Delete all saved chats from this phone?');
      }
    } catch (e) {
      confirmed = false;
    }
    if (!confirmed) { return; }
    setDeleteChatsStatus('Deleting saved chats...', false);
    try {
      var result = await sendRequest({ type: 'deleteChats' });
      if (!result || !result.ok) {
        setDeleteChatsStatus(result && result.error || 'Could not delete saved chats.', true);
        return;
      }
      setDeleteChatsStatus('Deleted all saved chats.', false);
    } catch (error) {
      setDeleteChatsStatus(errorText(error, 'Could not delete saved chats.'), true);
    }
  }

  async function handlePreview(restore) {
    if (state.previewBusy) { return; }
    state.previewBusy = true;
    if (refs.previewButton) { refs.previewButton.disabled = true; }
    if (refs.restoreButton) { refs.restoreButton.disabled = true; }
    setWatchStatus(restore ? 'Ending preview...' : 'Starting preview...', false);
    try {
      var message = restore ? { type: 'restorePreview' } : { type: 'preview', settings: watchPreviewSettings() };
      var result = await sendRequest(message);
      if (!result || !result.ok) {
        setWatchStatus(result && result.error || 'Could not update watch preview.', true);
        return;
      }
      if (result.message) {
        setWatchStatus(result.message, false);
      } else {
        setWatchStatus(restore ? 'Preview ended.' : 'Preview on watch for 15 seconds.', false);
      }
    } catch (error) {
      setWatchStatus(errorText(error, 'Could not update watch preview.'), true);
    } finally {
      state.previewBusy = false;
      if (refs.previewButton) { refs.previewButton.disabled = false; }
      if (refs.restoreButton) { refs.restoreButton.disabled = false; }
    }
  }

  function mergeProviderMetadata(provider, metadata) {
    var source = metadata;
    var keys;
    var i;
    var model;
    var incoming;
    var profile;
    if (typeof source === 'string') {
      try { source = JSON.parse(source); } catch (e) { source = null; }
    }
    if (!source || typeof source !== 'object' || Array.isArray(source)) { return; }
    keys = Object.keys(source).slice(0, 500);
    for (i = 0; i < keys.length; i += 1) {
      model = trim(keys[i]);
      if (!model || !hasOwn(source, keys[i])) { continue; }
      incoming = normalizeProfileValue(source[keys[i]]);
      if (!Object.keys(incoming).length) { continue; }
      provider.modelProfiles = provider.modelProfiles || {};
      profile = provider.modelProfiles[model] || {};
      if (incoming.compatibility) { profile.compatibility = incoming.compatibility; }
      if (incoming.contextWindow) { profile.contextWindow = incoming.contextWindow; }
      if (incoming.nativeToolsSupported === true || incoming.nativeToolsSupported === false) {
        profile.nativeToolsSupported = incoming.nativeToolsSupported;
      }
      if (Object.keys(profile).length) { provider.modelProfiles[model] = profile; }
    }
  }

  async function refreshProviderModels(provider, button) {
    if (!provider) { return; }
    if (button) { button.disabled = true; }
    setProviderStatus(provider, 'Fetching models...', false);
    try {
      var result = await sendRequest({ type: 'models', provider: serializeProvider(provider), model: '' });
      if (!result || !result.ok) {
        setProviderStatus(provider, result && result.error || 'Could not fetch models. Check the endpoint and API key.', true);
        return;
      }
      var models = Array.isArray(result.models) ? parseModelsValue(result.models) : [];
      if (models.length) {
        provider.models = models;
        mergeProviderMetadata(provider, result.metadata || result.modelMetadata || result.modelInfo);
        var card = refs.providersList.querySelector('[data-provider="' + cssEscape(provider.id) + '"]');
        var modelsInput = card && card.querySelector('[data-provider-field="models"]');
        if (modelsInput) { modelsInput.value = models.join(', '); }
        refreshSelectors();
        setProviderStatus(provider, result.message || (models.length + (models.length === 1 ? ' model loaded.' : ' models loaded.')), false);
      } else {
        setProviderStatus(provider, result.message || 'No models found. Enter model IDs manually.', false);
      }
    } catch (error) {
      setProviderStatus(provider, errorText(error, 'Could not fetch models.'), true);
    } finally {
      if (button) { button.disabled = false; }
    }
  }

  async function testProviderConnection(provider, button) {
    if (!provider) { return; }
    if (button) { button.disabled = true; }
    setProviderStatus(provider, 'Testing...', false);
    var models = providerModels(provider);
    var model = models.length ? models[0] : '';
    if (trim(state.values.MainProviderId) === String(provider.id || '') && trim(state.values.Model)) {
      model = trim(state.values.Model);
    }
    try {
      var result = await sendRequest({ type: 'testProvider', provider: serializeProvider(provider), model: model });
      if (!result || !result.ok) {
        setProviderStatus(provider, result && result.error || 'Provider test failed.', true);
        return;
      }
      setProviderStatus(provider, result.message || 'Provider connection succeeded.', false);
    } catch (error) {
      setProviderStatus(provider, errorText(error, 'Provider test failed.'), true);
    } finally {
      if (button) { button.disabled = false; }
    }
  }

  async function loadVoices(button) {
    var direct = toBool(state.values.AudioMode);
    var spoken = toBool(state.values.SpokenReplies);
    var speech = toBool(state.values.CustomTts);
    var providerKey = speech ? 'TtsProviderId' : 'AudioProviderId';
    var modelKey = speech ? 'TtsModel' : 'AudioModel';
    if (!speech && !(direct && spoken)) {
      setVoiceStatus('Enable Spoken Replies or Custom Text-to-Speech first.', true);
      return;
    }
    var provider = findProvider(state.providers, trim(state.values[providerKey]));
    if (!provider) {
      setVoiceStatus('Choose a saved provider and model first.', true);
      return;
    }
    if (button) { button.disabled = true; }
    setVoiceStatus('Loading voices...', false);
    try {
      var result = await sendRequest({
        type: 'voices', provider: serializeProvider(provider), model: trim(state.values[modelKey])
      });
      if (!result || !result.ok) {
        setVoiceStatus(result && result.error || 'Could not load voices.', true);
        return;
      }
      var voices = Array.isArray(result.voices) ? result.voices.filter(function(voice) { return typeof voice === 'string'; }) : [];
      if (refs.voiceList) {
        clear(refs.voiceList);
        voices.forEach(function(voice) {
          var option = make('option');
          option.value = voice;
          refs.voiceList.appendChild(option);
        });
      }
      if (result.message) {
        setVoiceStatus(result.message, false);
      } else if (voices.length) {
        setVoiceStatus(voices.length + (voices.length === 1 ? ' voice loaded.' : ' voices loaded.'), false);
      } else {
        setVoiceStatus('No voices found. Leave blank for the provider default.', false);
      }
    } catch (error) {
      setVoiceStatus(errorText(error, 'Could not load voices.'), true);
    } finally {
      if (button) { button.disabled = false; }
    }
  }

  async function testMcpServer(server, button) {
    if (!server) { return; }
    if (button) { button.disabled = true; }
    setMcpStatus(server, 'Testing...', false);
    try {
      var result = await sendRequest({ type: 'testMcp', server: serializeMcpServer(server) });
      if (!result || !result.ok) {
        setMcpStatus(server, result && result.error || 'MCP test failed.', true);
        return;
      }
      var tools = Array.isArray(result.tools) ? result.tools.filter(function(tool) { return typeof tool === 'string'; }) : [];
      var message;
      if (result.message) {
        message = result.message;
      } else if (tools.length) {
        message = tools.length + (tools.length === 1 ? ' tool: ' : ' tools: ') + tools.join(', ');
      } else {
        message = 'Connected. No tools reported.';
      }
      setMcpStatus(server, message, false);
    } catch (error) {
      setMcpStatus(server, errorText(error, 'MCP test failed.'), true);
    } finally {
      if (button) { button.disabled = false; }
    }
  }

  async function refreshCatalogue(button) {
    if (button) { button.disabled = true; }
    state.pluginMessage = '';
    state.pluginMessageError = false;
    state.pluginMessageKind = '';
    try {
      var result = await sendRequest({ type: 'catalogue' });
      if (!result || !result.ok) {
        state.pluginMessageKind = 'sources';
        state.pluginMessage = result && result.error || 'Could not refresh plugin catalogue.';
        state.pluginMessageError = true;
        updatePluginStatuses();
        return;
      }
      state.sources = normalizeCatalogueSources(result.sources);
      state.actions = normalizeCatalogueActions(result.actions);
      state.sourceStatus = typeof result.sourceStatus === 'string' ? result.sourceStatus : '';
      state.actionStatus = typeof result.actionStatus === 'string' ? result.actionStatus : '';
      renderPluginList();
    } catch (error) {
      state.pluginMessageKind = 'sources';
      state.pluginMessage = errorText(error, 'Could not refresh plugin catalogue.');
      state.pluginMessageError = true;
      updatePluginStatuses();
    } finally {
      if (button) { button.disabled = false; }
    }
  }

  function onStaticInput(event) {
    var target = event.target;
    if (!target || !target.getAttribute) { return; }
    var key = target.getAttribute('data-message-key');
    if (!key || !metaByKey[key]) { return; }
    state.values[key] = readDomValue(key, target);
    if (event.type === 'change') { handleToggleChange(key); }
  }

  function findProviderCard(target) {
    var card = closestAttr(target, 'data-provider');
    if (!card || !refs.providersList || !refs.providersList.contains(card)) { return null; }
    var id = card.getAttribute('data-provider');
    for (var i = 0; i < state.providers.length; i += 1) {
      if (String(state.providers[i].id || '') === id) { return { card: card, provider: state.providers[i], index: i }; }
    }
    return null;
  }

  function onProviderInput(event) {
    var target = event.target;
    if (!target || !target.getAttribute) { return; }
    if (!refs.providersList || !refs.providersList.contains(target)) { return; }
    var found = findProviderCard(target);
    if (!found) { return; }
    var provider = found.provider;
    var card = found.card;
    var field = target.getAttribute('data-provider-field');
    if (field) {
      if (field === 'apiKey') {
        provider.apiKey = target.value;
        if (provider.hasApiKey === true) {
          delete provider.hasApiKey;
          target.placeholder = 'sk-...';
        }
        return;
      }
      if (field === 'name') {
        provider.name = target.value;
        var title = card.querySelector('[data-provider-title]');
        if (title) { title.textContent = trim(target.value) || 'Provider'; }
        refreshSelectors();
        return;
      }
      if (field === 'endpoint') {
        provider.endpoint = target.value;
        return;
      }
      if (field === 'models') {
        provider.models = parseModelsValue(target.value);
        refreshSelectors();
        return;
      }
      return;
    }
    if (target.hasAttribute('data-header-name') || target.hasAttribute('data-header-value')) {
      var rowNode = closestAttr(target, 'data-header-row');
      var rowIndex = rowNode ? parseInt(rowNode.getAttribute('data-header-index'), 10) : -1;
      var row = provider.headers[rowIndex];
      if (!row) { return; }
      if (target.hasAttribute('data-header-name')) {
        row.name = target.value;
      } else {
        row.value = target.value;
        if (row.hasValue === true) {
          delete row.hasValue;
          target.placeholder = 'Value';
        }
      }
    }
  }

  function onMcpInput(event) {
    var target = event.target;
    if (!target || !target.getAttribute) { return; }
    if (!refs.mcpList || !refs.mcpList.contains(target)) { return; }
    var card = closestAttr(target, 'data-mcp-server');
    if (!card) { return; }
    var index = parseInt(card.getAttribute('data-mcp-server-index'), 10);
    var server = state.mcpServers[index];
    if (!server) { return; }
    var field = target.getAttribute('data-mcp-field');
    if (field) {
      if (field === 'enabled') {
        server.enabled = !!target.checked;
      } else if (field === 'authorization') {
        server.authorization = target.value;
        if (clearAuthMarkers(server)) {
          target.placeholder = 'Optional OAuth token';
        }
      } else {
        server[field] = target.value;
      }
      return;
    }
    var headerField = target.getAttribute('data-mcp-header-field');
    if (headerField) {
      var rowNode = closestAttr(target, 'data-mcp-header-row');
      var rowIndex = rowNode ? parseInt(rowNode.getAttribute('data-mcp-header-index'), 10) : -1;
      var row = server.headers[rowIndex];
      if (!row) { return; }
      if (headerField === 'name') {
        row.name = target.value;
      } else if (headerField === 'value') {
        row.value = target.value;
        if (row.hasValue === true) {
          delete row.hasValue;
          target.placeholder = 'Value';
        }
      }
    }
  }

  function onMemoryInput(event) {
    var target = event.target;
    if (!target || !target.getAttribute) { return; }
    if (!refs.memoryList || !refs.memoryList.contains(target)) { return; }
    if (target.getAttribute('data-memory-field') !== 'text') { return; }
    var note = closestAttr(target, 'data-memory-note');
    if (!note) { return; }
    var notes = refs.memoryList.querySelectorAll('[data-memory-note]');
    var index = Array.prototype.indexOf.call(notes, note);
    var memory = state.memories[index];
    if (!memory) { return; }
    memory.text = target.value;
    memory.updatedAt = Date.now();
    note.setAttribute('data-memory-updated', String(memory.updatedAt));
  }

  function setPluginMessage(kind, message, isError) {
    state.pluginMessageKind = kind;
    state.pluginMessage = message || '';
    state.pluginMessageError = !!isError;
    updatePluginStatuses();
  }

  function findSelectedSourceIndex(entry) {
    return state.pluginSources.findIndex(function(choice) {
      return choice.plugin === entry.plugin && choice.category === entry.category && choice.item === entry.item;
    });
  }

  function findSelectedActionIndex(entry) {
    return state.pluginActions.findIndex(function(choice) {
      return choice.plugin === entry.plugin && choice.action === entry.action;
    });
  }

  async function onFormClick(event) {
    var target = event.target;
    if (!target || !target.getAttribute) { return; }
    if (target.id === 'DeleteAllPastChats') { handleDeleteChats(); return; }
    if (target.id === 'ResetWatchDisplay') { resetWatchDisplay(); return; }
    if (target.id === 'preview-watch') { handlePreview(false); return; }
    if (target.id === 'restore-preview') { handlePreview(true); return; }
    if (target.hasAttribute('data-settings-export')) { handleExport(); return; }
    if (target.hasAttribute('data-settings-import')) { handleImport(); return; }
    if (target.hasAttribute('data-load-voices')) { loadVoices(target); return; }
    if (target.hasAttribute('data-plugin-refresh')) { refreshCatalogue(target); return; }
    if (target.hasAttribute('data-provider-add') || target.id === 'add-provider') {
      var newProvider = {
        id: newProviderId(), name: 'Provider ' + (state.providers.length + 1), endpoint: '',
        apiKey: '', headers: [], models: []
      };
      state.providers.push(newProvider);
      renderProviders();
      refreshSelectors();
      var newCard = refs.providersList.querySelector('[data-provider="' + cssEscape(newProvider.id) + '"]');
      var focusInput = newCard && newCard.querySelector('[data-provider-field="name"]');
      if (focusInput && focusInput.focus) { focusInput.focus(); }
      return;
    }

    if (refs.providersList && refs.providersList.contains(target)) {
      var found = findProviderCard(target);
      if (!found) { return; }
      var provider = found.provider;
      var card = found.card;
      if (target.hasAttribute('data-provider-remove')) {
        var removeIndex = state.providers.indexOf(provider);
        if (removeIndex >= 0) { state.providers.splice(removeIndex, 1); }
        renderProviders();
        refreshSelectors();
        return;
      }
      if (target.hasAttribute('data-provider-add-header')) {
        provider.headers = provider.headers || [];
        provider.headers.push({ name: '', value: '' });
        renderProviders();
        return;
      }
      if (target.hasAttribute('data-header-remove')) {
        var rowNode = closestAttr(target, 'data-header-row');
        var rowIndex = rowNode ? parseInt(rowNode.getAttribute('data-header-index'), 10) : -1;
        if (rowIndex >= 0 && provider.headers[rowIndex]) {
          provider.headers.splice(rowIndex, 1);
          renderProviders();
        }
        return;
      }
      if (target.hasAttribute('data-provider-refresh')) {
        refreshProviderModels(provider, target);
        return;
      }
      if (target.hasAttribute('data-provider-test')) {
        testProviderConnection(provider, target);
        return;
      }
      return;
    }

    if (refs.memoryList && refs.memoryList.contains(target) && target.hasAttribute('data-memory-delete')) {
      var delIndex = parseInt(target.getAttribute('data-memory-index'), 10);
      if (delIndex >= 0 && state.memories[delIndex]) {
        state.memories.splice(delIndex, 1);
        renderMemories();
      }
      return;
    }
    if (target.hasAttribute('data-memory-add')) {
      if (state.memories.length >= MAX_MEMORIES) { return; }
      state.memories.push({ id: makeMemoryId(), text: '', createdAt: Date.now(), updatedAt: Date.now() });
      if (refs.memoryDetails) { refs.memoryDetails.open = true; }
      renderMemories();
      var textareas = refs.memoryList.querySelectorAll('[data-memory-field="text"]');
      if (textareas.length && textareas[textareas.length - 1].focus) { textareas[textareas.length - 1].focus(); }
      return;
    }

    if (refs.mcpList && refs.mcpList.contains(target)) {
      var cardNode = closestAttr(target, 'data-mcp-server');
      var serverIndex = cardNode ? parseInt(cardNode.getAttribute('data-mcp-server-index'), 10) : -1;
      var server = state.mcpServers[serverIndex];
      if (target.hasAttribute('data-mcp-add')) {
        state.mcpServers.push(emptyMcpServer());
        renderMcpList();
        return;
      }
      if (!server) { return; }
      if (target.hasAttribute('data-mcp-delete')) {
        state.mcpServers.splice(serverIndex, 1);
        if (!state.mcpServers.length) { state.mcpServers.push(emptyMcpServer()); }
        renderMcpList();
        return;
      }
      if (target.hasAttribute('data-mcp-header-add')) {
        server.headers = server.headers || [];
        server.headers.push({ name: '', value: '' });
        renderMcpList();
        return;
      }
      if (target.hasAttribute('data-mcp-header-delete')) {
        var headerRow = closestAttr(target, 'data-mcp-header-row');
        var headerIndex = headerRow ? parseInt(headerRow.getAttribute('data-mcp-header-index'), 10) : -1;
        if (headerIndex >= 0 && server.headers[headerIndex]) {
          server.headers.splice(headerIndex, 1);
          renderMcpList();
        }
        return;
      }
      if (target.hasAttribute('data-mcp-test')) {
        testMcpServer(server, target);
        return;
      }
      return;
    }
    if (target.hasAttribute('data-mcp-add')) {
      state.mcpServers.push(emptyMcpServer());
      renderMcpList();
      return;
    }

    if (target.hasAttribute('data-plugin-remove')) {
      var removeKey = target.getAttribute('data-plugin-remove');
      var kind = target.getAttribute('data-plugin-kind') || 'sources';
      if (kind === 'actions') {
        var ai = state.pluginActions.findIndex(function(choice) { return keyForAction(choice) === removeKey; });
        if (ai >= 0) { state.pluginActions.splice(ai, 1); }
        setPluginMessage('actions', '', false);
      } else {
        var si = state.pluginSources.findIndex(function(choice) { return keyForSource(choice) === removeKey; });
        if (si >= 0) { state.pluginSources.splice(si, 1); }
        setPluginMessage('sources', '', false);
      }
      renderPluginList();
      return;
    }
  }

  function onFormChange(event) {
    var target = event.target;
    if (!target || !target.getAttribute) { return; }
    if (target.hasAttribute('data-model-compatibility')) {
      setModelCompatibility(target.value);
      return;
    }
    if (target.hasAttribute('data-message-key')) {
      onStaticInput(event);
      return;
    }
    if (refs.providersList && refs.providersList.contains(target)) {
      onProviderInput(event);
      return;
    }
    if (refs.mcpList && refs.mcpList.contains(target)) {
      onMcpInput(event);
      return;
    }
    if (refs.pluginList && refs.pluginList.contains(target)) {
      var kind = target.getAttribute('data-plugin-kind');
      var askIndex = target.getAttribute('data-ask-first-index');
      if (askIndex !== null) {
        var action = state.actions[parseInt(askIndex, 10)];
        if (!action) { return; }
        var selectedIndex = findSelectedActionIndex(action);
        if (selectedIndex >= 0) {
          if (target.checked) { state.pluginActions[selectedIndex].confirm = true; }
          else { delete state.pluginActions[selectedIndex].confirm; }
          setPluginMessage('actions', '', false);
        }
        return;
      }
      var sourceIndexValue = target.getAttribute('data-plugin-index');
      if (sourceIndexValue === null) { return; }
      var index = parseInt(sourceIndexValue, 10);
      if (kind === 'actions') {
        var actionEntry = state.actions[index];
        if (!actionEntry) { return; }
        var existingAction = findSelectedActionIndex(actionEntry);
        if (target.checked && existingAction < 0) {
          if (state.pluginActions.length >= MAX_PLUGIN_ENABLED) {
            target.checked = false;
            setPluginMessage('actions', 'Maximum of 16 enabled plugin actions reached.', true);
            return;
          }
          state.pluginActions.push({ plugin: actionEntry.plugin, action: actionEntry.action });
        } else if (!target.checked && existingAction >= 0) {
          state.pluginActions.splice(existingAction, 1);
        }
        setPluginMessage('actions', '', false);
        renderPluginList();
        return;
      }
      var sourceEntry = state.sources[index];
      if (!sourceEntry) { return; }
      var existingSource = findSelectedSourceIndex(sourceEntry);
      if (target.checked && existingSource < 0) {
        if (state.pluginSources.length >= MAX_PLUGIN_ENABLED) {
          target.checked = false;
          setPluginMessage('sources', 'Maximum of 16 enabled plugin sources reached.', true);
          return;
        }
        state.pluginSources.push({ plugin: sourceEntry.plugin, category: sourceEntry.category, item: sourceEntry.item });
      } else if (!target.checked && existingSource >= 0) {
        state.pluginSources.splice(existingSource, 1);
      }
      setPluginMessage('sources', '', false);
      renderPluginList();
    }
  }

  function onFormInput(event) {
    var target = event.target;
    if (!target || !target.getAttribute) { return; }
    if (target.hasAttribute('data-message-key')) {
      onStaticInput(event);
      return;
    }
    if (refs.providersList && refs.providersList.contains(target)) { onProviderInput(event); return; }
    if (refs.mcpList && refs.mcpList.contains(target)) { onMcpInput(event); return; }
    if (refs.memoryList && refs.memoryList.contains(target)) { onMemoryInput(event); }
  }

  function handleReady(event) {
    if (!event || event.target !== 'pkjs' || pebbleReady) { return; }
    pebbleReady = true;
    sendRequest({ type: 'load' }).then(function(result) {
      if (!result || !result.ok || !result.settings || typeof result.settings.ProvidersJson !== 'string') {
        showFatal(result && result.error || 'Could not load settings.');
        return;
      }
      state.sources = normalizeCatalogueSources(result.sources);
      state.actions = normalizeCatalogueActions(result.actions);
      state.sourceStatus = typeof result.sourceStatus === 'string' ? result.sourceStatus : '';
      state.actionStatus = typeof result.actionStatus === 'string' ? result.actionStatus : '';
      applySettings(result.settings);
      doc.getElementById('settings-loading').hidden = true;
      doc.getElementById('main-form').hidden = false;
      doc.body.classList.remove('loading');
    }).catch(function(error) {
      showFatal(errorText(error, 'Could not load settings.'));
    });
  }

  function init() {
    initializeDefaults();
    buildSkeleton();
    renderAll();
    var form = doc.getElementById('main-form');
    refs.saveButton = doc.getElementById('save-settings');
    refs.saveStatus = doc.getElementById('save-status');
    form.addEventListener('submit', handleSave);
    form.addEventListener('click', function(event) { onFormClick(event); });
    form.addEventListener('change', onFormChange);
    form.addEventListener('input', onFormInput);
    var modelSelect = doc.getElementById('Model');
    if (modelSelect) {
      modelSelect.addEventListener('change', function() {
        var decoded = decodeModelValue(modelSelect.value);
        if (!decoded) { return; }
        state.values.MainProviderId = trim(decoded.providerId);
        state.values.Model = trim(decoded.model);
        updateProviderSummary();
        syncModelCompatibility();
      });
    }
    doc.body.classList.add('loading');
    var pebble = win.Pebble;
    if (!pebble || typeof pebble.addEventListener !== 'function') {
      showFatal('Pebble settings API unavailable.');
      return;
    }
    pebble.addEventListener('ready', handleReady);
    win.setTimeout(function() {
      if (!pebbleReady) {
        doc.getElementById('settings-loading').textContent = 'Waiting for the phone. Open LLM Thing on your watch and reopen settings.';
      }
    }, 10000);
  }

  init();
})();
