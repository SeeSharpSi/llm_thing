var opencodeSession = require('./opencode_session');
var parseHeaders = require('./provider_headers');

var DISCOVERY_TIMEOUT_MS = 15000;
var CACHE_KEY = 'llm_thing_model_list_cache_v1';
var MAX_CACHE_ENTRIES = 8;
var refreshGenerations = {};

function trim(value) {
  return String(value === undefined || value === null ? '' : value).replace(/^\s+|\s+$/g, '');
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object || {}, key);
}

// Clay serializes these helpers into its WebView. Keep them self-contained.
function deriveModelsUrl(endpoint) {
  var url = String(endpoint || '').trim().replace(/[?#].*$/, '').replace(/\/+$/, '');
  var parts = /^(https?:\/\/[^\/?#\s]+)(\/.*)$/i.exec(url);
  var path;

  if (!parts) {
    return '';
  }

  path = parts[2];
  if (/\/v[0-9]+$/i.test(path)) {
    return url + '/models';
  }
  if (/\/models$/i.test(path)) {
    return parts[1] + path;
  }
  if (/\/(responses|chat\/completions|messages)$/i.test(path)) {
    return parts[1] + path.replace(/\/(responses|chat\/completions|messages)$/i, '/models');
  }
  return '';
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
var TOOL_KEYS = {
  tools: true, tool: true, toolcalls: true, toolcalling: true, toolcall: true,
  tooluse: true, toolchoice: true, functioncalling: true, functioncalls: true,
  functioncall: true, functions: true, nativetools: true, supportstools: true,
  supportstool: true, supportstoolcalls: true, supportsfunctioncalling: true,
  supportstoolcalling: true, supportsnativetools: true, nativetoolssupported: true, toolsupported: true,
  toolssupported: true, toolcapable: true, toolscapable: true,
  functioncallingsupported: true, toolsupport: true, enabletools: true
};
var CAPABILITY_KEYS = {
  capabilities: true, capability: true, supportedparameters: true,
  supportedfeatures: true, supportedparams: true, supportedoptions: true,
  features: true
};
var TOOL_CONTAINERS = ['meta', 'metadata', 'model_info', 'modelInfo', 'properties', 'details'];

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

function readContextWindow(raw, depth) {
  var i;
  var value;
  var found;
  if (!raw || typeof raw !== 'object' || depth > 2) { return 0; }
  for (i = 0; i < CONTEXT_KEYS.length; i += 1) {
    if (!hasOwn(raw, CONTEXT_KEYS[i])) { continue; }
    value = raw[CONTEXT_KEYS[i]];
    found = contextWindowOf(value);
    if (found) { return found; }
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
      if (key === 'tools' || key === 'tool' || key === 'toolcalls' || key === 'toolcalling' ||
          key === 'functioncalling' || key === 'functioncalls' || key === 'tooluse' ||
          key === 'toolchoice' || key === 'nativetools') {
        return true;
      }
    } else if (item && typeof item === 'object') {
      if (/tool|function/i.test(String(item.name || item.type || item.kind || ''))) {
        found = booleanValue(item.supported);
        return found === undefined ? true : found;
      }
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

function metadataEntry(raw) {
  var profile = {};
  var contextWindow = readContextWindow(raw, 0);
  var nativeTools = readNativeTools(raw, 0);
  if (contextWindow) { profile.contextWindow = contextWindow; }
  if (nativeTools === true || nativeTools === false) { profile.nativeToolsSupported = nativeTools; }
  return Object.keys(profile).length ? profile : null;
}

function defineOwn(object, key, value) {
  Object.defineProperty(object, key, {
    value: value,
    enumerable: true,
    configurable: true,
    writable: true
  });
}

function normalizeMetadataMap(value) {
  var result = {};
  var keys;
  var i;
  var key;
  var profile;
  var normalized;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch (e) { value = null; }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) { return result; }
  keys = Object.keys(value).slice(0, 500);
  for (i = 0; i < keys.length; i += 1) {
    key = trim(keys[i]);
    if (!key || key.length > 256 || !hasOwn(value, keys[i])) { continue; }
    profile = value[keys[i]];
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) { continue; }
    normalized = {};
    if (contextWindowOf(profile.contextWindow)) { normalized.contextWindow = contextWindowOf(profile.contextWindow); }
    if (contextWindowOf(profile.maxModelLen)) { normalized.contextWindow = normalized.contextWindow || contextWindowOf(profile.maxModelLen); }
    if (contextWindowOf(profile.max_model_len)) { normalized.contextWindow = normalized.contextWindow || contextWindowOf(profile.max_model_len); }
    if (profile.nativeToolsSupported === true || profile.nativeToolsSupported === false) {
      normalized.nativeToolsSupported = profile.nativeToolsSupported;
    } else if (profile.tools === true || profile.tools === false) {
      normalized.nativeToolsSupported = profile.tools;
    } else if (profile.tool_calls === true || profile.tool_calls === false) {
      normalized.nativeToolsSupported = profile.tool_calls;
    }
    if (Object.keys(normalized).length) { defineOwn(result, key, normalized); }
  }
  return result;
}

function analyzeModels(values) {
  var MAX_MODELS = 500;
  var MAX_MODEL_ID_CHARS = 256;
  var MAX_TOTAL_MODEL_CHARS = 30000;
  var seen = {};
  var models = [];
  var metadata = {};
  var totalChars = 0;
  var id;
  var seenKey;
  var i;
  var entry;
  var info;

  if (!Array.isArray(values)) {
    return { models: models, metadata: metadata };
  }

  for (i = 0; i < values.length && models.length < MAX_MODELS; i += 1) {
    entry = values[i];
    if (entry && typeof entry === 'object') {
      if (entry.type === 'embedding' || entry.type === 'decision') { continue; }
      info = metadataEntry(entry);
      entry = entry.id;
    } else {
      info = null;
    }
    if (typeof entry !== 'string') { continue; }
    id = entry.trim();
    seenKey = 'model:' + id;
    if (!id || id.length > MAX_MODEL_ID_CHARS || seen[seenKey]) {
      continue;
    }
    if (totalChars + id.length > MAX_TOTAL_MODEL_CHARS) {
      break;
    }
    seen[seenKey] = true;
    models.push(id);
    totalChars += id.length;
    if (info) { defineOwn(metadata, id, info); }
  }

  models.sort(function(left, right) {
    left = left.toLowerCase();
    right = right.toLowerCase();
    return left < right ? -1 : (left > right ? 1 : 0);
  });
  return { models: models, metadata: metadata };
}

function normalizeModels(values) {
  return analyzeModels(values).models;
}

function parseResponse(responseText) {
  var parsed;
  var analysis;

  try {
    parsed = JSON.parse(responseText || '');
  } catch (e) {
    return { models: [], metadata: {} };
  }
  if (!parsed || !Array.isArray(parsed.data)) {
    return { models: [], metadata: {} };
  }
  analysis = analyzeModels(parsed.data);
  return analysis;
}

function parseModels(responseText) {
  return parseResponse(responseText).models;
}

function parseModelMetadata(responseText) {
  return parseResponse(responseText).metadata;
}

function hashCredentialScope(value) {
  var first = 2166136261;
  var second = 5381;
  var i;

  for (i = 0; i < value.length; i += 1) {
    first = (first * 31 + value.charCodeAt(i)) | 0;
    second ^= value.charCodeAt(i);
    second = (second + (second << 10)) | 0;
    second ^= second >>> 6;
  }
  second = (second + (second << 3)) | 0;
  second ^= second >>> 11;
  second = (second + (second << 15)) | 0;
  return ('00000000' + (first >>> 0).toString(16)).slice(-8) + ('00000000' + (second >>> 0).toString(16)).slice(-8);
}

function getScope(settings) {
  var endpoint = trim(settings && settings.Endpoint);
  var apiKey = trim(settings && settings.ApiKey);
  var modelsUrl = deriveModelsUrl(endpoint);
  var headers = parseHeaders(settings && settings.ProviderHeadersJson, endpoint);

  if (!endpoint) {
    return { status: 'Enter an endpoint URL to refresh models.' };
  }
  if (headers.error) { return { status: headers.error }; }
  if (!apiKey && !headers.rows.length) {
    return { status: 'Enter an API key to refresh models.' };
  }
  if (!modelsUrl) {
    return { status: 'Could not derive a models URL. Manual model entry remains available.' };
  }
  var extra = headers.rows.length ? '\u0000' + JSON.stringify(headers.rows) : '';
  return { scope: hashCredentialScope(modelsUrl + '\u0000' + apiKey + extra), modelsUrl: modelsUrl };
}

function readCache() {
  var parsed;
  var records;
  var result = [];
  var i;
  var record;
  var models;
  var metadata;

  try {
    parsed = JSON.parse(localStorage.getItem(CACHE_KEY) || '[]');
  } catch (e) {
    return result;
  }
  records = Array.isArray(parsed) ? parsed : [];
  for (i = 0; i < records.length && result.length < MAX_CACHE_ENTRIES; i += 1) {
    record = records[i];
    if (!record || !/^[0-9a-f]{16}$/.test(record.scope || '') || !Array.isArray(record.models)) {
      continue;
    }
    models = normalizeModels(record.models);
    if (!models.length && !record.status) {
      continue;
    }
    metadata = normalizeMetadataMap(record.metadata);
    result.push({
      scope: record.scope,
      models: models,
      status: trim(record.status).substring(0, 300),
      metadata: metadata
    });
  }
  return result;
}

function writeCache(records) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(records.slice(0, MAX_CACHE_ENTRIES)));
  } catch (e) {
    // Cached model discovery is optional when phone storage is unavailable.
  }
}

function modelCountStatus(count) {
  return count + (count === 1 ? ' cached model.' : ' cached models.');
}

function findCachedRecord(records, scope) {
  var i;

  for (i = 0; i < records.length; i += 1) {
    if (records[i].scope === scope) {
      return i;
    }
  }
  return -1;
}

function cachedResult(record) {
  var result = { models: record.models, status: record.status || modelCountStatus(record.models.length) };
  if (record.metadata && Object.keys(record.metadata).length) {
    result.metadata = record.metadata;
  }
  return result;
}

function getCached(settings) {
  var scopeInfo = getScope(settings);
  var records;
  var index;
  var record;

  if (!scopeInfo.scope) {
    return { models: [], status: scopeInfo.status };
  }
  records = readCache();
  index = findCachedRecord(records, scopeInfo.scope);
  if (index === -1) {
    return {
      models: [],
      status: 'Refresh models to choose from a list or enter a custom model.'
    };
  }
  record = records[index];
  return cachedResult(record);
}

function cacheRefreshResult(scope, result, callback) {
  var records = readCache();
  var index = findCachedRecord(records, scope);
  var generation = refreshGenerations[scope];
  var cached;
  var status;
  var metadata;
  var value = result.value;
  var count;

  if (generation !== undefined && result.generation !== generation) {
    callback(value);
    return;
  }

  if (value.models && value.models.length) {
    metadata = normalizeMetadataMap(value.metadata);
    cached = {
      scope: scope,
      models: normalizeModels(value.models),
      status: modelCountStatus(value.models.length)
    };
    if (Object.keys(metadata).length) { cached.metadata = metadata; }
  } else if (index !== -1 && records[index].models.length) {
    cached = records[index];
    count = cached.models.length;
    status = 'Refresh failed: ' + value.status + ' Showing ' + count +
      (count === 1 ? ' cached model.' : ' cached models.');
    cached.status = status;
  } else {
    cached = { scope: scope, models: [], status: value.status };
  }

  if (index !== -1) {
    records.splice(index, 1);
  }
  records.unshift(cached);
  writeCache(records);
  if (cached.metadata && !Object.keys(cached.metadata).length) { delete cached.metadata; }
  callback(cachedResult(cached));
}

function discover(settings, callback) {
  var endpoint = trim(settings && settings.Endpoint);
  var apiKey = trim(settings && settings.ApiKey);
  var headers = parseHeaders(settings && settings.ProviderHeadersJson, endpoint);
  var modelsUrl;
  var request;
  var finished = false;

  function finish(models, status, metadata) {
    var result;
    if (finished) {
      return;
    }
    finished = true;
    result = { models: models || [], status: status };
    if (metadata && Object.keys(metadata).length) { result.metadata = metadata; }
    callback(result);
  }

  if (!endpoint) {
    finish([], 'Enter an endpoint and save settings to load models.');
    return null;
  }
  if (headers.error) { finish([], headers.error); return null; }
  if (!apiKey && !headers.rows.length) {
    finish([], 'Enter an API key and save settings to load models.');
    return null;
  }
  modelsUrl = deriveModelsUrl(endpoint);
  if (!modelsUrl) {
    finish([], 'Could not derive a models URL. Manual model entry remains available.');
    return null;
  }

  try {
    request = new XMLHttpRequest();
    request.open('GET', modelsUrl, true);
    request.timeout = DISCOVERY_TIMEOUT_MS;
    if (apiKey) { request.setRequestHeader('Authorization', 'Bearer ' + apiKey); }
    headers.rows.forEach(function(row) { request.setRequestHeader(row.name, row.value); });
    opencodeSession.applySessionHeader(request, modelsUrl);
  } catch (e) {
    finish([], 'Check the endpoint URL and API key.');
    return null;
  }
  request.onload = function() {
    var response;

    if (request.status < 200 || request.status >= 300) {
      finish([], 'Could not load models (HTTP ' + request.status + '). Manual entry remains available.');
      return;
    }
    response = parseResponse(request.responseText);
    if (!response.models.length) {
      finish([], 'No models found in the endpoint response. Manual entry remains available.');
      return;
    }
    finish(response.models, response.models.length + (response.models.length === 1 ? ' model loaded.' : ' models loaded.'),
      response.metadata);
  };
  request.onerror = function() {
    finish([], 'Could not load models from the endpoint. Manual entry remains available.');
  };
  request.ontimeout = function() {
    finish([], 'Loading models timed out. Manual entry remains available.');
  };
  request.onabort = function() { finish([], 'Model refresh canceled.'); };
  try { request.send(); } catch (e) { finish([], 'Could not send the model request.'); }
  return request;
}

function refresh(settings, callback, inlineModels) {
  var scopeInfo = getScope(settings);
  var generation;

  if (!scopeInfo.scope) {
    callback({ models: [], status: scopeInfo.status });
    return null;
  }
  generation = (refreshGenerations[scopeInfo.scope] || 0) + 1;
  refreshGenerations[scopeInfo.scope] = generation;
  if (inlineModels) {
    cacheRefreshResult(scopeInfo.scope, {
      generation: generation,
      value: { models: normalizeModels(inlineModels), status: 'Invalid model list.' }
    }, callback);
    return null;
  }
  return discover(settings, function(value) {
    cacheRefreshResult(scopeInfo.scope, { value: value, generation: generation }, callback);
  });
}

module.exports = {
  deriveModelsUrl: deriveModelsUrl,
  normalizeModels: normalizeModels,
  parseModels: parseModels,
  parseModelMetadata: parseModelMetadata,
  parseResponse: parseResponse,
  discover: discover,
  getCached: getCached,
  refresh: refresh,
  cacheKey: CACHE_KEY,
  maxCacheEntries: MAX_CACHE_ENTRIES
};
