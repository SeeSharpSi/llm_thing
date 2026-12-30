'use strict';

var providers = require('./providers');
var settings = require('./settings');
var config = require('./config');

var MAX_BACKUP_BYTES = 512 * 1024;

var SECRET_KEYS = {
  ApiKey: true,
  AudioApiKey: true,
  TranscriptionApiKey: true,
  TtsApiKey: true
};

var HEADER_KEYS = {
  ProviderHeadersJson: true,
  AudioHeadersJson: true,
  TranscriptionHeadersJson: true,
  TtsHeadersJson: true
};

var EXCLUDED_BACKUP_KEYS = {
  ApiKey: true,
  AudioApiKey: true,
  TranscriptionApiKey: true,
  TtsApiKey: true,
  ProviderHeadersJson: true,
  AudioHeadersJson: true,
  TranscriptionHeadersJson: true,
  TtsHeadersJson: true,
  ProvidersJson: true,
  ConfigAction: true,
  MemoriesJson: true,
  ModelListJson: true
};

var MCP_FIELDS = ['enabled', 'label', 'url', 'description', 'allowedTools', 'readOnlyTools', 'maxToolCalls'];
var COLOR_KEYS = {
  TextColor: true,
  BackgroundColor: true,
  PromptBackgroundColor: true,
  BoldTextColor: true
};

var ALLOWED_SETTING_KEYS = {};
var ALLOWED_DRAFT_KEYS = {};
var CONFIG_ITEMS = {};

(function buildKeyMaps() {
  var key;
  for (key in settings.DEFAULT_SETTINGS) {
    if (hasOwn(settings.DEFAULT_SETTINGS, key)) {
      ALLOWED_SETTING_KEYS[key] = true;
      ALLOWED_DRAFT_KEYS[key] = true;
    }
  }
  ALLOWED_DRAFT_KEYS.MemoriesJson = true;
}());

(function collectConfigItems(items) {
  var i;
  var item;
  if (!Array.isArray(items)) {
    return;
  }
  for (i = 0; i < items.length; i += 1) {
    item = items[i];
    if (!item || typeof item !== 'object') {
      continue;
    }
    if (typeof item.messageKey === 'string') {
      CONFIG_ITEMS[item.messageKey] = item;
    }
    if (Array.isArray(item.items)) {
      collectConfigItems(item.items);
    }
  }
}(config));

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object || {}, key);
}

function isPlainObject(value) {
  var prototype;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  prototype = Object.getPrototypeOf ? Object.getPrototypeOf(value) : value.__proto__;
  if (prototype === null || prototype === Object.prototype) {
    return true;
  }
  // Plain JSON objects from another realm have their own Object.prototype
  // whose prototype is null and whose own constructor is named Object.
  return Object.getPrototypeOf(prototype) === null && hasOwn(prototype, 'constructor') &&
    typeof prototype.constructor === 'function' && prototype.constructor.name === 'Object';
}

function safeError(publicMessage) {
  var error = new Error(publicMessage);
  error.publicMessage = publicMessage;
  return error;
}

function trim(value) {
  return String(value === undefined || value === null ? '' : value).replace(/^\s+|\s+$/g, '');
}

function isPrimitive(value) {
  var type = typeof value;
  return type === 'string' || type === 'boolean' ||
    (type === 'number' && isFinite(value));
}

function flag(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function optionalString(value, message) {
  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value !== 'string') {
    throw safeError(message);
  }
  return trim(value);
}

function normalizeCredentialHeaders(rows, label) {
  var headers = [];
  var row;
  var i;
  if (rows === undefined || rows === null) {
    rows = [];
  }
  if (!Array.isArray(rows)) {
    throw safeError('Invalid ' + label + ' headers.');
  }
  for (i = 0; i < rows.length; i += 1) {
    row = rows[i];
    if (!isPlainObject(row)) {
      throw safeError('Invalid ' + label + ' header.');
    }
    headers.push({
      name: optionalString(row.name, 'Invalid ' + label + ' header name.'),
      value: optionalString(row.value, 'Invalid ' + label + ' header value.'),
      hasValue: flag(row.hasValue)
    });
  }
  return headers;
}

function requireArrayValue(value, message) {
  var parsed = value;
  if (typeof value === 'string') {
    if (!trim(value)) {
      return [];
    }
    try {
      parsed = JSON.parse(value);
    } catch (e) {
      throw safeError(message);
    }
  }
  if (!Array.isArray(parsed)) {
    throw safeError(message);
  }
  return parsed;
}

function tolerantArray(value) {
  var parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value || '[]');
    } catch (e) {
      return [];
    }
  }
  return Array.isArray(parsed) ? parsed : [];
}

function currentProviders(currentSettings) {
  return providers.parseList(currentSettings && currentSettings.ProvidersJson);
}

function currentMcpServers(currentSettings) {
  return tolerantArray(currentSettings && currentSettings.McpServersJson);
}

function providerProfilesFrom(raw) {
  var keys = ['modelProfiles', 'modelMetadata', 'modelsMetadata', 'modelInfo', 'modelSettings'];
  var i;
  var value;
  for (i = 0; i < keys.length; i += 1) {
    if (!hasOwn(raw, keys[i]) || raw[keys[i]] === undefined || raw[keys[i]] === null) {
      continue;
    }
    value = raw[keys[i]];
    if (!isPlainObject(value)) {
      throw safeError('Invalid provider model profiles.');
    }
    return value;
  }
  return {};
}

function copySafeModelProfiles(value) {
  var profiles = {};
  var keys;
  var i;
  var key;
  var profile;
  if (!isPlainObject(value)) {
    return profiles;
  }
  keys = Object.keys(value).slice(0, 200);
  for (i = 0; i < keys.length; i += 1) {
    key = trim(keys[i]);
    profile = value[keys[i]];
    if (!key || key.length > 256 || !isPlainObject(profile)) {
      continue;
    }
    var safe = {};
    if (isPrimitive(profile.compatibility)) { safe.compatibility = profile.compatibility; }
    if (isPrimitive(profile.contextWindow)) { safe.contextWindow = profile.contextWindow; }
    if (isPrimitive(profile.maxModelLen)) { safe.contextWindow = safe.contextWindow || profile.maxModelLen; }
    if (isPrimitive(profile.nativeToolsSupported)) { safe.nativeToolsSupported = profile.nativeToolsSupported; }
    if (Object.keys(safe).length) {
      Object.defineProperty(profiles, key, { value: safe, enumerable: true, configurable: true, writable: true });
    }
  }
  return profiles;
}

function normalizeProviderDraft(raw) {
  var modelsRaw;
  var models = [];
  var i;
  if (!isPlainObject(raw)) {
    throw safeError('Invalid provider settings.');
  }
  modelsRaw = raw.models;
  if (modelsRaw === undefined || modelsRaw === null) {
    modelsRaw = [];
  }
  if (!Array.isArray(modelsRaw)) {
    throw safeError('Invalid provider models.');
  }
  for (i = 0; i < modelsRaw.length; i += 1) {
    if (typeof modelsRaw[i] !== 'string') {
      throw safeError('Invalid provider model.');
    }
    models.push(trim(modelsRaw[i]));
  }
  return {
    id: optionalString(raw.id, 'Invalid provider ID.'),
    name: optionalString(raw.name, 'Invalid provider name.'),
    endpoint: optionalString(raw.endpoint, 'Invalid provider endpoint.'),
    apiKey: optionalString(raw.apiKey, 'Invalid provider API key.'),
    hasApiKey: flag(raw.hasApiKey),
    headers: normalizeCredentialHeaders(raw.headers, 'provider'),
    models: models,
    modelProfiles: copySafeModelProfiles(providerProfilesFrom(raw))
  };
}

function sameProviderScope(draft, current) {
  var draftOrigin;
  var currentOrigin;
  if (!draft.id || !current || current.id !== draft.id) {
    return false;
  }
  draftOrigin = providers.originOf(draft.endpoint);
  currentOrigin = providers.originOf(current.endpoint);
  if (draftOrigin && currentOrigin) {
    return draftOrigin === currentOrigin;
  }
  return draft.endpoint === trim(current.endpoint);
}

function matchProvider(draft, list) {
  var i;
  for (i = 0; i < list.length; i += 1) {
    if (sameProviderScope(draft, list[i])) {
      return list[i];
    }
  }
  return null;
}

function matchHeader(headers, name) {
  var wanted = trim(name).toLowerCase();
  var i;
  var header;
  if (!Array.isArray(headers)) {
    return null;
  }
  for (i = 0; i < headers.length; i += 1) {
    header = headers[i];
    if (header && trim(header.name).toLowerCase() === wanted) {
      return header;
    }
  }
  return null;
}

function restoreCredentialHeaders(rows, match, changedMessage) {
  var headers = [];
  var row;
  var currentHeader;
  var i;
  for (i = 0; i < rows.length; i += 1) {
    row = rows[i];
    if (row.value !== '') {
      headers.push({ name: row.name, value: row.value });
      continue;
    }
    if (row.hasValue) {
      if (!match) {
        throw safeError(changedMessage);
      }
      currentHeader = matchHeader(tolerantArray(match.headers), row.name);
      headers.push({
        name: row.name,
        value: currentHeader && trim(currentHeader.value) !== '' ? trim(currentHeader.value) : ''
      });
      continue;
    }
    headers.push({ name: row.name, value: '' });
  }
  return headers;
}

function restoreProviderAgainst(raw, currentList) {
  var draft = normalizeProviderDraft(raw);
  var match = matchProvider(draft, currentList);
  var apiKey = '';
  var changedProviderMessage = 'Saved provider credentials cannot be reused after the provider endpoint origin changes. Enter the credentials again or clear them.';
  var headers;
  var candidate;
  var normalized;
  if (draft.apiKey !== '') {
    apiKey = draft.apiKey;
  } else if (draft.hasApiKey) {
    if (!match) {
      throw safeError(changedProviderMessage);
    }
    if (trim(match.apiKey) !== '') {
      apiKey = trim(match.apiKey);
    }
  }
  headers = restoreCredentialHeaders(draft.headers, match, changedProviderMessage);
  candidate = {
    id: draft.id,
    name: draft.name,
    endpoint: draft.endpoint,
    apiKey: apiKey,
    headers: headers,
    models: draft.models
  };
  if (Object.keys(draft.modelProfiles || {}).length) {
    candidate.modelProfiles = draft.modelProfiles;
  }
  normalized = providers.parseList(JSON.stringify([candidate]))[0];
  return normalized || candidate;
}

function normalizeServerDraft(raw) {
  var server = {};
  var i;
  var field;
  var value;
  if (!isPlainObject(raw)) {
    throw safeError('Invalid MCP server settings.');
  }
  for (i = 0; i < MCP_FIELDS.length; i += 1) {
    field = MCP_FIELDS[i];
    if (!hasOwn(raw, field)) {
      continue;
    }
    value = raw[field];
    if (field === 'enabled') {
      if (value === undefined || value === null || isPrimitive(value)) {
        server.enabled = value;
      } else {
        throw safeError('Invalid MCP server enabled value.');
      }
    } else if (field === 'maxToolCalls' && typeof value === 'number') {
      if (!isFinite(value)) {
        throw safeError('Invalid MCP server maxToolCalls.');
      }
      server[field] = value;
    } else {
      server[field] = optionalString(value, 'Invalid MCP server ' + field + '.');
    }
  }
  server.authorization = optionalString(raw.authorization, 'Invalid MCP server authorization.');
  server.hasAuthorization = flag(raw.hasAuthorization);
  server.headers = normalizeCredentialHeaders(raw.headers, 'MCP server');
  return server;
}

function matchServerInfo(draft, list) {
  var url = trim(draft && draft.url);
  var label = trim(draft && draft.label).toLowerCase();
  var matches = [];
  var byLabel = [];
  var i;
  var current;
  var currentUrl;
  for (i = 0; i < list.length; i += 1) {
    current = list[i];
    if (!isPlainObject(current)) {
      continue;
    }
    currentUrl = trim(current.url);
    if (url) {
      if (currentUrl === url) {
        matches.push(current);
      }
    } else if (!currentUrl && label && trim(current.label).toLowerCase() === label) {
      matches.push(current);
    }
  }
  if (!matches.length) {
    return { match: null, ambiguous: false, candidates: matches };
  }
  if (matches.length === 1) {
    return { match: matches[0], ambiguous: false, candidates: matches };
  }
  if (url) {
    for (i = 0; i < matches.length; i += 1) {
      if (trim(matches[i].label).toLowerCase() === label) {
        byLabel.push(matches[i]);
      }
    }
    if (byLabel.length === 1) {
      return { match: byLabel[0], ambiguous: false, candidates: matches };
    }
  }
  return { match: null, ambiguous: true, candidates: matches };
}

function draftServerHasMarkers(draft) {
  var i;
  if (draft.hasAuthorization) {
    return true;
  }
  for (i = 0; i < draft.headers.length; i += 1) {
    if (draft.headers[i].hasValue) {
      return true;
    }
  }
  return false;
}

function serverHasCredentialMarker(raw) {
  var headers;
  var i;
  if (!isPlainObject(raw)) {
    return false;
  }
  if (flag(raw.hasAuthorization)) {
    return true;
  }
  headers = tolerantArray(raw.headers);
  for (i = 0; i < headers.length; i += 1) {
    if (isPlainObject(headers[i]) && flag(headers[i].hasValue)) {
      return true;
    }
  }
  return false;
}

function restoreServerAgainst(raw, currentList) {
  var draft = normalizeServerDraft(raw);
  var info = matchServerInfo(draft, currentList);
  var match = info.match;
  var authorization = '';
  var headers;
  var changedServerMessage = 'Saved MCP credentials cannot be reused after the server URL changes. Enter the credentials again or clear them.';
  var ambiguousMessage = 'Saved MCP credentials are ambiguous because multiple servers share the same URL and label. Enter the credentials again or clear them.';
  var out = {};
  var i;
  var field;
  if (info.ambiguous && draftServerHasMarkers(draft)) {
    throw safeError(ambiguousMessage);
  }
  if (draft.authorization !== '') {
    authorization = draft.authorization;
  } else if (draft.hasAuthorization) {
    if (!match) {
      throw safeError(changedServerMessage);
    }
    if (trim(match.authorization) !== '') {
      authorization = trim(match.authorization);
    }
  }
  headers = restoreCredentialHeaders(draft.headers, match, changedServerMessage);
  for (i = 0; i < MCP_FIELDS.length; i += 1) {
    field = MCP_FIELDS[i];
    if (hasOwn(draft, field)) {
      out[field] = draft[field];
    }
  }
  out.authorization = authorization;
  out.headers = headers;
  return out;
}

function redactProviderList(value) {
  var list = providers.parseList(value);
  var redacted = list.map(function(provider) {
    var headers = provider.headers.map(function(header) {
      var row = { name: header.name, value: '' };
      if (trim(header.value) !== '') {
        row.hasValue = true;
      }
      return row;
    });
    var result = {
      id: provider.id,
      name: provider.name,
      endpoint: provider.endpoint,
      apiKey: '',
      headers: headers,
      models: provider.models.slice()
    };
    var profiles = copySafeModelProfiles(provider.modelProfiles);
    if (Object.keys(profiles).length) {
      result.modelProfiles = profiles;
    }
    if (trim(provider.apiKey) !== '') {
      result.hasApiKey = true;
    }
    return result;
  });
  return providers.serializeList(redacted);
}

function copyMcpBaseFields(raw) {
  var out = {};
  var i;
  var field;
  var value;
  if (!isPlainObject(raw)) {
    return out;
  }
  for (i = 0; i < MCP_FIELDS.length; i += 1) {
    field = MCP_FIELDS[i];
    if (!hasOwn(raw, field)) {
      continue;
    }
    value = raw[field];
    if (isPrimitive(value)) {
      out[field] = value;
    }
  }
  return out;
}

function redactMcpServers(value, includeMarkers) {
  var list = tolerantArray(value);
  var result = [];
  list.forEach(function(raw) {
    var server = copyMcpBaseFields(raw);
    var authorization = isPlainObject(raw) ? trim(raw.authorization) : '';
    var headers = [];
    var headersRaw = isPlainObject(raw) && Array.isArray(raw.headers) ? raw.headers : [];
    var i;
    var row;
    var header;
    server.authorization = '';
    if (includeMarkers && authorization !== '') {
      server.hasAuthorization = true;
    }
    for (i = 0; i < headersRaw.length; i += 1) {
      row = headersRaw[i];
      header = { name: '', value: '' };
      if (isPlainObject(row)) {
        header.name = typeof row.name === 'string' ? trim(row.name) : '';
        if (includeMarkers && typeof row.value === 'string' && trim(row.value) !== '') {
          header.hasValue = true;
        }
      }
      headers.push(header);
    }
    server.headers = headers;
    result.push(server);
  });
  return JSON.stringify(result);
}

function syncProviderFields(target, list) {
  var roles = [
    ['MainProviderId', 'Endpoint', 'ApiKey', 'ProviderHeadersJson', true],
    ['AudioProviderId', 'AudioEndpoint', 'AudioApiKey', 'AudioHeadersJson', false],
    ['TranscriptionProviderId', 'TranscriptionEndpoint', 'TranscriptionApiKey', 'TranscriptionHeadersJson', false],
    ['TtsProviderId', 'TtsEndpoint', 'TtsApiKey', 'TtsHeadersJson', false]
  ];
  roles.forEach(function(role) {
    var provider = null;
    var i;
    for (i = 0; i < list.length; i += 1) {
      if (list[i].id === target[role[0]]) {
        provider = list[i];
        break;
      }
    }
    if (!provider) {
      if (hasOwn(target, role[0])) {
        target[role[0]] = '';
      }
      if (hasOwn(target, role[1])) {
        target[role[1]] = '';
      }
      if (hasOwn(target, role[2])) {
        target[role[2]] = '';
      }
      if (hasOwn(target, role[3])) {
        target[role[3]] = '[]';
      }
      return;
    }
    if (hasOwn(target, role[0])) {
      target[role[0]] = provider.id;
    }
    if (hasOwn(target, role[1])) {
      target[role[1]] = provider.endpoint;
    }
    if (hasOwn(target, role[2])) {
      target[role[2]] = provider.apiKey;
    }
    if (hasOwn(target, role[3])) {
      target[role[3]] = providers.headerRecord(provider);
    }
  });
}

function clearChangedFlatCredentials(target, current, draft) {
  var pairs = [
    ['Endpoint', 'ApiKey', 'ProviderHeadersJson'],
    ['AudioEndpoint', 'AudioApiKey', 'AudioHeadersJson'],
    ['TranscriptionEndpoint', 'TranscriptionApiKey', 'TranscriptionHeadersJson'],
    ['TtsEndpoint', 'TtsApiKey', 'TtsHeadersJson']
  ];
  var i;
  var endpointKey;
  var secretKey;
  var headersKey;
  var before;
  var after;
  var beforeOrigin;
  var afterOrigin;
  for (i = 0; i < pairs.length; i += 1) {
    endpointKey = pairs[i][0];
    secretKey = pairs[i][1];
    headersKey = pairs[i][2];
    if (!hasOwn(draft, endpointKey)) {
      continue;
    }
    before = trim(current && current[endpointKey]);
    after = trim(draft[endpointKey]);
    beforeOrigin = providers.originOf(before);
    afterOrigin = providers.originOf(after);
    if (beforeOrigin && afterOrigin ? beforeOrigin !== afterOrigin : before !== after) {
      target[secretKey] = '';
      target[headersKey] = '[]';
    }
  }
}

function copyFlatSettings(source, backup) {
  var output = {};
  var keys = Object.keys(source);
  var i;
  var key;
  var value;
  for (i = 0; i < keys.length; i += 1) {
    key = keys[i];
    if (!hasOwn(ALLOWED_SETTING_KEYS, key) ||
        (backup ? hasOwn(EXCLUDED_BACKUP_KEYS, key) :
          (EXCLUDED_BACKUP_KEYS[key] && key !== 'ProvidersJson') || SECRET_KEYS[key] || HEADER_KEYS[key])) {
      continue;
    }
    value = source[key];
    if (key === 'ProvidersJson') {
      output[key] = redactProviderList(value);
    } else if (key === 'McpServersJson') {
      output[key] = redactMcpServers(value, !backup);
    } else if (key === 'PluginSourcesJson' || key === 'PluginActionsJson') {
      if (typeof value === 'string') {
        output[key] = value;
      } else if (Array.isArray(value)) {
        output[key] = JSON.stringify(value);
      } else if (isPrimitive(value)) {
        output[key] = backup ? value : String(value);
      }
    } else if (isPrimitive(value)) {
      output[key] = value;
    }
  }
  return output;
}

function redact(input) {
  if (!isPlainObject(input)) {
    throw safeError('Invalid settings.');
  }
  return copyFlatSettings(input, false);
}

function restore(input, current) {
  var output = {};
  var currentKeys;
  var i;
  var key;
  var value;
  var currentList;
  var restoredList;
  var rawServers;
  var currentServers;
  var restoredServers;
  if (!isPlainObject(input)) {
    throw safeError('Invalid settings draft.');
  }
  if (!isPlainObject(current)) {
    throw safeError('Invalid current settings.');
  }
  currentKeys = Object.keys(ALLOWED_SETTING_KEYS);
  for (i = 0; i < currentKeys.length; i += 1) {
    key = currentKeys[i];
    if (hasOwn(current, key) && isPrimitive(current[key])) {
      output[key] = current[key];
    }
  }
  if (hasOwn(current, 'MemoriesJson') && isPrimitive(current.MemoriesJson)) {
    output.MemoriesJson = current.MemoriesJson;
  }
  Object.keys(input).forEach(function(draftKey) {
    if (!hasOwn(ALLOWED_DRAFT_KEYS, draftKey) || SECRET_KEYS[draftKey] || HEADER_KEYS[draftKey] ||
        EXCLUDED_BACKUP_KEYS[draftKey] && draftKey !== 'ProvidersJson' && draftKey !== 'McpServersJson' && draftKey !== 'MemoriesJson') {
      return;
    }
    if (draftKey === 'ProvidersJson' || draftKey === 'McpServersJson' || draftKey === 'MemoriesJson') {
      return;
    }
    value = input[draftKey];
    if (!isPrimitive(value)) {
      throw safeError('Invalid setting value in settings draft.');
    }
    output[draftKey] = value;
  });
  if (hasOwn(input, 'MemoriesJson') && input.MemoriesJson !== undefined) {
    if (typeof input.MemoriesJson !== 'string') {
      throw safeError('Invalid MemoriesJson value.');
    }
    output.MemoriesJson = input.MemoriesJson;
  }
  currentList = currentProviders(current);
  if (hasOwn(input, 'ProvidersJson') && input.ProvidersJson !== undefined) {
    restoredList = requireArrayValue(input.ProvidersJson, 'Invalid provider settings.').map(function(raw) {
      return restoreProviderAgainst(raw, currentList);
    });
    output.ProvidersJson = providers.serializeList(restoredList);
    syncProviderFields(output, restoredList);
  }
  clearChangedFlatCredentials(output, current, input);
  currentServers = currentMcpServers(current);
  if (hasOwn(input, 'McpServersJson') && input.McpServersJson !== undefined) {
    rawServers = requireArrayValue(input.McpServersJson, 'Invalid MCP server settings.');
    restoredServers = rawServers.map(function(raw) {
      return restoreServerAgainst(raw, currentServers);
    });
    output.McpServersJson = JSON.stringify(restoredServers);
  }
  return output;
}

function restoreProvider(draftProvider, currentSettings) {
  if (!isPlainObject(draftProvider)) {
    throw safeError('Invalid provider settings.');
  }
  if (!isPlainObject(currentSettings)) {
    throw safeError('Invalid current settings.');
  }
  return restoreProviderAgainst(draftProvider, currentProviders(currentSettings));
}

function restoreServer(draftServer, currentSettings) {
  if (!isPlainObject(draftServer)) {
    throw safeError('Invalid MCP server settings.');
  }
  if (!isPlainObject(currentSettings)) {
    throw safeError('Invalid current settings.');
  }
  return restoreServerAgainst(draftServer, currentMcpServers(currentSettings));
}

function exportBackup(settingsDraft) {
  if (!isPlainObject(settingsDraft)) {
    throw safeError('Invalid settings draft.');
  }
  return {
    app: 'llm_thing',
    version: 1,
    settings: copyFlatSettings(settingsDraft, true)
  };
}

function utf8ByteLength(value) {
  var length = 0;
  var i;
  var code;
  for (i = 0; i < value.length; i += 1) {
    code = value.charCodeAt(i);
    if (code < 0x80) {
      length += 1;
    } else if (code < 0x800) {
      length += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      code = value.charCodeAt(i + 1);
      if (code >= 0xdc00 && code <= 0xdfff) {
        length += 4;
        i += 1;
      } else {
        length += 3;
      }
    } else {
      length += 3;
    }
  }
  return length;
}

function parseBackupEnvelope(input) {
  var parsed = input;
  var serialized;
  var inner;
  var wrappers = 0;
  if (typeof input === 'string') {
    parsed = trim(input);
    if (!parsed) {
      throw safeError('Paste settings JSON to import.');
    }
    if (utf8ByteLength(parsed) > MAX_BACKUP_BYTES) {
      throw safeError('Settings JSON is too large (maximum 512 KiB).');
    }
    try {
      parsed = JSON.parse(parsed);
    } catch (e) {
      throw safeError('Invalid JSON: settings backup could not be parsed.');
    }
  } else if (input && typeof input === 'object') {
    try {
      serialized = JSON.stringify(input);
    } catch (e) {
      throw safeError('Invalid JSON: settings backup could not be parsed.');
    }
    if (typeof serialized === 'string' && utf8ByteLength(serialized) > MAX_BACKUP_BYTES) {
      throw safeError('Settings JSON is too large (maximum 512 KiB).');
    }
  } else {
    throw safeError('Settings JSON must be an object.');
  }
  while (isPlainObject(parsed) && hasOwn(parsed, 'value')) {
    wrappers += 1;
    if (wrappers > 16) {
      throw safeError('Invalid JSON in value: nesting is too deep.');
    }
    parsed = parsed.value;
    if (typeof parsed === 'string') {
      try {
        parsed = JSON.parse(parsed);
      } catch (e) {
        throw safeError('Invalid JSON in value: settings backup could not be parsed.');
      }
    }
  }
  if (!isPlainObject(parsed)) {
    throw safeError('Settings JSON must be an object.');
  }
  if (hasOwn(parsed, 'settings')) {
    if (hasOwn(parsed, 'app') && parsed.app !== 'llm_thing') {
      throw safeError('Settings backup is for a different app.');
    }
    if (hasOwn(parsed, 'version') && parsed.version !== 1 && parsed.version !== '1') {
      throw safeError('Unsupported settings version.');
    }
    inner = parsed.settings;
    while (isPlainObject(inner) && hasOwn(inner, 'value')) {
      inner = inner.value;
      if (typeof inner === 'string') {
        try {
          inner = JSON.parse(inner);
        } catch (e) {
          throw safeError('Invalid settings object.');
        }
      }
    }
    if (!isPlainObject(inner)) {
      throw safeError('Settings envelope must contain a settings object.');
    }
    return inner;
  }
  if (hasOwn(parsed, 'app') || hasOwn(parsed, 'version')) {
    throw safeError('Settings envelope is missing a settings object.');
  }
  return parsed;
}

function normalizeToggle(value) {
  var text;
  if (value === true || value === 1) {
    return true;
  }
  if (value === false || value === 0) {
    return false;
  }
  if (typeof value !== 'string') {
    return null;
  }
  text = trim(value).toLowerCase();
  if (text === '1' || text === 'true') {
    return true;
  }
  if (text === '' || text === '0' || text === 'false') {
    return false;
  }
  return null;
}

function isFiniteNumberValue(value) {
  var text;
  if (typeof value === 'number') {
    return isFinite(value);
  }
  if (typeof value !== 'string') {
    return false;
  }
  text = trim(value);
  if (!text || !/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) {
    return false;
  }
  return isFinite(Number(text));
}

function isColorValue(value) {
  var number;
  if (!isFiniteNumberValue(value)) {
    return false;
  }
  number = Number(value);
  return number >= 0 && number <= 16777215;
}

function matchedOption(options, value) {
  var stringValue = String(value);
  var i;
  if (!options || !options.length || value === null || typeof value === 'object') {
    return null;
  }
  for (i = 0; i < options.length; i += 1) {
    if (String(options[i].value) === stringValue) {
      return options[i];
    }
  }
  return null;
}

function normalizeImportedValue(key, value) {
  var item = CONFIG_ITEMS[key] || {};
  var type = item.type;
  var defaultValue = settings.DEFAULT_SETTINGS[key];
  var normalized;
  var option;
  if (type === 'toggle' || (!CONFIG_ITEMS[key] && typeof defaultValue === 'boolean')) {
    normalized = normalizeToggle(value);
    if (normalized === null) {
      return { ok: false };
    }
    return { ok: true, value: normalized };
  }
  if (type === 'select') {
    option = matchedOption(item.options, value);
    if (!option) {
      return { ok: false };
    }
    return { ok: true, value: String(option.value) };
  }
  if (type === 'color' || (!CONFIG_ITEMS[key] && COLOR_KEYS[key])) {
    if (!isColorValue(value)) {
      return { ok: false };
    }
    return { ok: true, value: Number(value) };
  }
  if ((item.attributes && item.attributes.type === 'number') ||
      (!CONFIG_ITEMS[key] && typeof defaultValue === 'number')) {
    if (!isFiniteNumberValue(value)) {
      return { ok: false };
    }
    return { ok: true, value: Number(value) };
  }
  if (value === null || typeof value === 'object' || typeof value === 'function' || typeof value === 'symbol') {
    return { ok: false };
  }
  return { ok: true, value: String(value) };
}

function parseBackupMcpValue(value) {
  var parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch (e) {
      return null;
    }
  }
  return Array.isArray(parsed) ? parsed : null;
}

function importMcpValue(importedList, draftValue) {
  var draftList = tolerantArray(draftValue);
  var output = [];
  var ambiguousMessage = 'Saved MCP credentials are ambiguous because multiple servers share the same URL and label. Enter the credentials again or clear them.';
  importedList.forEach(function(raw) {
    var server = copyMcpBaseFields(raw);
    var info = matchServerInfo(raw, draftList);
    var match = info.match;
    var authorization = isPlainObject(raw) ? trim(raw.authorization) : '';
    var headers = [];
    var headersRaw = isPlainObject(raw) && Array.isArray(raw.headers) ? raw.headers : [];
    var needsMarkers = authorization === '';
    var ambiguousHasMarkers = false;
    var i;
    var row;
    var draftHeader;
    var header;
    for (i = 0; i < headersRaw.length; i += 1) {
      if (!isPlainObject(headersRaw[i]) || trim(headersRaw[i].value) === '') {
        needsMarkers = true;
      }
    }
    if (info.ambiguous && needsMarkers) {
      for (i = 0; i < info.candidates.length; i += 1) {
        if (serverHasCredentialMarker(info.candidates[i])) {
          ambiguousHasMarkers = true;
          break;
        }
      }
      if (ambiguousHasMarkers) {
        throw safeError(ambiguousMessage);
      }
    }
    if (authorization !== '') {
      server.authorization = authorization;
    } else {
      server.authorization = '';
      if (match && flag(match.hasAuthorization)) {
        server.hasAuthorization = true;
      } else if (match && trim(match.authorization) !== '') {
        server.authorization = trim(match.authorization);
      }
    }
    for (i = 0; i < headersRaw.length; i += 1) {
      row = headersRaw[i];
      if (!isPlainObject(row)) {
        header = { name: '', value: '' };
        headers.push(header);
        continue;
      }
      header = { name: trim(row.name), value: trim(row.value) };
      if (header.value === '' && match) {
        draftHeader = matchHeader(tolerantArray(match.headers), header.name);
        if (draftHeader) {
          if (flag(draftHeader.hasValue)) {
            header.hasValue = true;
          } else if (trim(draftHeader.value) !== '') {
            header.value = trim(draftHeader.value);
          }
        }
      }
      headers.push(header);
    }
    server.authorization = server.authorization || '';
    server.headers = headers;
    output.push(server);
  });
  return JSON.stringify(output);
}

function cloneDraft(settingsDraft) {
  var output = {};
  var keys;
  var i;
  var key;
  var value;
  if (!isPlainObject(settingsDraft)) {
    throw safeError('Invalid settings draft.');
  }
  keys = Object.keys(settingsDraft);
  for (i = 0; i < keys.length; i += 1) {
    key = keys[i];
    if (!hasOwn(ALLOWED_DRAFT_KEYS, key) || hasOwn(SECRET_KEYS, key) || hasOwn(HEADER_KEYS, key)) {
      continue;
    }
    value = settingsDraft[key];
    if (value === undefined) {
      continue;
    }
    if (!isPrimitive(value)) {
      throw safeError('Invalid setting value in settings draft.');
    }
    output[key] = value;
  }
  return output;
}

function importBackup(backupObject, settingsDraft) {
  var backup;
  var output;
  var keys;
  var i;
  var key;
  var value;
  var result;
  var importedServers;
  if (!isPlainObject(settingsDraft)) {
    throw safeError('Invalid settings draft.');
  }
  backup = parseBackupEnvelope(backupObject);
  output = cloneDraft(settingsDraft);
  keys = Object.keys(backup);
  for (i = 0; i < keys.length; i += 1) {
    key = keys[i];
    if (!hasOwn(ALLOWED_SETTING_KEYS, key) || hasOwn(EXCLUDED_BACKUP_KEYS, key)) {
      continue;
    }
    value = backup[key];
    if (key === 'McpServersJson') {
      importedServers = parseBackupMcpValue(value);
      if (importedServers !== null) {
        output.McpServersJson = importMcpValue(importedServers, output.McpServersJson);
      }
      continue;
    }
    result = normalizeImportedValue(key, value);
    if (result.ok) {
      output[key] = result.value;
    }
  }
  return output;
}

module.exports = {
  redact: redact,
  restore: restore,
  restoreProvider: restoreProvider,
  restoreServer: restoreServer,
  exportBackup: exportBackup,
  importBackup: importBackup
};
