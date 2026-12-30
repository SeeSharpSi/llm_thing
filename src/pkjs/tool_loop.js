'use strict';

var common = require('./settings');

var TOOL_CAP_NOTICE = 'Tool call budget exhausted. FINAL ANSWER ONLY. Use output.';
var MAX_EXTRA_TOOL_ATTEMPTS = 8;
var MAX_TOOL_ATTEMPTS = 24;
var MAX_TOOL_ARGUMENT_DEPTH = 64;
var READ_ONLY_BUILTINS = {
  pebble_get_location: true,
  pebble_health_info: true,
  pebble_memory_search: true,
  pebble_timeline_list_pins: true,
  sleep: true,
  web_fetch: true
};

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object || {}, key);
}

function isArray(value) {
  return Object.prototype.toString.call(value) === '[object Array]';
}

function isObjectValue(value) {
  return value !== null && typeof value === 'object' && !isArray(value);
}

function stripThinking(text) {
  return String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '')
    .replace(/<\/think>/gi, '')
    .replace(/^\s+/, '');
}

function stripCodeFence(text) {
  var value = common.trim(text);
  var match = value.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);

  if (match) {
    return common.trim(match[1]);
  }

  return value;
}

function parseJsonFromText(text) {
  var value = stripCodeFence(stripThinking(text));

  if (!value) {
    return null;
  }
  try {
    return JSON.parse(value);
  } catch (e) {
    return null;
  }
}

function normalizeToolCall(call, index) {
  var fn;
  var name;
  var args;
  var id;
  var normalized;

  call = call || {};
  fn = call.function && typeof call.function === 'object' ? call.function : null;
  if (fn) {
    name = fn.name || call.name || call.tool;
    args = fn.arguments;
  } else {
    name = call.name || call.tool || (typeof call.function === 'string' ? call.function : '');
    args = call.arguments;
  }

  if (args === undefined) {
    args = call.args;
  }
  if (args === undefined) {
    args = call.parameters;
  }
  if (args === undefined) {
    args = call.params;
  }
  if (args === undefined) {
    args = call.input;
  }
  if (args === undefined) {
    args = call.arguments;
  }
  if (args === undefined) {
    args = {};
  }

  id = call.id || call.call_id || call.tool_call_id || name || ('call_' + index);
  normalized = {
    id: id,
    call_id: call.call_id || id,
    name: name,
    arguments: args
  };
  if (call.status !== undefined) {
    normalized.status = call.status;
  }
  if (call.error !== undefined) {
    normalized.error = call.error;
  }
  return normalized;
}

function addToolCall(result, call, toolMap, allowUnknown) {
  var normalized = normalizeToolCall(call, result.length + 1);

  if (!normalized.name && !allowUnknown) {
    return;
  }
  if (!allowUnknown && toolMap && !hasOwn(toolMap, normalized.name)) {
    return;
  }

  result.push(normalized);
}

function parsedToolCalls(parsed, toolMap) {
  var result = [];
  var i;
  var calls;

  if (!isObjectValue(parsed) || !hasOwn(parsed, 'tool_calls')) {
    return result;
  }

  calls = parsed.tool_calls;
  if (isArray(calls)) {
    for (i = 0; i < calls.length; i += 1) {
      addToolCall(result, calls[i], null, true);
    }
    return result;
  }
  if (isObjectValue(calls)) {
    addToolCall(result, calls, null, true);
  }
  return result;
}

function looksLikeExplicitToolCallsJson(value) {
  return /^\s*\{\s*"tool_calls"(?:\s*:|\s*$)/.test(String(value || ''));
}

function parseTextToolCallBatch(text, toolMap) {
  var value = stripCodeFence(stripThinking(text));
  var parsed;

  if (!value) {
    return { calls: [], malformed: '' };
  }
  try {
    parsed = JSON.parse(value);
  } catch (e) {
    return {
      calls: [],
      malformed: looksLikeExplicitToolCallsJson(value) ? 'Malformed tool_calls JSON' : ''
    };
  }

  if (!isObjectValue(parsed) || !hasOwn(parsed, 'tool_calls')) {
    return { calls: [], malformed: '' };
  }
  if (!isArray(parsed.tool_calls) && !isObjectValue(parsed.tool_calls)) {
    return { calls: [], malformed: 'Malformed tool_calls JSON' };
  }
  return { calls: parsedToolCalls(parsed, toolMap), malformed: '' };
}

function parseToolCalls(text, toolMap) {
  return parseTextToolCallBatch(text, toolMap).calls;
}

function getChoiceMessage(json) {
  if (json && json.choices && json.choices.length && json.choices[0] && json.choices[0].message) {
    return json.choices[0].message;
  }
  return null;
}

function extractResponseText(json) {
  var answer = '';
  var i;
  var j;
  var item;
  var content;
  var hasOutputText = !!(json && json.output_text);
  var message;

  if (!json || typeof json !== 'object') {
    return answer;
  }
  if (hasOutputText) {
    answer = json.output_text;
  }

  message = getChoiceMessage(json);
  if (message) {
    answer = answer || common.collectTextFromContent(message.content);
    answer = answer || common.collectTextFromContent(message.output_text);
    answer = answer || common.collectTextFromContent(message.text);
  }

  if (json.output && json.output.length) {
    for (i = 0; i < json.output.length; i += 1) {
      item = json.output[i];
      if (item && item.content && item.content.length) {
        for (j = 0; j < item.content.length; j += 1) {
          content = item.content[j] || {};
          if (!hasOutputText && (content.type === 'output_text' || content.type === 'text')) {
            answer += content.text || '';
          }
        }
      }
    }
  }

  if (json.content && json.content.length) {
    for (i = 0; i < json.content.length; i += 1) {
      item = json.content[i] || {};
      if (!hasOutputText && item.type === 'text' && typeof item.text === 'string') {
        answer += item.text;
      }
    }
  }

  return answer;
}

function extractNativeToolCalls(json) {
  var result = [];
  var message = getChoiceMessage(json);
  var i;
  var item;

  if (!json || typeof json !== 'object') {
    return result;
  }
  if (message && message.tool_calls && message.tool_calls.length) {
    for (i = 0; i < message.tool_calls.length; i += 1) {
      addToolCall(result, message.tool_calls[i], null, true);
    }
  }

  if (message && message.function_call) {
    addToolCall(result, {
      id: message.function_call.id || message.function_call.name,
      function: message.function_call
    }, null, true);
  }

  if (json.output && json.output.length) {
    for (i = 0; i < json.output.length; i += 1) {
      item = json.output[i] || {};
      if (item.type === 'function_call' ||
          (item.name && item.arguments !== undefined && item.call_id)) {
        addToolCall(result, item, null, true);
      }
    }
  }

  if (json.content && json.content.length) {
    for (i = 0; i < json.content.length; i += 1) {
      item = json.content[i] || {};
      if (item.type === 'tool_use') {
        addToolCall(result, item, null, true);
      }
    }
  }

  return result;
}

function extractToolCallBatch(json, mode, toolMap, options) {
  var textBatch;
  var nativeCalls;
  var extractText = options && typeof options.extractResponseText === 'function' ?
    options.extractResponseText : extractResponseText;

  if (mode === 'native') {
    nativeCalls = extractNativeToolCalls(json);
    if (nativeCalls.length) {
      return { source: 'native', calls: nativeCalls, malformed: '' };
    }
    return { source: '', calls: [], malformed: '' };
  }

  if (mode === 'text') {
    textBatch = parseTextToolCallBatch(extractText(json), toolMap);
    if (textBatch.calls.length) {
      return { source: 'text', calls: textBatch.calls, malformed: '' };
    }
    if (textBatch.malformed) {
      return { source: 'text', calls: [], malformed: textBatch.malformed };
    }
  }

  return { source: '', calls: [], malformed: '' };
}

function isFinalStatus(status) {
  var value = String(status || '').toLowerCase();
  return value === '' || value === 'completed' || value === 'complete' ||
    value === 'succeeded' || value === 'success' || value === 'done' ||
    value === 'ok';
}

function responseFailureReason(json) {
  var status;
  var details;
  var reason;
  var choice;
  var finish;
  var stop;

  if (!json || typeof json !== 'object') {
    return '';
  }
  status = String(json.status || '').toLowerCase();
  if (status && !isFinalStatus(status)) {
    if (status === 'incomplete') {
      details = json.incomplete_details;
      reason = details && details.reason ? common.trim(String(details.reason)) : '';
      return reason || 'incomplete';
    }
    return status;
  }

  if (json.choices && json.choices.length) {
    choice = json.choices[0] || {};
    finish = String(choice.finish_reason || '').toLowerCase();
    if (finish === 'length' || finish === 'max_tokens' || finish === 'content_filter' ||
        finish === 'error' || finish === 'failed' || finish === 'cancelled' ||
        finish === 'canceled') {
      return finish;
    }
  }

  stop = String(json.stop_reason || '').toLowerCase();
  if (stop === 'max_tokens' || stop === 'length' || stop === 'content_filter' ||
      stop === 'refusal' || stop === 'model_context_window_exceeded' ||
      stop === 'cancelled' || stop === 'canceled') {
    return stop;
  }
  return '';
}

function stableStringify(value, depth) {
  var type;
  var keys;
  var parts;
  var i;
  var key;
  var child;

  if (depth > MAX_TOOL_ARGUMENT_DEPTH) {
    return null;
  }
  if (value === null) {
    return 'null';
  }
  type = typeof value;
  if (type === 'string' || type === 'boolean') {
    return JSON.stringify(value);
  }
  if (type === 'number') {
    return isFinite(value) ? String(value) : 'null';
  }
  if (type !== 'object') {
    return null;
  }
  if (isArray(value)) {
    parts = [];
    for (i = 0; i < value.length; i += 1) {
      child = stableStringify(value[i] === undefined ? null : value[i], depth + 1);
      if (child === null) {
        return null;
      }
      parts.push(child);
    }
    return '[' + parts.join(',') + ']';
  }
  keys = [];
  for (key in value) {
    if (hasOwn(value, key) && value[key] !== undefined && typeof value[key] !== 'function') {
      keys.push(key);
    }
  }
  keys.sort();
  parts = [];
  for (i = 0; i < keys.length; i += 1) {
    key = keys[i];
    child = stableStringify(value[key], depth + 1);
    if (child === null) {
      return null;
    }
    parts.push(JSON.stringify(key) + ':' + child);
  }
  return '{' + parts.join(',') + '}';
}

function normalizeToolArguments(value) {
  var parsed = value;
  var text;
  var canonical;

  if (parsed === undefined || parsed === null) {
    return { args: {}, canonical: '{}' };
  }
  if (typeof parsed === 'string') {
    text = common.trim(parsed);
    if (!text) {
      return { args: {}, canonical: '{}' };
    }
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      return { error: 'Malformed tool arguments JSON' };
    }
  }
  if (!isObjectValue(parsed)) {
    return { error: 'Tool arguments must be a JSON object' };
  }
  canonical = stableStringify(parsed, 0);
  if (canonical === null) {
    return { error: 'Tool arguments are not valid JSON' };
  }
  return { args: parsed, canonical: canonical };
}

function toolCallKey(name, canonical) {
  return String(name || '') + '\n' + String(canonical || '{}');
}

function isReadOnlyTool(toolInfo, call) {
  var names;
  var executionClass;
  var name;

  if (!toolInfo) {
    return false;
  }
  if (toolInfo.readOnly === true || toolInfo.read_only === true ||
      toolInfo.mutating === false || toolInfo.mutation === false) {
    return true;
  }
  executionClass = String(toolInfo.executionClass || toolInfo.execution_class || '').toLowerCase();
  if (executionClass === 'independent_read' || executionClass === 'read' ||
      executionClass === 'read_only' || executionClass === 'readonly') {
    return true;
  }
  if (toolInfo.kind === 'mcp') {
    names = toolInfo.server && toolInfo.server.readOnlyTools;
    return isArray(names) && (names.indexOf(toolInfo.toolName) !== -1 ||
      names.indexOf(call && call.name) !== -1);
  }
  name = String(toolInfo.builtinName || toolInfo.name || (call && call.name) || '');
  return READ_ONLY_BUILTINS[name] === true;
}

function toolAttemptLimit(maxToolCalls) {
  var max = parseInt(maxToolCalls, 10);

  if (isNaN(max) || max < 0) {
    max = 0;
  }
  return Math.min(MAX_TOOL_ATTEMPTS, max + MAX_EXTRA_TOOL_ATTEMPTS);
}

function createTurnState(options) {
  var max;
  var counts;

  options = options || {};
  max = parseInt(options.maxToolCalls, 10);
  if (isNaN(max) || max < 0) {
    max = 0;
  }
  counts = options.mcpToolCallCounts || {};
  return {
    maxToolCalls: max,
    attemptLimit: options.attemptLimit || toolAttemptLimit(max),
    attemptedCalls: options.attemptedCalls || 0,
    dispatchedCalls: options.dispatchedCalls || options.usedToolCalls || 0,
    seenMutations: Object.create(null),
    failedCalls: Object.create(null),
    mcpToolCallCounts: counts
  };
}

function buildSkippedToolResult(call, index, error) {
  call = call || {};
  return {
    id: call.id || call.call_id || call.name || String(index + 1),
    call_id: call.call_id || call.id || call.name || String(index + 1),
    name: call.name || 'unknown',
    error: error || 'Tool call budget exhausted'
  };
}

function summarizeFailure(error) {
  var text = String(error || '');
  if (text.length > 200) {
    return text.substring(0, 197) + '...';
  }
  return text;
}

function planToolCallsByBudget(toolCalls, toolMap, remainingToolCalls, mcpToolCallCounts, options) {
  var plan = [];
  var runnableToolCalls = [];
  var skippedCount = 0;
  var consumedGlobal = 0;
  var state;
  var counts;
  var buildSkipped;
  var consumeGlobal;
  var remaining;
  var i;
  var rawCall;
  var call;
  var toolInfo;
  var argumentInfo;
  var key;
  var error;
  var recordFailure;
  var readOnly;
  var server;
  var limit;
  var limitKey;
  var used;
  var validationError;
  var pendingMcpLimitKey;
  var attemptLimitReached;
  var globalRemaining;
  var noMoreTools;

  options = options || {};
  toolCalls = toolCalls || [];
  toolMap = toolMap || {};
  state = options.state || createTurnState({
    maxToolCalls: remainingToolCalls,
    mcpToolCallCounts: mcpToolCallCounts
  });
  counts = mcpToolCallCounts || state.mcpToolCallCounts || {};
  state.mcpToolCallCounts = counts;
  buildSkipped = options.buildSkipped || buildSkippedToolResult;
  consumeGlobal = options.consumeGlobal !== false;
  remaining = typeof remainingToolCalls === 'number' && isFinite(remainingToolCalls) ?
    Math.max(0, Math.floor(remainingToolCalls)) : 0;

  for (i = 0; i < toolCalls.length; i += 1) {
    rawCall = toolCalls[i] || {};
    call = normalizeToolCall(rawCall, i + 1);
    toolInfo = hasOwn(toolMap, call.name) ? toolMap[call.name] : null;
    argumentInfo = normalizeToolArguments(call.arguments);
    key = toolCallKey(call.name, argumentInfo.canonical || stableStringify(call.arguments, 0) || '{}');
    error = '';
    recordFailure = false;
    readOnly = isReadOnlyTool(toolInfo, call);
    pendingMcpLimitKey = '';

    if (state.attemptedCalls >= state.attemptLimit) {
      error = 'Tool call attempt limit reached';
    } else {
      state.attemptedCalls += 1;

      if (options.blockedReason) {
        error = String(options.blockedReason);
      } else if (consumeGlobal && consumedGlobal >= remaining) {
        error = 'Tool call budget exhausted';
      } else if (!call.name) {
        error = 'Tool call blocked: missing tool name';
        recordFailure = true;
      } else if (call.status && !isFinalStatus(call.status)) {
        error = 'Tool call blocked: call status was ' + String(call.status);
        recordFailure = true;
      } else if (call.error) {
        error = 'Tool call blocked: ' + (typeof call.error === 'string' ?
          summarizeFailure(call.error) : 'call reported failure');
        recordFailure = true;
      } else if (!toolInfo) {
        error = 'Unknown or unavailable tool';
        recordFailure = true;
      } else if (argumentInfo.error) {
        error = argumentInfo.error;
        recordFailure = true;
      } else if (hasOwn(state.failedCalls, key)) {
        error = 'Repeated failed tool call blocked: ' +
          summarizeFailure(state.failedCalls[key]);
        recordFailure = false;
      } else if (!readOnly && hasOwn(state.seenMutations, key)) {
        error = 'Duplicate mutation blocked: identical call already exists in this turn';
      } else if (typeof toolInfo.validate === 'function') {
        try {
          validationError = toolInfo.validate(argumentInfo.args);
        } catch (e) {
          validationError = e && e.message ? e.message : String(e || 'Tool validation failed');
        }
        if (validationError) {
          error = String(validationError);
          recordFailure = true;
        }
      }

      if (!error && toolInfo && toolInfo.kind === 'mcp' && toolInfo.server &&
          toolInfo.server.maxToolCalls !== null && toolInfo.server.maxToolCalls !== undefined) {
        server = toolInfo.server;
        limit = Number(server.maxToolCalls);
        if (isFinite(limit)) {
          limitKey = server.limitKey || server.label || server.displayLabel || 'mcp';
          used = hasOwn(counts, limitKey) ? (counts[limitKey] || 0) : 0;
          if (used >= limit) {
            error = 'MCP server tool call budget exhausted';
          } else {
            pendingMcpLimitKey = { key: limitKey, used: used };
          }
        }
      }
    }

    if (error) {
      if (recordFailure) {
        state.failedCalls[key] = error;
      }
      plan.push({
        run: false,
        call: call,
        index: i,
        key: key,
        result: buildSkipped(call, i, error)
      });
      skippedCount += 1;
      continue;
    }

    if (consumeGlobal) {
      consumedGlobal += 1;
      state.dispatchedCalls += 1;
    }
    if (pendingMcpLimitKey && pendingMcpLimitKey.key) {
      counts[pendingMcpLimitKey.key] = pendingMcpLimitKey.used + 1;
    }
    if (!readOnly) {
      state.seenMutations[key] = true;
    }
    call.arguments = argumentInfo.args;
    runnableToolCalls.push(call);
    plan.push({
      run: true,
      call: call,
      index: i,
      key: key,
      readOnly: readOnly,
      toolInfo: toolInfo
    });
  }

  globalRemaining = consumeGlobal ? Math.max(0, remaining - consumedGlobal) : remaining;
  attemptLimitReached = state.attemptedCalls >= state.attemptLimit;
  noMoreTools = options.noMoreTools === true ||
    (consumeGlobal && (globalRemaining <= 0 || attemptLimitReached));

  return {
    plan: plan,
    toolCalls: runnableToolCalls,
    skippedCount: skippedCount,
    noMoreTools: noMoreTools,
    runnableCount: runnableToolCalls.length,
    consumedGlobal: consumedGlobal,
    remainingToolCalls: globalRemaining,
    attemptedCalls: state.attemptedCalls,
    attemptLimit: state.attemptLimit
  };
}

function normalizeResultForCall(call, result, index, buildSkipped) {
  var output = {};
  var key;
  var id;

  call = call || {};
  if (!result || typeof result !== 'object') {
    return buildSkipped(call, index, 'Tool call did not return a result');
  }
  for (key in result) {
    if (hasOwn(result, key)) {
      output[key] = result[key];
    }
  }
  id = call.id || call.call_id || call.name || result.id || String(index + 1);
  output.id = id;
  output.call_id = call.call_id || call.id || result.call_id || id;
  output.name = call.name || result.name || 'unknown';
  if (!output.error && output.result === undefined) {
    output.error = 'Tool call did not return a result';
  }
  if (output.error) {
    output.error = String(output.error);
  }
  return output;
}

function normalizeCallResultPairing(toolCalls, results, options) {
  var paired = [];
  var buildSkipped = options && options.buildSkipped ?
    options.buildSkipped : buildSkippedToolResult;
  var i;

  toolCalls = toolCalls || [];
  results = results || [];
  for (i = 0; i < toolCalls.length; i += 1) {
    paired.push(normalizeResultForCall(toolCalls[i], results[i], i, buildSkipped));
  }
  return paired;
}

function mergePlannedToolResults(plan, runnableResults, options) {
  var results = [];
  var runnableIndex = 0;
  var buildSkipped = options && options.buildSkipped ?
    options.buildSkipped : buildSkippedToolResult;
  var state = options && options.state;
  var i;
  var item;
  var result;
  var index;

  plan = plan || [];
  runnableResults = runnableResults || [];
  for (i = 0; i < plan.length; i += 1) {
    item = plan[i] || {};
    index = item.index === undefined ? i : item.index;
    if (item.run) {
      result = normalizeResultForCall(item.call, runnableResults[runnableIndex],
        index, buildSkipped);
      runnableIndex += 1;
      if (state && item.key && result.error) {
        state.failedCalls[item.key] = String(result.error);
      }
      results.push(result);
    } else {
      results.push(normalizeResultForCall(item.call, item.result, index, buildSkipped));
    }
  }
  return results;
}

function defaultFormatResult(result) {
  result = result || {};
  if (result.error) {
    return common.safeJson({ error: String(result.error) });
  }
  if (result.result === undefined) {
    return common.safeJson({});
  }
  return common.safeJson({ result: result.result });
}

function buildTextToolResultsMessage(results, noMoreTools, options) {
  var formatResults = options && options.formatResults;
  var sanitized = typeof formatResults === 'function' ? formatResults(results) : results;
  var content = 'Tool results:\n' + common.safeJson(sanitized);

  if (noMoreTools) {
    content += '\n' + (options && typeof options.capNotice === 'function' ?
      options.capNotice() : TOOL_CAP_NOTICE);
  } else {
    content += '\nUse these results to answer the original request. If another tool is needed, respond only with the same tool_calls JSON shape.';
  }
  return content;
}

function appendTextToolResults(conversation, assistantText, results, noMoreTools, skippedCount, options) {
  conversation.push({
    role: 'assistant',
    content: assistantText
  });
  conversation.push({
    role: 'user',
    content: buildTextToolResultsMessage(results, noMoreTools, options)
  });
}

function buildChatAssistantToolMessage(json, toolCalls, options) {
  var getMessage = options && options.getChoiceMessage ?
    options.getChoiceMessage : getChoiceMessage;
  var safeJson = options && options.safeJson ? options.safeJson : common.safeJson;
  var message = getMessage(json) || {};
  var output = {
    role: 'assistant',
    content: message.content !== undefined ? message.content : null
  };
  var i;
  var call;

  if (message.tool_calls && message.tool_calls.length) {
    output.tool_calls = message.tool_calls;
    return output;
  }

  output.tool_calls = [];
  for (i = 0; i < (toolCalls || []).length; i += 1) {
    call = toolCalls[i] || {};
    output.tool_calls.push({
      id: call.id || call.call_id || call.name || ('call_' + (i + 1)),
      type: 'function',
      function: {
        name: call.name,
        arguments: typeof call.arguments === 'string' ?
          call.arguments : safeJson(call.arguments || {})
      }
    });
  }
  return output;
}

function buildMessagesAssistantReplay(json, toolCalls) {
  var blocks = [];
  var sawToolUse = false;
  var content = json && json.content;
  var block;
  var item;
  var call;
  var i;

  if (content && content.length) {
    for (i = 0; i < content.length; i += 1) {
      item = content[i] || {};
      if (item.type === 'text' && typeof item.text === 'string' && item.text !== '') {
        blocks.push({ type: 'text', text: item.text });
      } else if (item.type === 'thinking' && typeof item.thinking === 'string') {
        block = { type: 'thinking', thinking: item.thinking };
        if (typeof item.signature === 'string' && item.signature) {
          block.signature = item.signature;
        }
        blocks.push(block);
      } else if (item.type === 'redacted_thinking' && typeof item.data === 'string' && item.data) {
        blocks.push({ type: 'redacted_thinking', data: item.data });
      } else if (item.type === 'tool_use' && typeof item.id === 'string' && item.id &&
          typeof item.name === 'string' && item.name) {
        sawToolUse = true;
        blocks.push({
          type: 'tool_use',
          id: item.id,
          name: item.name,
          input: item.input && typeof item.input === 'object' ? item.input : {}
        });
      }
    }
  }

  if (!sawToolUse && toolCalls && toolCalls.length) {
    for (i = 0; i < toolCalls.length; i += 1) {
      call = toolCalls[i] || {};
      if (!call.name) {
        continue;
      }
      blocks.push({
        type: 'tool_use',
        id: String(call.call_id || call.id || call.name),
        name: call.name,
        input: call.arguments && typeof call.arguments === 'object' ? call.arguments : {}
      });
    }
  }
  return blocks;
}

function messagesToolUseId(result, index, toolCalls) {
  var call = toolCalls && toolCalls[index] ? toolCalls[index] : null;

  if (result && result.call_id) {
    return String(result.call_id);
  }
  if (result && result.id) {
    return String(result.id);
  }
  if (result && result.name) {
    return String(result.name);
  }
  if (call) {
    return String(call.call_id || call.id || call.name);
  }
  return String(index + 1);
}

function appendMessagesToolResults(conversation, json, toolCalls, results, noMoreTools, skippedCount, options) {
  var toolResultBlocks = [];
  var formatResult = options && options.formatResult ? options.formatResult : defaultFormatResult;
  var capNotice = options && typeof options.capNotice === 'function' ?
    options.capNotice : function() { return TOOL_CAP_NOTICE; };
  var i;
  var result;

  conversation.push({
    role: 'assistant',
    content: buildMessagesAssistantReplay(json, toolCalls)
  });
  for (i = 0; i < results.length; i += 1) {
    result = results[i] || {};
    toolResultBlocks.push({
      type: 'tool_result',
      tool_use_id: messagesToolUseId(result, i, toolCalls),
      content: formatResult(result)
    });
  }
  if (noMoreTools) {
    toolResultBlocks.push({ type: 'text', text: capNotice(skippedCount) });
  }
  conversation.push({ role: 'user', content: toolResultBlocks });
}

function appendNativeToolResults(conversation, settings, json, toolCalls, results, noMoreTools, skippedCount, options) {
  var formatResult = options && options.formatResult ? options.formatResult : defaultFormatResult;
  var capNotice = options && typeof options.capNotice === 'function' ?
    options.capNotice : function() { return TOOL_CAP_NOTICE; };
  var getMessage = options && options.getChoiceMessage ?
    options.getChoiceMessage : getChoiceMessage;
  var extractText = options && options.extractResponseText ?
    options.extractResponseText : extractResponseText;
  var isMessages = options && typeof options.isMessages === 'function' ?
    options.isMessages : function(value) {
      return !!(value && value.ApiMode === 'messages');
    };
  var isChat = options && typeof options.isChat === 'function' ?
    options.isChat : function(value) {
      return !!(value && value.ApiMode === 'chat-completions');
    };
  var i;
  var result;

  if (isMessages(settings)) {
    appendMessagesToolResults(conversation, json, toolCalls, results, noMoreTools,
      skippedCount, options);
    return;
  }
  if (isChat(settings)) {
    conversation.push(buildChatAssistantToolMessage(json, toolCalls, {
      getChoiceMessage: getMessage
    }));
    for (i = 0; i < results.length; i += 1) {
      result = results[i] || {};
      conversation.push({
        role: 'tool',
        tool_call_id: result.call_id || result.id || result.name || String(i + 1),
        content: formatResult(result)
      });
    }
    if (noMoreTools) {
      conversation.push({
        role: 'user',
        content: capNotice(skippedCount)
      });
    }
    return;
  }

  if (json && json.output && json.output.length) {
    for (i = 0; i < json.output.length; i += 1) {
      conversation.push(json.output[i]);
    }
  } else {
    conversation.push({
      role: 'assistant',
      content: extractText(json)
    });
  }
  for (i = 0; i < results.length; i += 1) {
    result = results[i] || {};
    conversation.push({
      type: 'function_call_output',
      call_id: result.call_id || result.id || result.name || String(i + 1),
      output: formatResult(result)
    });
  }
  if (noMoreTools) {
    conversation.push({
      role: 'user',
      content: capNotice(skippedCount)
    });
  }
}

module.exports = {
  TOOL_CAP_NOTICE: TOOL_CAP_NOTICE,
  stripThinking: stripThinking,
  stripCodeFence: stripCodeFence,
  parseJsonFromText: parseJsonFromText,
  normalizeToolCall: normalizeToolCall,
  addToolCall: addToolCall,
  parsedToolCalls: parsedToolCalls,
  parseTextToolCallBatch: parseTextToolCallBatch,
  parseToolCalls: parseToolCalls,
  extractNativeToolCalls: extractNativeToolCalls,
  extractToolCallBatch: extractToolCallBatch,
  responseFailureReason: responseFailureReason,
  normalizeToolArguments: normalizeToolArguments,
  stableStringify: stableStringify,
  toolCallKey: toolCallKey,
  isReadOnlyTool: isReadOnlyTool,
  toolAttemptLimit: toolAttemptLimit,
  createTurnState: createTurnState,
  buildSkippedToolResult: buildSkippedToolResult,
  planToolCallsByBudget: planToolCallsByBudget,
  normalizeResultForCall: normalizeResultForCall,
  normalizeCallResultPairing: normalizeCallResultPairing,
  mergePlannedToolResults: mergePlannedToolResults,
  appendTextToolResults: appendTextToolResults,
  buildChatAssistantToolMessage: buildChatAssistantToolMessage,
  buildMessagesAssistantReplay: buildMessagesAssistantReplay,
  messagesToolUseId: messagesToolUseId,
  appendMessagesToolResults: appendMessagesToolResults,
  appendNativeToolResults: appendNativeToolResults
};
