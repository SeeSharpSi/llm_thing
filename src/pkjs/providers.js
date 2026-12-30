var MAX_PROVIDERS = 32;
var MAX_MODELS = 200;
var MAX_PROFILE_KEYS = 200;
var COMPATIBILITY_VALUES = { 'auto': true, 'compact': true, 'standard': true };
var idCounter = 0;

function trim(value) {
  return String(value === undefined || value === null ? '' : value).replace(/^\s+|\s+$/g, '');
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object || {}, key);
}

function defineOwn(object, key, value) {
  Object.defineProperty(object, key, {
    value: value, enumerable: true, configurable: true, writable: true
  });
}

function newId(used) {
  var id;
  do {
    idCounter += 1;
    id = 'p' + Date.now().toString(36) + idCounter.toString(36);
  } while (used && used[id]);
  if (used) { used[id] = true; }
  return id;
}

function hashText(value, seed) {
  var hash = seed;
  var i;
  for (i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = (hash + (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24)) | 0;
  }
  return ('00000000' + (hash >>> 0).toString(16)).slice(-8);
}

function migratedId(used, endpoint, apiKey, headers) {
  var seed = trim(endpoint) + '\u0000' + trim(apiKey) + '\u0000' + JSON.stringify(normalizeHeaders(headers));
  var base = 'pm' + hashText(seed, 2166136261) + hashText(seed, 5381);
  var id = base;
  var counter = 1;
  while (used && used[id]) {
    counter += 1;
    id = base + counter.toString(36);
  }
  return id;
}

function originOf(endpoint) {
  var match = /^https?:\/\/[^/?#@\s\\]+(?=[/?#]|$)/i.exec(trim(endpoint));
  return match ? match[0].toLowerCase() : '';
}

function normalizeHeaders(value) {
  var rows = [];
  var i;
  var row;
  if (!Array.isArray(value)) { return rows; }
  for (i = 0; i < value.length; i += 1) {
    row = value[i] || {};
    rows.push({ name: trim(row.name), value: trim(row.value) });
  }
  return rows;
}

function normalizeModels(value) {
  var models = [];
  var seen = {};
  var i;
  var model;
  if (!Array.isArray(value)) { return models; }
  for (i = 0; i < value.length && models.length < MAX_MODELS; i += 1) {
    model = trim(value[i]);
    if (!model || model.length > 256 || seen['model:' + model]) { continue; }
    seen['model:' + model] = true;
    models.push(model);
  }
  return models;
}

function compatibilityOf(value) {
  var text = trim(value).toLowerCase();
  return COMPATIBILITY_VALUES[text] ? text : '';
}

function contextWindowOf(value) {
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

var CONTEXT_KEYS = [
  'contextWindow', 'context_window', 'maxModelLen', 'max_model_len',
  'maxContextLength', 'max_context_length', 'contextLength', 'context_length',
  'maxInputTokens', 'max_input_tokens', 'inputTokenLimit', 'input_token_limit',
  'nCtxTrain', 'n_ctx_train', 'nCtx', 'n_ctx', 'maxSeqLen', 'max_seq_len',
  'maxSequenceLength', 'max_sequence_length', 'tokenLimit', 'token_limit',
  'contextSize', 'context_size'
];
var CONTEXT_CONTAINERS = ['meta', 'metadata', 'limits', 'limit', 'model_info', 'modelInfo',
  'architecture', 'top_provider', 'topProvider', 'details'];

function readContextWindow(raw, depth) {
  var i;
  var value;
  var found;
  if (!raw || typeof raw !== 'object' || depth > 2) { return 0; }
  for (i = 0; i < CONTEXT_KEYS.length; i += 1) {
    value = raw[CONTEXT_KEYS[i]];
    if (hasOwn(raw, CONTEXT_KEYS[i])) {
      found = contextWindowOf(value);
      if (found) { return found; }
    }
  }
  for (i = 0; i < CONTEXT_CONTAINERS.length; i += 1) {
    if (!hasOwn(raw, CONTEXT_CONTAINERS[i])) { continue; }
    value = raw[CONTEXT_CONTAINERS[i]];
    found = readContextWindow(value, depth + 1);
    if (found) { return found; }
  }
  return 0;
}

function normalizedToolKey(key) {
  return String(key || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

var TOOL_KEYS = {
  tools: true,
  tool: true,
  toolcalls: true,
  toolcalling: true,
  toolcall: true,
  tooluse: true,
  toolchoice: true,
  functioncalling: true,
  functioncalls: true,
  functioncall: true,
  functions: true,
  nativetools: true,
  nativetoolssupported: true,
  supportstools: true,
  supportstool: true,
  supportstoolcalls: true,
  supportsfunctioncalling: true,
  supportstoolcalling: true,
  supportsnativetools: true,
  toolsupported: true,
  toolssupported: true,
  toolcapable: true,
  toolscapable: true,
  functioncallingsupported: true,
  toolsupport: true,
  enablesTools: true,
  enabletools: true
};
var CAPABILITY_KEYS = {
  capabilities: true,
  capability: true,
  supportedparameters: true,
  supportedfeatures: true,
  supportedparams: true,
  supportedoptions: true,
  features: true
};
var TOOL_CONTAINERS = ['meta', 'metadata', 'model_info', 'modelInfo', 'properties', 'details'];

function booleanValue(value) {
  if (value === true || value === 1) { return true; }
  if (value === false || value === 0) { return false; }
  if (typeof value === 'string') {
    var text = trim(value).toLowerCase();
    if (text === 'true' || text === 'yes' || text === '1' || text === 'supported') { return true; }
    if (text === 'false' || text === 'no' || text === '0' || text === 'unsupported') { return false; }
  }
  return undefined;
}

function listHasTool(value) {
  var i;
  var item;
  var key;
  var found;
  if (!Array.isArray(value)) { return undefined; }
  for (i = 0; i < value.length; i += 1) {
    item = value[i];
    if (typeof item === 'string') {
      key = normalizedToolKey(item);
      if (key === 'tools' || key === 'tool' || key === 'toolcalls' || key === 'functioncalling' ||
          key === 'functioncalls' || key === 'tooluse' || key === 'toolchoice' || key === 'nativetools') {
        return true;
      }
    } else if (item && typeof item === 'object') {
      found = booleanValue(item.supported);
      if (found !== undefined && /tool|function/i.test(String(item.name || item.type || item.kind || ''))) { return found; }
      if (/tool|function/i.test(String(item.name || item.type || item.kind || ''))) { return true; }
    }
  }
  return false;
}

function readNativeTools(raw, depth) {
  var keys;
  var i;
  var key;
  var normalized;
  var value;
  var result;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || depth > 3) { return undefined; }
  keys = Object.keys(raw);
  for (i = 0; i < keys.length; i += 1) {
    key = keys[i];
    normalized = normalizedToolKey(key);
    if (!hasOwn(raw, key)) { continue; }
    value = raw[key];
    if (TOOL_KEYS[normalized]) {
      result = booleanValue(value);
      if (result !== undefined) { return result; }
      if (Array.isArray(value)) { return listHasTool(value) === true; }
      if (value && typeof value === 'object') {
        result = readNativeTools(value, depth + 1);
        if (result !== undefined) { return result; }
        return true;
      }
      if (typeof value === 'string' && trim(value)) { return true; }
    }
    if (CAPABILITY_KEYS[normalized]) {
      if (Array.isArray(value)) { return listHasTool(value) === true; }
      if (value && typeof value === 'object') {
        result = readNativeTools(value, depth + 1);
        if (result !== undefined) { return result; }
        if (normalized === 'capabilities' && !Object.keys(value).length) { return false; }
      }
    }
  }
  for (i = 0; i < TOOL_CONTAINERS.length; i += 1) {
    if (!hasOwn(raw, TOOL_CONTAINERS[i])) { continue; }
    result = readNativeTools(raw[TOOL_CONTAINERS[i]], depth + 1);
    if (result !== undefined) { return result; }
  }
  return undefined;
}

function normalizeProfileEntry(raw) {
  var profile = {};
  var compatibility;
  var contextWindow;
  var nativeTools;
  if (typeof raw === 'string') { raw = { compatibility: raw }; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { return null; }
  if (hasOwn(raw, 'compatibility')) {
    compatibility = compatibilityOf(raw.compatibility);
    if (compatibility) { profile.compatibility = compatibility; }
  }
  contextWindow = readContextWindow(raw, 0);
  if (contextWindow) { profile.contextWindow = contextWindow; }
  nativeTools = readNativeTools(raw, 0);
  if (nativeTools === true || nativeTools === false) { profile.nativeToolsSupported = nativeTools; }
  return Object.keys(profile).length ? profile : null;
}

function profileSource(rawProvider) {
  var keys = ['modelProfiles', 'modelMetadata', 'modelsMetadata', 'modelInfo', 'modelSettings'];
  var i;
  var value;
  for (i = 0; i < keys.length; i += 1) {
    if (!hasOwn(rawProvider, keys[i])) { continue; }
    value = rawProvider[keys[i]];
    if (typeof value === 'string') {
      try { value = JSON.parse(value); } catch (e) { value = null; }
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) { return value; }
  }
  return null;
}

function normalizeModelProfiles(raw) {
  var source = raw;
  var profiles = {};
  var keys;
  var i;
  var key;
  var model;
  var profile;
  if (typeof source === 'string') {
    try { source = JSON.parse(source); } catch (e) { source = null; }
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) { return profiles; }
  keys = Object.keys(source).slice(0, MAX_PROFILE_KEYS);
  for (i = 0; i < keys.length; i += 1) {
    key = keys[i];
    model = trim(key);
    if (!model || model.length > 256 || !hasOwn(source, key)) { continue; }
    profile = normalizeProfileEntry(source[key]);
    if (profile) { defineOwn(profiles, model, profile); }
  }
  return profiles;
}

function normalizeProvider(raw, index, usedIds) {
  var provider = raw && typeof raw === 'object' ? raw : {};
  var id = trim(provider.id);
  var profiles;
  var result;
  if (!id || usedIds[id]) { id = newId(usedIds); } else { usedIds[id] = true; }
  result = {
    id: id,
    name: trim(provider.name) || ('Provider ' + (index + 1)),
    endpoint: trim(provider.endpoint),
    apiKey: trim(provider.apiKey),
    headers: normalizeHeaders(provider.headers),
    models: normalizeModels(provider.models)
  };
  profiles = normalizeModelProfiles(profileSource(provider));
  if (Object.keys(profiles).length) { result.modelProfiles = profiles; }
  return result;
}

function parseList(value) {
  var raw = value;
  var result = [];
  var usedIds = {};
  var i;
  if (typeof raw === 'string') {
    if (!trim(raw)) { return []; }
    try { raw = JSON.parse(raw); } catch (e) { return []; }
  }
  if (!Array.isArray(raw)) { return []; }
  for (i = 0; i < raw.length && result.length < MAX_PROVIDERS; i += 1) {
    result.push(normalizeProvider(raw[i], result.length, usedIds));
  }
  return result;
}

// Escape values that break Clay's inline settings injection.
function serializeList(list) {
  return JSON.stringify(list || []).replace(/</g, '\\u003c').replace(/\$/g, '\\u0024');
}

function normalizeJson(value) {
  return serializeList(parseList(value));
}

function legacyRows(value, endpoint) {
  var record;
  if (!value) { return []; }
  if (typeof value === 'string') {
    try { record = JSON.parse(value); } catch (e) { return []; }
  } else {
    record = value;
  }
  if (Array.isArray(record)) { return normalizeHeaders(record); }
  if (!record || !Array.isArray(record.rows)) { return []; }
  if (record.origin && originOf(endpoint) && record.origin !== originOf(endpoint)) { return []; }
  return normalizeHeaders(record.rows);
}

function headerRecord(provider) {
  var rows = normalizeHeaders(provider && provider.headers);
  if (!rows.length) { return '[]'; }
  return JSON.stringify({ origin: originOf(provider.endpoint), rows: rows });
}

function addModel(provider, model) {
  model = trim(model);
  if (model && provider.models.indexOf(model) === -1) {
    provider.models.push(model);
  }
}

function findProvider(list, id) {
  var i;
  for (i = 0; i < list.length; i += 1) {
    if (list[i].id === id) { return list[i]; }
  }
  return null;
}

function hostName(endpoint) {
  var match = /^https?:\/\/([^/?#:@\s]+)/i.exec(trim(endpoint));
  return match ? match[1].toLowerCase() : '';
}

function sameHeaders(left, right) {
  var a = normalizeHeaders(left);
  var b = normalizeHeaders(right);
  var i;
  if (a.length !== b.length) { return false; }
  for (i = 0; i < a.length; i += 1) {
    if (a[i].name !== b[i].name || a[i].value !== b[i].value) { return false; }
  }
  return true;
}

function findMatchingProvider(list, endpoint, apiKey, headers) {
  var i;
  var provider;
  endpoint = trim(endpoint);
  apiKey = trim(apiKey);
  for (i = 0; i < list.length; i += 1) {
    provider = list[i];
    if (provider.endpoint === endpoint && provider.apiKey === apiKey &&
        sameHeaders(provider.headers, headers)) {
      return provider;
    }
  }
  return null;
}

function migrateRole(settings, list, usedIds, role, addMissingProvider) {
  var existing = findProvider(list, settings[role.idKey]);
  var endpoint = trim(settings[role.endpointKey]);
  var apiKey = trim(settings[role.apiKeyKey]);
  var headers = legacyRows(settings[role.headersKey], endpoint);
  var model = trim(settings[role.modelKey]);
  var hasConfig;
  var provider;
  if (existing) { return existing; }
  hasConfig = role.main ? (!!endpoint || !!apiKey) : (!!endpoint || !!apiKey || !!model);
  if (!hasConfig) {
    if (settings[role.idKey]) { settings[role.idKey] = ''; }
    return null;
  }
  if (!addMissingProvider && !list.length) { return null; }
  provider = findMatchingProvider(list, endpoint, apiKey, headers);
  if (provider) {
    if (model) { addModel(provider, model); }
  } else {
    provider = normalizeProvider({
      id: migratedId(usedIds, endpoint, apiKey, headers),
      name: hostName(endpoint) || ('Provider ' + (list.length + 1)),
      endpoint: endpoint,
      apiKey: apiKey,
      headers: headers,
      models: model ? [model] : []
    }, list.length, usedIds);
    list.push(provider);
  }
  settings[role.idKey] = provider.id;
  return provider;
}

function ensureProviders(settings) {
  var list = parseList(settings.ProvidersJson);
  var usedIds = {};
  var roles = [
    { idKey: 'MainProviderId', endpointKey: 'Endpoint', apiKeyKey: 'ApiKey',
      headersKey: 'ProviderHeadersJson', modelKey: 'Model', main: true },
    { idKey: 'AudioProviderId', endpointKey: 'AudioEndpoint', apiKeyKey: 'AudioApiKey',
      headersKey: 'AudioHeadersJson', modelKey: 'AudioModel' },
    { idKey: 'TranscriptionProviderId', endpointKey: 'TranscriptionEndpoint',
      apiKeyKey: 'TranscriptionApiKey', headersKey: 'TranscriptionHeadersJson',
      modelKey: 'TranscriptionModel' },
    { idKey: 'TtsProviderId', endpointKey: 'TtsEndpoint', apiKeyKey: 'TtsApiKey',
      headersKey: 'TtsHeadersJson', modelKey: 'TtsModel' }
  ];
  var i;

  list.forEach(function(provider) { usedIds[provider.id] = true; });

  if (list.length) {
    for (i = 1; i < roles.length; i += 1) {
      migrateRole(settings, list, usedIds, roles[i], true);
    }
  } else {
    for (i = 0; i < roles.length; i += 1) {
      migrateRole(settings, list, usedIds, roles[i], true);
    }
  }
  settings.ProvidersJson = serializeList(list);
  return settings;
}

function applyDerived(settings, main) {
  var model = trim(settings.Model);
  var profiles;
  var profile = null;
  if (main && model && main.models.indexOf(model) !== -1) {
    profiles = normalizeModelProfiles(profileSource(main) || {});
    profile = profiles[model] || null;
  }
  settings.ContextWindow = profile && profile.contextWindow ? profile.contextWindow : 0;
  settings.ModelCompatibility = profile && COMPATIBILITY_VALUES[profile.compatibility]
    ? profile.compatibility : 'auto';
  if (profile && profile.nativeToolsSupported === false) {
    settings.NativeToolsSupported = false;
  } else if (profile && profile.nativeToolsSupported === true) {
    settings.NativeToolsSupported = true;
  } else {
    settings.NativeToolsSupported = undefined;
  }
}

function applyRole(settings, list, role) {
  var provider = findProvider(list, settings[role.idKey]);
  if (!provider) {
    if (role.main) {
      settings[role.idKey] = '';
      settings[role.endpointKey] = '';
      settings[role.apiKeyKey] = '';
      settings[role.headersKey] = '[]';
    } else {
      settings[role.endpointKey] = '';
      settings[role.apiKeyKey] = '';
      settings[role.headersKey] = '[]';
    }
    return null;
  }
  settings[role.idKey] = provider.id;
  settings[role.endpointKey] = provider.endpoint;
  settings[role.apiKeyKey] = provider.apiKey;
  settings[role.headersKey] = headerRecord(provider);
  return provider;
}

function applySelections(settings) {
  var list = parseList(settings.ProvidersJson);
  var roles = [
    { idKey: 'MainProviderId', endpointKey: 'Endpoint', apiKeyKey: 'ApiKey',
      headersKey: 'ProviderHeadersJson', modelKey: 'Model', main: true },
    { idKey: 'AudioProviderId', endpointKey: 'AudioEndpoint', apiKeyKey: 'AudioApiKey',
      headersKey: 'AudioHeadersJson', modelKey: 'AudioModel' },
    { idKey: 'TranscriptionProviderId', endpointKey: 'TranscriptionEndpoint',
      apiKeyKey: 'TranscriptionApiKey', headersKey: 'TranscriptionHeadersJson',
      modelKey: 'TranscriptionModel' },
    { idKey: 'TtsProviderId', endpointKey: 'TtsEndpoint', apiKeyKey: 'TtsApiKey',
      headersKey: 'TtsHeadersJson', modelKey: 'TtsModel' }
  ];
  var main;
  var i;
  settings.ProvidersJson = serializeList(list);
  if (!list.length) {
    // Legacy flat settings have no provider list yet. Keep their flat fields
    // until ensureProviders can migrate them.
    settings.MainProviderId = '';
    settings.AudioProviderId = '';
    settings.TranscriptionProviderId = '';
    settings.TtsProviderId = '';
    applyDerived(settings, null);
    return settings;
  }
  main = applyRole(settings, list, roles[0]);
  for (i = 1; i < roles.length; i += 1) {
    applyRole(settings, list, roles[i]);
  }
  applyDerived(settings, main);
  return settings;
}

module.exports = {
  MAX_PROVIDERS: MAX_PROVIDERS,
  parseList: parseList,
  serializeList: serializeList,
  normalizeJson: normalizeJson,
  normalizeModelProfiles: normalizeModelProfiles,
  originOf: originOf,
  headerRecord: headerRecord,
  legacyRows: legacyRows,
  ensureProviders: ensureProviders,
  applySelections: applySelections,
  findProvider: findProvider,
  newId: newId,
  trim: trim
};
