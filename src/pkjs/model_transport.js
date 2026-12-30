var STREAM_SUPPORT_TTL_MS = 5 * 60 * 1000;
var MAX_TOKENS_FALLBACK_TTL_MS = 5 * 60 * 1000;
var MAX_RUNTIME_ENTRIES = 32;

function trim(value) {
  return String(value === undefined || value === null ? '' : value).replace(/^\s+|\s+$/g, '');
}

function providerBase(endpoint) {
  var raw = trim(endpoint);
  if (!raw) {
    return '';
  }
  raw = raw.replace(/[?#].*$/, '').replace(/\/+$/, '');
  raw = raw.replace(/\/(?:responses|chat\/completions|messages)$/i, '');
  raw = raw.replace(/\/+$/, '');
  return raw.toLowerCase();
}

function capabilityKey(settings) {
  settings = settings || {};
  return [providerBase(settings.Endpoint), trim(settings.Model), trim(settings.MainProviderId)].join('|');
}

function nowValue(now) {
  return typeof now === 'number' ? now : Date.now();
}

function createRuntime() {
  var streamMap = {};
  var maxTokensMap = {};

  function mark(map, key, now) {
    var count = 0;
    var name;
    if (Object.keys(map).length >= MAX_RUNTIME_ENTRIES) {
      map = {};
    }
    map[key] = nowValue(now);
    return map;
  }

  function active(map, key, now, ttl) {
    var markedAt = map[key];
    if (!markedAt) {
      return false;
    }
    if (nowValue(now) - markedAt > ttl) {
      delete map[key];
      return false;
    }
    return true;
  }

  function clear(map, key) {
    delete map[key];
  }

  return {
    streamUnsupported: function(settings, now) {
      return active(streamMap, capabilityKey(settings), now, STREAM_SUPPORT_TTL_MS);
    },
    markStreamUnsupported: function(settings, now) {
      var key = capabilityKey(settings);
      streamMap = mark(streamMap, key, now);
      return key;
    },
    clearStreamUnsupported: function(settings) {
      clear(streamMap, capabilityKey(settings));
    },
    maxTokensFallback: function(settings, now) {
      return active(maxTokensMap, capabilityKey(settings), now, MAX_TOKENS_FALLBACK_TTL_MS);
    },
    markMaxTokensFallback: function(settings, now) {
      var key = capabilityKey(settings);
      maxTokensMap = mark(maxTokensMap, key, now);
      return key;
    },
    clearMaxTokensFallback: function(settings) {
      clear(maxTokensMap, capabilityKey(settings));
    }
  };
}

function utf8ByteLength(value) {
  var text = String(value === undefined || value === null ? '' : value);
  var bytes = 0;
  var i;
  var code;
  var next;

  for (i = 0; i < text.length; i += 1) {
    code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }

  return bytes;
}

function sanitizeFinishReason(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/[^A-Za-z0-9_.:-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .substring(0, 64);
}

function extractFinishReason(json) {
  var choice;
  if (!json || typeof json !== 'object') {
    return '';
  }
  if (json.choices && json.choices.length) {
    choice = json.choices[0] || {};
    if (choice.finish_reason !== undefined && choice.finish_reason !== null &&
        choice.finish_reason !== '') {
      return String(choice.finish_reason);
    }
  }
  if (json.stop_reason) {
    return String(json.stop_reason);
  }
  if (json.incomplete_details && json.incomplete_details.reason) {
    return String(json.incomplete_details.reason);
  }
  if (json.status) {
    return String(json.status);
  }
  return '';
}

function usageToken(usage, names) {
  var i;
  var value;
  if (!usage) {
    return 0;
  }
  for (i = 0; i < names.length; i += 1) {
    value = usage[names[i]];
    if (value !== undefined && value !== null) {
      value = parseInt(value, 10);
      if (!isNaN(value) && value >= 0) {
        return value;
      }
    }
  }
  return 0;
}

function extractUsage(json) {
  var usage = json && json.usage;
  var details;
  var cached;
  if (!usage) {
    return { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
  }
  details = usage.input_tokens_details || usage.prompt_tokens_details || {};
  cached = usageToken(details, ['cached_tokens']);
  if (!cached) {
    cached = usageToken(usage, ['cache_read_input_tokens']);
  }
  return {
    inputTokens: usageToken(usage, ['input_tokens', 'prompt_tokens']),
    outputTokens: usageToken(usage, ['output_tokens', 'completion_tokens']),
    cachedTokens: cached
  };
}

function metricNumber(value) {
  var number = Number(value);
  if (!isFinite(number) || number < 0) {
    return 0;
  }
  return Math.floor(number);
}

function formatMetrics(metrics) {
  metrics = metrics || {};
  return 'performance modelMs=' + metricNumber(metrics.modelMs) +
    ' status=' + metricNumber(metrics.status) +
    ' finish=' + (sanitizeFinishReason(metrics.finish) || 'none') +
    ' bytes=' + metricNumber(metrics.bytes) +
    ' responseBytes=' + metricNumber(metrics.responseBytes) +
    ' inputTokens=' + metricNumber(metrics.inputTokens) +
    ' outputTokens=' + metricNumber(metrics.outputTokens) +
    ' cachedTokens=' + metricNumber(metrics.cachedTokens) +
    ' retries=' + metricNumber(metrics.retries);
}

function isTransientStatus(status) {
  return status === 408 || status === 429 || (status >= 500 && status < 600);
}

function isContextOverflowError(status, body) {
  var text;
  if (status !== 400 && status !== 413 && status !== 422) {
    return false;
  }
  text = String(body || '').toLowerCase();
  if (/context[_\s-]*(?:length|window|limit)/.test(text) &&
      /(?:exceed|overflow|too (?:long|large|many)|maximum|max|limit|reduce)/.test(text)) {
    return true;
  }
  return /(?:context_length_exceeded|maximum context|max context|prompt (?:is )?too long|input (?:is )?too long|too many tokens|token limit|reduce (?:the )?(?:length|number of tokens)|request too large)/.test(text);
}

function isProtocolEndpointUnsupported(status, body) {
  var text = String(body || '').toLowerCase();
  var route = '(?:https?:\\/\\/|\\/)[a-z0-9._~%\\/-]+';
  var qualifier = '(?:unsupported|not supported|not found|unknown|unrecognized|invalid|not allowed|not implemented|does not exist|missing|no such)';
  var gap = '[\\s:,;()\\-]+(?:(?:is|was)\\s+)?';

  if (status === 405) {
    return true;
  }
  if (status !== 400 && status !== 404 && status !== 422) {
    return false;
  }
  if (new RegExp('\\b(?:endpoint|path|route)(?:\\s+' + route + ')?' + gap + qualifier + '\\b').test(text)) {
    return true;
  }
  if (new RegExp('\\b(?:unknown|unsupported|unrecognized|invalid|missing|no such)\\s+(?:api\\s+)?(?:endpoint|path|route)\\b(?:\\s+' + route + ')?').test(text)) {
    return true;
  }
  if (new RegExp(route + gap + qualifier + '\\b').test(text)) {
    return true;
  }
  if (new RegExp('\\b(?:cannot|can\'t|can not)\\s+(?:post|get|put|delete|patch|head)\\s+' + route).test(text)) {
    return true;
  }
  return new RegExp('\\b(?:post|get|put|delete|patch|head)\\s+' + route + gap +
    '(?:not supported|unsupported|not allowed|method not allowed|not implemented)\\b').test(text);
}

function classifyReasoningError(status, body) {
  var text = String(body || '').toLowerCase();
  var negative;
  var summary;
  var effort;
  if (status !== 400 && status !== 422) {
    return '';
  }
  negative = /(?:unsupported|not supported|does not support|doesn't support|not allowed|not permitted|unknown|unrecognized|unexpected|invalid|extra|no such|not implemented|rejected)/.test(text);
  if (!negative) {
    return '';
  }
  if (!/(?:reasoning|summary|effort)/.test(text)) {
    return '';
  }
  summary = /\bsummary\b|reasoning[._\s-]*summary/.test(text);
  effort = /\beffort\b|reasoning[._\s-]*effort/.test(text);
  if (summary && !effort) {
    return 'summary';
  }
  if (effort && !summary) {
    return 'effort';
  }
  return 'all';
}

function isUnsupportedMaxCompletionTokensError(status, body) {
  var text = String(body || '').toLowerCase();
  if (status !== 400 && status !== 422) {
    return false;
  }
  if (text.indexOf('max_completion_tokens') === -1) {
    return false;
  }
  if (/(?:unsupported|not supported|does not support|doesn't support|unknown|unrecognized|unexpected|invalid|extra|not allowed|not permitted|no such|use\s+max_tokens)/.test(text)) {
    return true;
  }
  return text.indexOf('max_tokens') !== -1 && /\buse\b/.test(text);
}

function isToolsUnsupportedError(status, body, sentNativeTools) {
  var text = String(body || '').toLowerCase();
  if (!sentNativeTools) {
    return false;
  }
  if (status !== 400 && status !== 404 && status !== 422 && status !== 405 && status !== 501) {
    return false;
  }
  if (!/(?:\btools?\b|\bfunctions?\b|function[_ -]?call|tool[_ -]?call|tool[_ -]?choice|native tools)/.test(text)) {
    return false;
  }
  if (/(?:unsupported|not supported|does not support|doesn't support|not available|not allowed|not permitted|not implemented|prohibited)/.test(text)) {
    return true;
  }
  if (/\bno\s+(?:native\s+)?tools?\b/.test(text)) {
    return true;
  }
  if (/\btools?\b[^.]{0,30}\bdisabled\b/.test(text)) {
    return true;
  }
  return /(?:unknown|unrecognized)\s+(?:tools?|functions?|function[_\s-]?calling|tool[_\s-]?choice)/.test(text);
}

module.exports = {
  STREAM_SUPPORT_TTL_MS: STREAM_SUPPORT_TTL_MS,
  MAX_TOKENS_FALLBACK_TTL_MS: MAX_TOKENS_FALLBACK_TTL_MS,
  createRuntime: createRuntime,
  providerBase: providerBase,
  capabilityKey: capabilityKey,
  utf8ByteLength: utf8ByteLength,
  sanitizeFinishReason: sanitizeFinishReason,
  extractFinishReason: extractFinishReason,
  extractUsage: extractUsage,
  formatMetrics: formatMetrics,
  isTransientStatus: isTransientStatus,
  isContextOverflowError: isContextOverflowError,
  isProtocolEndpointUnsupported: isProtocolEndpointUnsupported,
  classifyReasoningError: classifyReasoningError,
  isUnsupportedMaxCompletionTokensError: isUnsupportedMaxCompletionTokensError,
  isToolsUnsupportedError: isToolsUnsupportedError
};
