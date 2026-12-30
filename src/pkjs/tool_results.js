var MAX_TOOL_RESULT_CHARS = 6000;
var MAX_TOOL_RESULTS_TOTAL_CHARS = 12000;
var TOOL_RESULT_TRUNCATION_SUFFIX = '... [truncated]';
var TOOL_RESULT_ERROR_RESERVE_CHARS = 192;
var TOOL_RESULT_ERROR_OMISSION = 'Tool result omitted: budget exhausted';
var TOOL_ERROR_OMISSION = 'Tool error omitted: exceeds reserved allowance';
var TOOL_CAP_NOTICE = 'Tool call budget exhausted. FINAL ANSWER ONLY. Use output.';

function safeJson(value) {
  try {
    return JSON.stringify(value);
  } catch (e) {
    return 'null';
  }
}

function buildToolCapNotice() {
  return TOOL_CAP_NOTICE;
}

function formatToolResultOutput(result) {
  var sanitized = sanitizeToolResult(result);
  if (sanitized.error) { return safeJson({ error: sanitized.error }); }
  return safeJson({ result: sanitized.result });
}

function capErrorText(value) {
  var text = String(value || '');
  var suffix = '... [truncated]';
  var maximum = 900;
  if (text.length <= maximum) { return text; }
  return text.substring(0, maximum - suffix.length) + suffix;
}

function baseMetadataObject(result) {
  var output = {};
  if (!result || typeof result !== 'object') { result = {}; }
  if (result.id !== undefined) { output.id = capErrorText(result.id).substring(0, 128); }
  if (result.call_id !== undefined) { output.call_id = capErrorText(result.call_id).substring(0, 128); }
  if (result.name !== undefined) { output.name = capErrorText(result.name).substring(0, 128); }
  return output;
}

function metadataKeyLength(field) {
  if (field === 'call_id') { return 10; }
  if (field === 'name') { return 7; }
  return 5;
}

function truncateMetadataObject(raw, maxSerializedLength) {
  var fields = ['id', 'call_id', 'name'];
  var output = {};
  var i;
  var field;
  var separator;
  var maxValueLength;
  var value;
  var currentLength = 2;
  var fieldLength;

  if (maxSerializedLength < 2) { return output; }
  for (i = 0; i < fields.length; i += 1) {
    field = fields[i];
    if (!Object.prototype.hasOwnProperty.call(raw, field)) { continue; }
    separator = currentLength > 2 ? 1 : 0;
    maxValueLength = maxSerializedLength - currentLength - separator - metadataKeyLength(field);
    if (maxValueLength < 2) { continue; }
    value = capSerializedString(raw[field], maxValueLength, '...');
    if (value === null) { value = capSerializedString(raw[field], maxValueLength, ''); }
    if (value === null) { continue; }
    output[field] = value;
    fieldLength = safeJson(value).length;
    currentLength += separator + metadataKeyLength(field) + fieldLength;
  }
  return output;
}

function metadataObject(result) {
  var raw = baseMetadataObject(result);
  var cap;
  if (!result || typeof result !== 'object') { return raw; }
  cap = result._toolResultMetadataCap;
  if (typeof cap !== 'number' || !isFinite(cap) || safeJson(raw).length <= cap) { return raw; }
  return truncateMetadataObject(raw, cap);
}

function setResultMetadataCap(result, maxSerializedLength) {
  var rawLength;
  if (!result || typeof result !== 'object') { return; }
  rawLength = safeJson(baseMetadataObject(result)).length;
  if (rawLength <= maxSerializedLength) {
    if (Object.prototype.hasOwnProperty.call(result, '_toolResultMetadataCap')) {
      try { delete result._toolResultMetadataCap; } catch (e) {}
    }
    return;
  }
  try {
    Object.defineProperty(result, '_toolResultMetadataCap', {
      value: maxSerializedLength,
      writable: true,
      configurable: true,
      enumerable: false
    });
  } catch (e) {
    result._toolResultMetadataCap = maxSerializedLength;
  }
}

function metadataInnerLength(result) {
  return safeJson(metadataObject(result)).length - 2;
}

function itemOverhead(result, field) {
  var inner = metadataInnerLength(result);
  var keyLength = field === 'error' ? 8 : 9;
  return 2 + inner + (inner > 0 ? 1 : 0) + keyLength;
}

function itemLengthWithSerializedField(result, field, serializedFieldLength) {
  return itemOverhead(result, field) + serializedFieldLength;
}

function capSerializedString(value, maxSerializedLength, suffix) {
  var text = String(value === undefined || value === null ? '' : value);
  var low;
  var high;
  var middle;
  var probe;
  var candidate;
  var best = null;

  if (safeJson(text).length <= maxSerializedLength) { return text; }
  if (suffix === undefined || suffix === null) { suffix = TOOL_RESULT_TRUNCATION_SUFFIX; }
  if (safeJson(suffix).length > maxSerializedLength) { return null; }

  low = 0;
  high = text.length;
  while (low <= high) {
    middle = Math.floor((low + high) / 2);
    probe = middle;
    if (probe > 0 && probe < text.length &&
        text.charCodeAt(probe - 1) >= 0xD800 && text.charCodeAt(probe - 1) <= 0xDBFF &&
        text.charCodeAt(probe) >= 0xDC00 && text.charCodeAt(probe) <= 0xDFFF) {
      probe -= 1;
    }
    candidate = text.substring(0, probe) + suffix;
    if (safeJson(candidate).length <= maxSerializedLength) {
      best = candidate;
      low = middle + 1;
    } else {
      high = probe - 1;
    }
  }
  return best;
}

function capErrorForResult(result, value) {
  var text = String(value || '');
  var candidate;
  if (itemLengthWithSerializedField(result, 'error', safeJson(text).length) <= MAX_TOOL_RESULT_CHARS) {
    return text;
  }
  candidate = TOOL_ERROR_OMISSION;
  if (itemLengthWithSerializedField(result, 'error', safeJson(candidate).length) <= MAX_TOOL_RESULT_CHARS) {
    return candidate;
  }
  candidate = 'Omitted';
  if (itemLengthWithSerializedField(result, 'error', safeJson(candidate).length) <= MAX_TOOL_RESULT_CHARS) {
    return candidate;
  }
  return '';
}

function capPlainToolValue(value, limit, result) {
  var overhead = result ? itemOverhead(result, 'result') : 11;
  var maxField = limit - overhead;
  if (maxField < 0) { return null; }
  return capSerializedString(value, maxField, TOOL_RESULT_TRUNCATION_SUFFIX);
}

function structuredOmission(reason, maxSerializedLength) {
  var text;
  if (maxSerializedLength < 0) { return null; }
  text = safeJson({ error: reason });
  if (text.length <= maxSerializedLength) { return text; }
  text = safeJson({ error: 'Omitted' });
  if (text.length <= maxSerializedLength) { return text; }
  return maxSerializedLength >= 4 ? 'null' : null;
}

function isTrustedMcpResultEnvelope(result, value) {
  return result && result._mcpResultEnvelope === true && value && typeof value === 'object' && value.mcpResult === true &&
    typeof value.text === 'string' && Object.prototype.hasOwnProperty.call(value, 'structuredContent');
}

function capMcpResultEnvelope(value, limit, overhead) {
  var text = value.text;
  var structuredContent = value.structuredContent;
  var textTruncated = value.textTruncated === true;
  var structuredContentOmitted = value.structuredContentOmitted === true;
  var omittedBlocks = typeof value.omittedBlocks === 'number' && isFinite(value.omittedBlocks) && value.omittedBlocks > 0 ? Math.floor(value.omittedBlocks) : 0;
  var low;
  var high;
  var middle;
  var probe;
  var candidate;
  var best = null;
  var itemOverheadLength = typeof overhead === 'number' ? overhead : 11;

  if (typeof limit !== 'number' || !isFinite(limit)) { limit = MAX_TOOL_RESULT_CHARS; }

  function serialize(candidateText) {
    var output = {
      mcpResult: true,
      text: candidateText,
      structuredContent: structuredContent
    };
    if (textTruncated) { output.textTruncated = true; }
    if (structuredContentOmitted) { output.structuredContentOmitted = true; }
    if (omittedBlocks) { output.omittedBlocks = omittedBlocks; }
    return JSON.stringify(output);
  }

  try {
    candidate = serialize(text);
    if (candidate.length + itemOverheadLength <= limit) { return candidate; }

    textTruncated = true;
    candidate = serialize('');
    if (candidate.length + itemOverheadLength > limit) {
      structuredContent = { error: 'Structured MCP content omitted: remaining tool-result budget is too small' };
      structuredContentOmitted = true;
      candidate = serialize('');
      if (candidate.length + itemOverheadLength > limit) { return null; }
    }

    low = 0;
    high = text.length;
    while (low <= high) {
      middle = Math.floor((low + high) / 2);
      probe = middle;
      if (probe > 0 && probe < text.length && text.charCodeAt(probe - 1) >= 0xD800 && text.charCodeAt(probe - 1) <= 0xDBFF &&
          text.charCodeAt(probe) >= 0xDC00 && text.charCodeAt(probe) <= 0xDFFF) {
        probe -= 1;
      }
      candidate = serialize(text.substring(0, probe));
      if (candidate.length + itemOverheadLength <= limit) {
        best = candidate;
        low = middle + 1;
      } else {
        high = probe - 1;
      }
    }
    return best;
  } catch (e) {
    return null;
  }
}

function sanitizeToolResult(result) {
  var output;
  var value;
  var parsed;
  var structured;
  var maxField;
  var normalized;
  var omission;
  var envelope;

  if (!result || typeof result !== 'object') { result = {}; }
  output = metadataObject(result);
  if (result.error) {
    output.error = capErrorForResult(result, result.error);
    return output;
  }
  if (result.result === undefined) { return output; }

  structured = result._structuredResult === true ||
    (result.result !== null && typeof result.result === 'object');
  if (structured) {
    value = typeof result.result === 'string' ? result.result : safeJson(result.result);
    try {
      parsed = JSON.parse(value);
    } catch (e) {
      output.result = { error: 'Structured tool result omitted: invalid JSON' };
      return output;
    }
    maxField = MAX_TOOL_RESULT_CHARS - itemOverhead(result, 'result');
    normalized = safeJson(parsed);
    if (isTrustedMcpResultEnvelope(result, parsed)) {
      if (normalized.length <= maxField) {
        output.result = parsed;
        return output;
      }
      envelope = capMcpResultEnvelope(parsed, MAX_TOOL_RESULT_CHARS, itemOverhead(result, 'result'));
      if (envelope !== null) {
        try {
          output.result = JSON.parse(envelope);
        } catch (parseError) {
          output.result = { error: 'Structured MCP result omitted: per-result limit exceeded' };
        }
      } else {
        output.result = { error: 'Structured MCP result omitted: per-result limit exceeded' };
      }
      return output;
    }
    if (normalized.length > maxField) {
      omission = structuredOmission('Tool result omitted: per-result limit exceeded', maxField);
      if (omission !== null) {
        try {
          output.result = JSON.parse(omission);
        } catch (parseError) {
          output.result = { error: 'Omitted' };
        }
      } else {
        output.result = null;
      }
      return output;
    }
    output.result = parsed;
    return output;
  }

  output.result = String(result.result);
  maxField = MAX_TOOL_RESULT_CHARS - itemOverhead(result, 'result');
  if (safeJson(output.result).length > maxField) {
    value = capSerializedString(output.result, maxField, TOOL_RESULT_TRUNCATION_SUFFIX);
    output.result = value === null ? '' : value;
    if (itemLengthWithSerializedField(result, 'result', safeJson(output.result).length) > MAX_TOOL_RESULT_CHARS) {
      delete output.result;
      if (maxField >= safeJson(TOOL_RESULT_ERROR_OMISSION).length - 2) {
        output.error = TOOL_ERROR_OMISSION;
      }
    }
  }
  return output;
}

function fitSanitizedMetadataBudget(sanitized) {
  var target = MAX_TOOL_RESULTS_TOTAL_CHARS - TOOL_CAP_NOTICE.length - 1;
  var fields = ['id', 'call_id', 'name'];
  var serialized = safeJson(sanitized);
  var bestEntry;
  var bestField;
  var bestLength;
  var i;
  var j;
  var field;
  var value;
  var maxValueLength;
  var shrunk;

  while (serialized.length > target) {
    bestEntry = -1;
    bestField = '';
    bestLength = 0;
    for (i = 0; i < sanitized.length; i += 1) {
      for (j = 0; j < fields.length; j += 1) {
        field = fields[j];
        if (!sanitized[i] || !Object.prototype.hasOwnProperty.call(sanitized[i], field)) { continue; }
        if (typeof sanitized[i][field] !== 'string') { continue; }
        value = sanitized[i][field];
        if (safeJson(value).length > bestLength) {
          bestLength = safeJson(value).length;
          bestEntry = i;
          bestField = field;
        }
      }
    }
    if (bestEntry < 0) { break; }
    value = sanitized[bestEntry][bestField];
    maxValueLength = Math.max(2, Math.floor(bestLength / 2));
    shrunk = capSerializedString(value, maxValueLength, '...');
    if (shrunk === null) { shrunk = capSerializedString(value, maxValueLength, ''); }
    if (shrunk === null || safeJson(shrunk).length >= bestLength) {
      delete sanitized[bestEntry][bestField];
    } else {
      sanitized[bestEntry][bestField] = shrunk;
    }
    serialized = safeJson(sanitized);
  }
  return sanitized;
}

function sanitizeToolResults(results) {
  var sanitized = [];
  var i;
  results = results || [];
  for (i = 0; i < results.length; i += 1) {
    sanitized.push(sanitizeToolResult(results[i]));
  }
  return fitSanitizedMetadataBudget(sanitized);
}

function metadataOnlyLength(result) {
  return safeJson(metadataObject(result)).length;
}

function errorItemLength(result, text) {
  if (!text) { return metadataOnlyLength(result); }
  return itemOverhead(result, 'error') + safeJson(String(text)).length;
}

function plainItemLength(result, text) {
  return itemOverhead(result, 'result') + safeJson(String(text)).length;
}

function structuredItemLength(result, rawJson) {
  return itemOverhead(result, 'result') + rawJson.length;
}

function errorForReservedAllowance(error, allowance, result) {
  var text = String(error || '');
  var overhead = result ? itemOverhead(result, 'error') : 10;
  if (overhead + safeJson(text).length <= allowance && overhead + safeJson(text).length <= MAX_TOOL_RESULT_CHARS) {
    return text;
  }
  if (overhead + safeJson(TOOL_ERROR_OMISSION).length <= allowance &&
      overhead + safeJson(TOOL_ERROR_OMISSION).length <= MAX_TOOL_RESULT_CHARS) {
    return TOOL_ERROR_OMISSION;
  }
  if (overhead + safeJson('Omitted').length <= allowance && overhead + safeJson('Omitted').length <= MAX_TOOL_RESULT_CHARS) {
    return 'Omitted';
  }
  return '';
}

function capToolResults(results, remainingChars, options) {
  var i;
  var result;
  var value;
  var limit;
  var structured;
  var parsed;
  var futureSlots;
  var slotCount;
  var noticeActive;
  var noticeLength;
  var arrayOverhead;
  var slotAllowance;
  var remainingData;
  var omissionReason;
  var omission;
  var consumed;
  var maxField;
  var itemLimit;
  var originalItemLength;

  results = results || [];
  options = options || {};
  remainingChars = typeof remainingChars === 'number' && isFinite(remainingChars) ? Math.max(0, remainingChars) : MAX_TOOL_RESULTS_TOTAL_CHARS;
  futureSlots = typeof options.futureSlots === 'number' && isFinite(options.futureSlots) ? Math.max(0, Math.floor(options.futureSlots)) : 0;
  slotCount = results.length + futureSlots;
  noticeActive = !!(options.includeCapNotice || futureSlots > 0);
  noticeLength = noticeActive ? TOOL_CAP_NOTICE.length + 1 : 0;
  arrayOverhead = results.length > 0 ? results.length + 1 : 0;
  remainingChars = Math.max(0, remainingChars - arrayOverhead);
  slotAllowance = slotCount > 0 ? Math.min(
    TOOL_RESULT_ERROR_RESERVE_CHARS,
    Math.floor(Math.max(0, remainingChars - noticeLength) / slotCount)
  ) : 0;
  remainingData = Math.max(0, remainingChars - noticeLength - slotAllowance * slotCount);

  for (i = 0; i < results.length; i += 1) {
    result = results[i] || {};
    limit = Math.min(MAX_TOOL_RESULT_CHARS, remainingData + slotAllowance);
    setResultMetadataCap(result, Math.max(2, limit - 32));
    if (result.error) {
      value = String(result.error);
      if (itemLengthWithSerializedField(result, 'error', safeJson(value).length) > limit) {
        value = errorForReservedAllowance(value, slotAllowance, result);
      }
      result.error = value;
      consumed = errorItemLength(result, value);
      remainingChars = Math.max(0, remainingChars - consumed);
      remainingData = Math.max(0, remainingData + slotAllowance - consumed);
      continue;
    }
    if (result.result === undefined || (result.result === null && result._structuredResult !== true)) {
      itemLimit = limit;
      consumed = result.result === null ? plainItemLength(result, 'null') : metadataOnlyLength(result);
      if (consumed > itemLimit) {
        delete result.result;
        delete result._structuredResult;
        result.error = errorForReservedAllowance(TOOL_RESULT_ERROR_OMISSION, slotAllowance, result);
        consumed = errorItemLength(result, result.error);
      }
      remainingChars = Math.max(0, remainingChars - consumed);
      remainingData = Math.max(0, remainingData + slotAllowance - consumed);
      continue;
    }

    value = typeof result.result === 'string' ? result.result : safeJson(result.result);
    structured = result._structuredResult === true ||
      (result.result !== null && typeof result.result === 'object');
    if (structured) {
      parsed = null;
      try {
        parsed = JSON.parse(value);
        value = safeJson(parsed);
      } catch (e) {
        parsed = null;
        value = safeJson({ error: 'Structured tool result omitted: invalid JSON' });
      }
      originalItemLength = structuredItemLength(result, value);
      if (isTrustedMcpResultEnvelope(result, parsed)) {
        omissionReason = originalItemLength > MAX_TOOL_RESULT_CHARS ?
          'Structured MCP result omitted: per-result limit exceeded' :
          'Structured MCP result omitted: budget reserved for other results';
        value = capMcpResultEnvelope(parsed, limit, itemOverhead(result, 'result'));
        if (value !== null) {
          result.result = value;
          result._structuredResult = true;
          consumed = structuredItemLength(result, value);
          remainingChars = Math.max(0, remainingChars - consumed);
          remainingData = Math.max(0, remainingData + slotAllowance - consumed);
          continue;
        }
        maxField = slotAllowance - itemOverhead(result, 'result');
        value = structuredOmission(omissionReason, maxField);
        if (value === null) {
          delete result.result;
          delete result._structuredResult;
          result.error = errorForReservedAllowance(TOOL_RESULT_ERROR_OMISSION, slotAllowance, result);
          consumed = errorItemLength(result, result.error);
          remainingChars = Math.max(0, remainingChars - consumed);
          remainingData = Math.max(0, remainingData + slotAllowance - consumed);
          continue;
        }
        result.result = value;
        result._structuredResult = true;
        consumed = structuredItemLength(result, value);
        remainingChars = Math.max(0, remainingChars - consumed);
        remainingData = Math.max(0, remainingData + slotAllowance - consumed);
        continue;
      }
      if (originalItemLength > limit) {
        omissionReason = originalItemLength > MAX_TOOL_RESULT_CHARS ?
          'Tool result omitted: per-result limit exceeded' :
          'Tool result omitted: budget reserved for other results';
        maxField = slotAllowance - itemOverhead(result, 'result');
        omission = structuredOmission(omissionReason, maxField);
        if (omission === null) {
          delete result.result;
          delete result._structuredResult;
          result.error = errorForReservedAllowance(TOOL_RESULT_ERROR_OMISSION, slotAllowance, result);
          consumed = errorItemLength(result, result.error);
          remainingChars = Math.max(0, remainingChars - consumed);
          remainingData = Math.max(0, remainingData + slotAllowance - consumed);
          continue;
        }
        value = omission;
      }
      result.result = value;
      result._structuredResult = true;
      consumed = structuredItemLength(result, value);
      remainingChars = Math.max(0, remainingChars - consumed);
      remainingData = Math.max(0, remainingData + slotAllowance - consumed);
      continue;
    }

    maxField = limit - itemOverhead(result, 'result');
    if (maxField < 0) {
      delete result.result;
      delete result._structuredResult;
      result.error = errorForReservedAllowance(TOOL_RESULT_ERROR_OMISSION, slotAllowance, result);
      consumed = errorItemLength(result, result.error);
      remainingChars = Math.max(0, remainingChars - consumed);
      remainingData = Math.max(0, remainingData + slotAllowance - consumed);
      continue;
    }
    if (safeJson(value).length > maxField) {
      value = capPlainToolValue(value, limit, result);
      if (value === null) {
        delete result.result;
        delete result._structuredResult;
        result.error = errorForReservedAllowance(TOOL_RESULT_ERROR_OMISSION, slotAllowance, result);
        consumed = errorItemLength(result, result.error);
        remainingChars = Math.max(0, remainingChars - consumed);
        remainingData = Math.max(0, remainingData + slotAllowance - consumed);
        continue;
      }
    }
    result.result = value;
    consumed = plainItemLength(result, value);
    remainingChars = Math.max(0, remainingChars - consumed);
    remainingData = Math.max(0, remainingData + slotAllowance - consumed);
  }

  if (options.includeCapNotice) { remainingChars = Math.max(0, remainingChars - noticeLength); }

  return Math.max(0, remainingChars);
}

module.exports = {
  MAX_TOOL_RESULT_CHARS: MAX_TOOL_RESULT_CHARS,
  MAX_TOOL_RESULTS_TOTAL_CHARS: MAX_TOOL_RESULTS_TOTAL_CHARS,
  TOOL_CAP_NOTICE: TOOL_CAP_NOTICE,
  TOOL_ERROR_OMISSION: TOOL_ERROR_OMISSION,
  buildToolCapNotice: buildToolCapNotice,
  formatToolResultOutput: formatToolResultOutput,
  sanitizeToolResult: sanitizeToolResult,
  sanitizeToolResults: sanitizeToolResults,
  capToolResults: capToolResults,
  capPlainToolValue: capPlainToolValue,
  errorForReservedAllowance: errorForReservedAllowance
};
