var MAX_RETRY_CAPSULE_BYTES = 64 * 1024;
var MAX_RETRY_CAPSULE_NODES = 4096;
var MAX_RETRY_CAPSULE_DEPTH = 32;

// Only request-shaping settings survive into a final-only retry. Provider
// catalogues, unrelated credentials, plugin/MCP config, and tool settings are
// intentionally excluded so they cannot suppress recovery or replay actions.
var FINAL_ONLY_SETTING_KEYS = [
  'Endpoint',
  'EffectiveEndpoint',
  '_effectiveEndpoint',
  'ApiMode',
  'Model',
  'ApiKey',
  'ProviderHeadersJson',
  'MainProviderId',
  'RequestTimeoutMs',
  'MaxOutputTokens',
  'MaxTokensField',
  'ReasoningEffort',
  'ShowThinking',
  'StreamResponses',
  'SpokenReplies',
  'PerformanceDiagnostics',
  'ShowInputContextSize',
  'ShowOutputContextSize',
  'PreserveChats',
  'FontSize',
  'SystemPrompt',
  'ContextWindow',
  'ModelCompatibility',
  'NativeToolsSupported',
  '_pinnedProtocol',
  '_turnStart'
];

function addRetryCapsuleBytes(state, amount) {
  if (amount < 0 || state.bytes + amount > MAX_RETRY_CAPSULE_BYTES) {
    return false;
  }
  state.bytes += amount;
  return true;
}

function addRetryCapsuleString(state, value) {
  var i;
  var code;
  var next;

  if (typeof value !== 'string' || value.length > MAX_RETRY_CAPSULE_BYTES ||
      !addRetryCapsuleBytes(state, 2)) {
    return false;
  }
  for (i = 0; i < value.length; i += 1) {
    code = value.charCodeAt(i);
    if (code === 0x22 || code === 0x5c) {
      if (!addRetryCapsuleBytes(state, 2)) { return false; }
    } else if (code < 0x20) {
      if (!addRetryCapsuleBytes(state,
          code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d ? 2 : 6)) {
        return false;
      }
    } else if (code <= 0x7f) {
      if (!addRetryCapsuleBytes(state, 1)) { return false; }
    } else if (code <= 0x7ff) {
      if (!addRetryCapsuleBytes(state, 2)) { return false; }
    } else if (code >= 0xd800 && code <= 0xdbff) {
      next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        if (!addRetryCapsuleBytes(state, 4)) { return false; }
        i += 1;
      } else if (!addRetryCapsuleBytes(state, 6)) {
        return false;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      if (!addRetryCapsuleBytes(state, 6)) { return false; }
    } else if (!addRetryCapsuleBytes(state, 3)) {
      return false;
    }
  }
  return true;
}

function cloneBoundedRetryValue(value, state, depth) {
  var type;
  var result;
  var key;
  var child;
  var count = 0;
  var separator = false;
  var i;
  var numberText;

  if (depth > MAX_RETRY_CAPSULE_DEPTH || state.nodes >= MAX_RETRY_CAPSULE_NODES) {
    return undefined;
  }
  state.nodes += 1;
  if (value === null) {
    return addRetryCapsuleBytes(state, 4) ? null : undefined;
  }

  type = typeof value;
  if (type === 'string') {
    return addRetryCapsuleString(state, value) ? value : undefined;
  }
  if (type === 'boolean') {
    return addRetryCapsuleBytes(state, value ? 4 : 5) ? value : undefined;
  }
  if (type === 'number') {
    if (!isFinite(value)) { return undefined; }
    numberText = String(value);
    return addRetryCapsuleBytes(state, numberText.length) ? value : undefined;
  }
  if (type !== 'object') {
    return undefined;
  }

  if (Object.prototype.toString.call(value) === '[object Array]') {
    if (value.length > MAX_RETRY_CAPSULE_NODES - state.nodes ||
        !addRetryCapsuleBytes(state, 1)) {
      return undefined;
    }
    result = [];
    for (i = 0; i < value.length; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(value, i) ||
          (i > 0 && !addRetryCapsuleBytes(state, 1))) {
        return undefined;
      }
      child = cloneBoundedRetryValue(value[i], state, depth + 1);
      if (child === undefined) { return undefined; }
      result.push(child);
    }
    return addRetryCapsuleBytes(state, 1) ? result : undefined;
  }
  if (Object.prototype.toString.call(value) !== '[object Object]' ||
      !addRetryCapsuleBytes(state, 1)) {
    return undefined;
  }

  result = Object.create(null);
  for (key in value) {
    count += 1;
    if (count > MAX_RETRY_CAPSULE_NODES || state.nodes >= MAX_RETRY_CAPSULE_NODES) {
      return undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      continue;
    }
    if ((separator && !addRetryCapsuleBytes(state, 1)) ||
        !addRetryCapsuleString(state, key) || !addRetryCapsuleBytes(state, 1)) {
      return undefined;
    }
    child = cloneBoundedRetryValue(value[key], state, depth + 1);
    if (child === undefined) { return undefined; }
    result[key] = child;
    separator = true;
  }
  return addRetryCapsuleBytes(state, 1) ? result : undefined;
}

function cloneBoundedRetryCapsule(capsule) {
  var state = { bytes: 0, nodes: 0 };
  var copy = cloneBoundedRetryValue(capsule, state, 0);
  var serialized;
  var bytes = 0;
  var i;
  var code;
  var next;

  if (copy === undefined) {
    return null;
  }
  try {
    serialized = JSON.stringify(copy);
  } catch (e) {
    return null;
  }
  if (typeof serialized !== 'string' || serialized.length > MAX_RETRY_CAPSULE_BYTES) {
    return null;
  }
  for (i = 0; i < serialized.length; i += 1) {
    code = serialized.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < serialized.length &&
        (next = serialized.charCodeAt(i + 1)) >= 0xdc00 && next <= 0xdfff) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
    if (bytes > MAX_RETRY_CAPSULE_BYTES) {
      return null;
    }
  }
  return copy;
}

function isRetainedSettingValue(value) {
  return value === null || typeof value === 'string' ||
    typeof value === 'number' || typeof value === 'boolean';
}

function buildFinalOnlySettings(settings) {
  var result;
  var source;
  var i;
  var key;
  var value;

  if (!settings || Object.prototype.toString.call(settings) !== '[object Object]') {
    return null;
  }
  source = settings;
  result = {};
  for (i = 0; i < FINAL_ONLY_SETTING_KEYS.length; i += 1) {
    key = FINAL_ONLY_SETTING_KEYS[i];
    if (!Object.prototype.hasOwnProperty.call(source, key)) {
      continue;
    }
    value = source[key];
    if (!isRetainedSettingValue(value)) {
      continue;
    }
    result[key] = value;
  }
  return result;
}

module.exports = {
  MAX_RETRY_CAPSULE_BYTES: MAX_RETRY_CAPSULE_BYTES,
  MAX_RETRY_CAPSULE_NODES: MAX_RETRY_CAPSULE_NODES,
  MAX_RETRY_CAPSULE_DEPTH: MAX_RETRY_CAPSULE_DEPTH,
  FINAL_ONLY_SETTING_KEYS: FINAL_ONLY_SETTING_KEYS,
  addRetryCapsuleBytes: addRetryCapsuleBytes,
  addRetryCapsuleString: addRetryCapsuleString,
  cloneBoundedRetryValue: cloneBoundedRetryValue,
  cloneBoundedRetryCapsule: cloneBoundedRetryCapsule,
  buildFinalOnlySettings: buildFinalOnlySettings
};
