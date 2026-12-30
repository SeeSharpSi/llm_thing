var requestAdapters = require('./model_request');

var DEFAULT_WINDOW_TOKENS = 8192;
var COMPACT_WINDOW_TOKENS = 8192;
var DEFAULT_OUTPUT_RESERVE_TOKENS = 1024;
var MESSAGE_OVERHEAD_TOKENS = 4;
var TOOL_OVERHEAD_TOKENS = 8;
var AUDIO_PART_TOKENS = 1024;
var REDUCE_TARGET_RATIO = 0.8;
var DEFAULT_MAX_TOOL_CALLS = 4;

function normalizeModelCompatibility(value) {
  var text = String(value || '').toLowerCase();

  if (text === 'compact' || text === 'standard' || text === 'auto') {
    return text;
  }
  return 'auto';
}

function readContextWindow(settings) {
  var value = parseInt(settings && settings.ContextWindow, 10);

  if (isNaN(value) || value <= 0) {
    return 0;
  }
  return value;
}

function getContextPolicy(settings) {
  var requested = normalizeModelCompatibility(settings && settings.ModelCompatibility);
  var explicitWindow = readContextWindow(settings);
  var mode;
  var windowTokens;
  var charsPerToken;

  if (requested === 'compact') {
    mode = 'compact';
    windowTokens = explicitWindow || COMPACT_WINDOW_TOKENS;
    charsPerToken = 3;
  } else if (requested === 'standard') {
    mode = 'standard';
    windowTokens = explicitWindow || DEFAULT_WINDOW_TOKENS;
    charsPerToken = 4;
  } else {
    windowTokens = explicitWindow || DEFAULT_WINDOW_TOKENS;
    mode = explicitWindow > 4096 ? 'standard' : 'compact';
    charsPerToken = mode === 'compact' ? 3 : 4;
  }

  return {
    requested: requested,
    mode: mode,
    windowTokens: windowTokens,
    charsPerToken: charsPerToken
  };
}

function outputReserveTokens(settings, windowTokens) {
  var configured = parseInt(settings && settings.MaxOutputTokens, 10);
  var reserve;

  if (!isNaN(configured) && configured > 0) {
    return configured;
  }
  if (requestAdapters.endpointProtocol(settings || {}) === 'messages') {
    return requestAdapters.buildMessagesMaxTokens(settings || {});
  }
  reserve = DEFAULT_OUTPUT_RESERVE_TOKENS;
  if (reserve > Math.floor(windowTokens / 4)) {
    reserve = Math.floor(windowTokens / 4);
  }
  return reserve > 0 ? reserve : 0;
}

function safeSerialize(value) {
  try {
    var text = JSON.stringify(value);
    return typeof text === 'string' ? text : '';
  } catch (e) {
    return '';
  }
}

function shallowCopyObject(source) {
  var copy = {};
  var key;

  for (key in source) {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      copy[key] = source[key];
    }
  }
  return copy;
}

function messageForEstimate(message) {
  var content;
  var parts;
  var part;
  var copy;
  var audioCost = 0;
  var changed = false;
  var i;

  if (!message || typeof message !== 'object') {
    return { message: message, audioCost: 0 };
  }
  content = message.content;
  if (Object.prototype.toString.call(content) !== '[object Array]') {
    return { message: message, audioCost: 0 };
  }

  parts = [];
  for (i = 0; i < content.length; i += 1) {
    part = content[i];
    if (part && part.type === 'input_audio' && part.input_audio &&
        typeof part.input_audio.data === 'string' && part.input_audio.data.length > 256) {
      audioCost += AUDIO_PART_TOKENS;
      changed = true;
      part = shallowCopyObject(part);
      part.input_audio = shallowCopyObject(part.input_audio);
      part.input_audio.data = '';
      parts.push(part);
    } else {
      parts.push(part);
    }
  }
  if (!changed) {
    return { message: message, audioCost: 0 };
  }
  copy = shallowCopyObject(message);
  copy.content = parts;
  return { message: copy, audioCost: audioCost };
}

function estimateTextTokens(text, charsPerToken) {
  var value = String(text || '');
  return value.length ? Math.ceil(value.length / charsPerToken) : 0;
}

function estimateMessageTokens(message, charsPerToken) {
  var prepared;
  var serialized;

  if (!message) {
    return 0;
  }
  prepared = messageForEstimate(message);
  serialized = safeSerialize(prepared.message);
  return MESSAGE_OVERHEAD_TOKENS + estimateTextTokens(serialized, charsPerToken) +
    prepared.audioCost;
}

function estimateConversationTokens(conversation, charsPerToken) {
  var total = 0;
  var i;

  if (Object.prototype.toString.call(conversation) !== '[object Array]') {
    return 0;
  }
  for (i = 0; i < conversation.length; i += 1) {
    total += estimateMessageTokens(conversation[i], charsPerToken);
  }
  return total;
}

function conversationHasTextToolInstructions(conversation) {
  var i;
  var message;
  var content;
  var text;

  if (Object.prototype.toString.call(conversation) !== '[object Array]') {
    return false;
  }
  for (i = 0; i < conversation.length; i += 1) {
    message = conversation[i];
    if (!message || (message.role !== 'system' && message.role !== 'developer')) {
      continue;
    }
    content = message.content;
    if (typeof content === 'string') {
      text = content;
    } else {
      text = requestAdapters.responsesTextFromContent(content);
    }
    if (text.indexOf('Available tools:') !== -1) {
      return true;
    }
  }
  return false;
}

function toolDefinitionsFrom(options) {
  var definitions;

  if (!options) {
    return [];
  }
  definitions = options.toolDefinitions;
  if (Object.prototype.toString.call(definitions) !== '[object Array]') {
    return [];
  }
  return definitions;
}

function estimateToolTokens(settings, conversation, options, charsPerToken) {
  var definitions = toolDefinitionsFrom(options);
  var maxToolCalls;
  var fallbackText;

  if (!definitions.length) {
    return 0;
  }
  if (options && options.nativeTools) {
    return TOOL_OVERHEAD_TOKENS + estimateTextTokens(
      safeSerialize(requestAdapters.buildNativeTools(definitions,
        requestAdapters.endpointProtocol(settings || {}))), charsPerToken);
  }
  if (conversationHasTextToolInstructions(conversation)) {
    return 0;
  }
  maxToolCalls = parseInt(settings && settings.MaxToolCalls, 10);
  if (isNaN(maxToolCalls)) {
    maxToolCalls = DEFAULT_MAX_TOOL_CALLS;
  }
  fallbackText = requestAdapters.buildToolInstructions(definitions, maxToolCalls, false);
  return TOOL_OVERHEAD_TOKENS + estimateTextTokens(fallbackText, charsPerToken);
}

function estimateRequestTokens(settings, conversation, options) {
  var policy = getContextPolicy(settings || {});
  var conversationTokens = estimateConversationTokens(conversation, policy.charsPerToken);
  var toolTokens = estimateToolTokens(settings || {}, conversation, options || {},
    policy.charsPerToken);
  var inputTokens = conversationTokens + toolTokens;
  var reserve = outputReserveTokens(settings || {}, policy.windowTokens);
  var budget = Math.max(0, policy.windowTokens - reserve);

  return {
    policy: policy,
    charsPerToken: policy.charsPerToken,
    windowTokens: policy.windowTokens,
    outputReserveTokens: reserve,
    inputBudgetTokens: budget,
    conversationTokens: conversationTokens,
    toolTokens: toolTokens,
    inputTokens: inputTokens,
    totalTokens: inputTokens + reserve,
    fits: inputTokens <= budget
  };
}

function isToolResultContent(content) {
  var i;
  var part;

  if (Object.prototype.toString.call(content) !== '[object Array]') {
    return false;
  }
  for (i = 0; i < content.length; i += 1) {
    part = content[i];
    if (part && part.type === 'tool_result') {
      return true;
    }
  }
  return false;
}

function isRealUserMessage(message) {
  if (!message || message.role !== 'user') {
    return false;
  }
  if (message.type === 'function_call_output' || message.type === 'tool_result') {
    return false;
  }
  if (isToolResultContent(message.content)) {
    return false;
  }
  return true;
}

function leadingSystemEnd(conversation) {
  var i = 0;

  while (i < conversation.length && conversation[i] &&
      (conversation[i].role === 'system' || conversation[i].role === 'developer')) {
    i += 1;
  }
  return i;
}

function readTurnStart(settings, conversation, systemEnd) {
  var value = parseInt(settings && settings._turnStart, 10);

  if (isNaN(value) || value < systemEnd || value >= conversation.length) {
    return -1;
  }
  return value;
}

function protectedSuffixStart(conversation, systemEnd, settings) {
  var i;
  var lastUser = -1;
  var start;
  var turnStart;

  for (i = conversation.length - 1; i >= systemEnd; i -= 1) {
    if (isRealUserMessage(conversation[i])) {
      lastUser = i;
      break;
    }
  }
  if (lastUser !== -1) {
    start = lastUser;
  } else if (conversation.length > systemEnd) {
    start = conversation.length - 1;
  } else {
    start = systemEnd;
  }
  turnStart = readTurnStart(settings, conversation, systemEnd);
  if (turnStart !== -1 && turnStart < start) {
    start = turnStart;
  }
  return start;
}

function buildHistoryGroups(conversation, start, end) {
  var groups = [];
  var current = null;
  var i;
  var message;

  function finishCurrent() {
    if (current) {
      groups.push(current);
      current = null;
    }
  }

  for (i = start; i < end; i += 1) {
    message = conversation[i];
    if (message && (message.role === 'system' || message.role === 'developer')) {
      finishCurrent();
      groups.push({ indices: [i], droppable: false, dropped: false });
      continue;
    }
    if (isRealUserMessage(message)) {
      finishCurrent();
      current = { indices: [i], droppable: true, dropped: false };
      continue;
    }
    if (!current) {
      current = { indices: [i], droppable: true, dropped: false };
    } else {
      current.indices.push(i);
    }
  }
  finishCurrent();
  return groups;
}

function buildCandidateConversation(conversation, groups, prefixEnd, suffixStart) {
  var dropped = {};
  var result = [];
  var i;
  var j;
  var group;

  for (i = 0; i < groups.length; i += 1) {
    group = groups[i];
    if (!group.dropped) {
      continue;
    }
    for (j = 0; j < group.indices.length; j += 1) {
      dropped[group.indices[j]] = true;
    }
  }
  for (i = 0; i < conversation.length; i += 1) {
    if (i < prefixEnd || i >= suffixStart) {
      result.push(conversation[i]);
    } else if (!dropped[i]) {
      result.push(conversation[i]);
    }
  }
  return result;
}

function nextDroppableGroup(groups) {
  var i;

  for (i = 0; i < groups.length; i += 1) {
    if (groups[i].droppable && !groups[i].dropped) {
      return groups[i];
    }
  }
  return null;
}

function countDroppableGroups(groups) {
  var count = 0;
  var i;

  for (i = 0; i < groups.length; i += 1) {
    if (groups[i].droppable) {
      count += 1;
    }
  }
  return count;
}

function contextError(settings, conversation, options, stats, optionsState) {
  var definitions = toolDefinitionsFrom(options);
  var parts = [
    'Context window exceeded: estimated ' + stats.inputTokens + ' input tokens plus ' +
      stats.outputReserveTokens + ' output reserve tokens exceed the ' +
      stats.windowTokens + ' token context window.'
  ];

  if (definitions.length) {
    parts.push('All ' + definitions.length + ' enabled tool definitions are included.');
  }
  if (optionsState && optionsState.reduce && optionsState.dropped === 0 &&
      optionsState.droppable === 0) {
    parts.push('There is no earlier history to drop for a reduced retry.');
  } else if (optionsState && optionsState.dropped > 0) {
    parts.push('Even after dropping ' + optionsState.dropped +
      ' oldest history pair(s), the request does not fit.');
  }
  parts.push(definitions.length ?
    'Start a new chat or reduce enabled tools.' :
    'Start a new chat or shorten the request.');
  return parts.join(' ');
}

function fitRequestContext(settings, conversation, options, reduce) {
  var optionsCopy = shallowCopyObject(options || {});
  var shouldReduce = !!reduce;
  var source;
  var systemEnd;
  var suffixStart;
  var groups;
  var droppableCount;
  var dropped = 0;
  var shouldDropMore;
  var candidate;
  var policy;
  var charsPerToken;
  var messageTokens = [];
  var conversationTokens = 0;
  var toolTokens;
  var reserve;
  var budget;
  var currentTokens;
  var targetBudget;
  var firstStats;
  var finalStats;
  var group;
  var error;
  var i;
  var j;

  settings = settings || {};
  if (Object.prototype.toString.call(conversation) !== '[object Array]') {
    return {
      conversation: [],
      options: optionsCopy,
      error: 'Invalid conversation context: expected a message array.'
    };
  }

  source = conversation.slice();
  systemEnd = leadingSystemEnd(source);
  suffixStart = protectedSuffixStart(source, systemEnd, settings);
  groups = buildHistoryGroups(source, systemEnd, suffixStart);
  droppableCount = countDroppableGroups(groups);
  policy = getContextPolicy(settings);
  charsPerToken = policy.charsPerToken;
  for (i = 0; i < source.length; i += 1) {
    messageTokens[i] = estimateMessageTokens(source[i], charsPerToken);
    conversationTokens += messageTokens[i];
  }
  toolTokens = estimateToolTokens(settings, source, optionsCopy, charsPerToken);
  reserve = outputReserveTokens(settings, policy.windowTokens);
  budget = Math.max(0, policy.windowTokens - reserve);

  function makeStats(conversationTokenCount) {
    var inputTokens = conversationTokenCount + toolTokens;
    return {
      policy: policy,
      charsPerToken: charsPerToken,
      windowTokens: policy.windowTokens,
      outputReserveTokens: reserve,
      inputBudgetTokens: budget,
      conversationTokens: conversationTokenCount,
      toolTokens: toolTokens,
      inputTokens: inputTokens,
      totalTokens: inputTokens + reserve,
      fits: inputTokens <= budget
    };
  }

  firstStats = makeStats(conversationTokens);
  if (shouldReduce && droppableCount === 0) {
    return {
      conversation: source,
      options: optionsCopy,
      error: contextError(settings, source, optionsCopy, firstStats, {
        reduce: true,
        dropped: 0,
        droppable: 0
      })
    };
  }

  targetBudget = budget;
  if (shouldReduce) {
    targetBudget = Math.floor(targetBudget * REDUCE_TARGET_RATIO);
  }
  currentTokens = conversationTokens;

  while (true) {
    shouldDropMore = false;
    if (currentTokens + toolTokens > targetBudget) {
      shouldDropMore = true;
    } else if (shouldReduce && dropped === 0 && droppableCount > 0) {
      shouldDropMore = true;
    }

    if (!shouldDropMore) {
      candidate = buildCandidateConversation(source, groups, systemEnd, suffixStart);
      return {
        conversation: candidate,
        options: optionsCopy,
        error: ''
      };
    }

    group = nextDroppableGroup(groups);
    if (!group) {
      finalStats = makeStats(currentTokens);
      error = contextError(settings, source, optionsCopy, finalStats, {
        reduce: shouldReduce,
        dropped: dropped,
        droppable: droppableCount
      });
      return {
        conversation: source,
        options: optionsCopy,
        error: error
      };
    }
    group.dropped = true;
    dropped += 1;
    for (j = 0; j < group.indices.length; j += 1) {
      currentTokens -= messageTokens[group.indices[j]];
    }
  }
}

module.exports = {
  DEFAULT_WINDOW_TOKENS: DEFAULT_WINDOW_TOKENS,
  COMPACT_WINDOW_TOKENS: COMPACT_WINDOW_TOKENS,
  DEFAULT_OUTPUT_RESERVE_TOKENS: DEFAULT_OUTPUT_RESERVE_TOKENS,
  normalizeModelCompatibility: normalizeModelCompatibility,
  getContextPolicy: getContextPolicy,
  outputReserveTokens: outputReserveTokens,
  estimateTextTokens: estimateTextTokens,
  estimateConversationTokens: estimateConversationTokens,
  estimateToolTokens: estimateToolTokens,
  estimateRequestTokens: estimateRequestTokens,
  fitRequestContext: fitRequestContext
};
