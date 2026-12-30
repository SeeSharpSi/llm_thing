var common = require('./settings');
var watch = require('./watch');
var tools = require('./tools');
var chatStore = require('./chat_store');
var endpointCache = require('./endpoint_cache');
var opencodeSession = require('./opencode_session');
var responseStream = require('./response_stream');
var codeMode = require('./code_mode');
var audioCodec = require('./audio_codec');
var parseHeaders = require('./provider_headers');
var modelRequest = require('./model_request');
var hasTimelineTools = modelRequest.hasTimelineTools;
var contextBudget = require('./context_budget');
var fitRequestContext = contextBudget.fitRequestContext;
var modelTransport = require('./model_transport'), transportRuntime = modelTransport.createRuntime();

var providerRoutes = require('./provider_routes').create(endpointCache);
var CANONICAL_SUFFIX_BY_PROTOCOL = providerRoutes.CANONICAL_SUFFIX_BY_PROTOCOL;
var endpointProtocol = providerRoutes.endpointProtocol;
var cacheProtocolNameFromInternal = providerRoutes.cacheProtocolNameFromInternal;
var isExplicitApiMode = providerRoutes.isExplicitApiMode;
var shallowCopySettings = providerRoutes.shallowCopySettings;
var buildEndpointPlan = providerRoutes.buildEndpointPlan;
var isChatEndpoint = providerRoutes.isChatEndpoint;
var isMessagesEndpoint = providerRoutes.isMessagesEndpoint;

var s_chat_history = [];
var s_saved_chat_history = [];
var s_active_chat_id = null;
var s_conversation_generation = 0;
var s_active_completion = null;
var s_retry_capsule = null;
var s_native_unsupported_keys = {};
var retryState = require('./retry_state');
var toolResults = require('./tool_results');
var ANTHROPIC_API_VERSION = '2023-06-01';
var NATIVE_UNSUPPORTED_TTL_MS = 5 * 60 * 1000;

function nativeUnsupportedKey(settings) {
  return JSON.stringify([settings.MainProviderId, settings.Endpoint, settings.ApiMode, settings.Model]);
}

function isNativeToolsUnsupported(settings) {
  if (settings.NativeToolsSupported === false) { return true; }
  var key = nativeUnsupportedKey(settings);
  var markedAt = s_native_unsupported_keys[key];

  if (!markedAt) {
    return false;
  }
  if (new Date().getTime() - markedAt > NATIVE_UNSUPPORTED_TTL_MS) {
    delete s_native_unsupported_keys[key];
    return false;
  }
  return true;
}

function markNativeToolsUnsupported(settings) {
  if (Object.keys(s_native_unsupported_keys).length >= 32) {
    s_native_unsupported_keys = {};
  }
  s_native_unsupported_keys[nativeUnsupportedKey(settings)] = new Date().getTime();
}

function buildToolInstructions(toolDefinitions, maxToolCalls, nativeTools) {
  return modelRequest.buildToolInstructions(toolDefinitions, maxToolCalls, nativeTools);
}

function buildSystemPrompt(settings, toolInstructions) {
  return modelRequest.buildSystemPrompt(settings, toolInstructions);
}

// Known gateways may echo request headers in error bodies. Return safe classifications.
function describeProviderHttpError(status, body, gatewayDomain, hasHeaders) {
  var http = '';
  try { http = String(body || ''); } catch (e) {}
  if (gatewayDomain || /cloudflare access/i.test(http)) {
    return 'Cloudflare Access rejected request. Check service token headers and policy.';
  }
  if ((status === 401 || status === 403) && /llama-swap|invalid or missing api key/i.test(http)) {
    return 'Provider rejected API Key. Check provider settings.';
  }
  return hasHeaders ? 'Check provider settings and access.' : http.substring(0, 250);
}

function shouldRequestReasoningSummary(settings, options) {
  return !!(settings && settings.ShowThinking) &&
    endpointProtocol(settings) === 'responses' &&
    !(options && options.skipReasoningSummary);
}

function copyRequestOptions(options) {
  var result = {};
  var key;

  options = options || {};
  for (key in options) {
    if (options.hasOwnProperty(key)) {
      result[key] = options[key];
    }
  }

  return result;
}

function buildConversation(settings, userText, toolInstructions, history, wav) {
  var conversation = [
    { role: 'system', content: buildSystemPrompt(settings, toolInstructions) }
  ];
  var i;

  history = history || s_chat_history;
  for (i = 0; i < history.length; i += 1) {
    conversation.push(history[i]);
  }

  conversation.push({ role: 'user', content: wav ? [
    { type: 'input_audio', input_audio: { data: wav, format: 'wav' } }
  ] : userText });
  return conversation;
}

var conversation = require('./conversation');

function trimHistoryByCountAndChars(history) {
  return conversation.trimHistoryByCountAndChars(history);
}

function appendChatTurn(history, userText, assistantText) {
  history.push({
    role: 'user',
    content: common.truncate(userText, common.MAX_CHAT_HISTORY_MESSAGE_CHARS)
  });
  history.push({
    role: 'assistant',
    content: common.truncate(assistantText, common.MAX_CHAT_HISTORY_MESSAGE_CHARS)
  });

  trimHistoryByCountAndChars(history);
}

function copyChatHistory(messages) {
  return conversation.copyChatHistory(messages);
}

function rememberChatTurn(settings, userText, assistantText) {
  var saved;
  var modelResponse = require('./model_response');
  var answerOnly = modelResponse.storableAssistantText(stripThinkingWrapper(assistantText));
  var user = String(userText || '');

  if (!common.trim(user) || !answerOnly) {
    return;
  }

  appendChatTurn(s_chat_history, user, answerOnly);

  if (!settings.PreserveChats) {
    return;
  }

  appendChatTurn(s_saved_chat_history, user, answerOnly);
  saved = chatStore.saveChatHistory(s_active_chat_id, s_saved_chat_history);
  if (saved) {
    s_active_chat_id = saved.id;
  } else {
    watch.sendMessage({ SettingsError: 'Chat not saved. Check phone storage.' });
  }
}

function clearCompletionTimers(context) {
  var timers;
  var i;

  if (!context || !context.timers) {
    return;
  }

  timers = context.timers.slice();
  if (context.codeMode) {
    context.codeMode.close();
    context.codeMode = null;
  }
  context.timers = [];
  for (i = 0; i < timers.length; i += 1) {
    clearTimeout(timers[i].id);
  }
}

function removeCompletionTimer(context, timer) {
  var i;

  if (!context || !context.timers) {
    return;
  }
  for (i = context.timers.length - 1; i >= 0; i -= 1) {
    if (context.timers[i] === timer) {
      context.timers.splice(i, 1);
      return;
    }
  }
}

function scheduleCompletionTimer(context, callback, delayMs) {
  var timer = { id: null };
  var fired = false;

  timer.id = setTimeout(function() {
    fired = true;
    removeCompletionTimer(context, timer);
    if (isCurrentCompletion(context)) {
      callback();
    }
  }, delayMs);
  if (!fired) {
    context.timers.push(timer);
  }
}

function isCurrentCompletion(context) {
  return !!context && s_active_completion === context &&
    context.generation === s_conversation_generation &&
    watch.isCurrentRequest(context.requestId);
}

function cloneBoundedRetryCapsule(capsule) {
  return retryState.cloneBoundedRetryCapsule(capsule);
}

function storeRetryCapsule(capsule) {
  var copy;

  s_retry_capsule = null;
  copy = cloneBoundedRetryCapsule(capsule);
  if (!copy) {
    common.logDebug('retry capsule rejected by size or shape limit');
    return false;
  }
  s_retry_capsule = copy;
  return true;
}

function rememberModelFailure(context) {
  if (context.audio) { s_retry_capsule = null; return false; }
  var state = context && context.retryState;

  if (!state) {
    s_retry_capsule = null;
    return false;
  }
  if (!state.toolsStarted) {
    return rememberBeforeToolsFailure(context);
  }
  return storeRetryCapsule({
    requestId: context.requestId,
    generation: context.generation,
    kind: 'final-only',
    conversation: state.baseConversation || state.conversation,
    settings: state.settings,
    userText: context.userText,
    mode: state.mode || 'text',
    thinkingTrace: state.thinkingTrace || ''
  });
}

function rememberBeforeToolsFailure(context) {
  if (context.audio) { return false; }
  return storeRetryCapsule({
    requestId: context.requestId,
    generation: context.generation,
    kind: 'before-tools',
    userText: context.userText,
    history: context.historyAtStart
  });
}

function rememberSetupFailure(context) {
  if (context.audio) { return false; }
  return storeRetryCapsule({
    requestId: context.requestId,
    generation: context.generation,
    kind: 'setup',
    userText: context.userText,
    history: context.historyAtStart
  });
}

function rememberDeliveryFailure(context, settings, userText, text, answerText) {
  return storeRetryCapsule({
    requestId: context.requestId,
    generation: context.generation,
    kind: 'delivery',
    settings: { PreserveChats: !!settings.PreserveChats },
    userText: userText,
    text: String(text || ''),
    answerText: String(answerText || '')
  });
}

function setModelRetryState(context, settings, conversation, mode, thinkingTrace,
                            baseConversation) {
  context.retryState = {
    settings: retryState.buildFinalOnlySettings(settings),
    conversation: conversation,
    baseConversation: baseConversation || null,
    mode: mode,
    thinkingTrace: thinkingTrace,
    toolsStarted: context.toolsStarted === true
  };
}

function deliverCompletionResponse(context, settings, userText, text, onDelivered) {
  watch.sendResponse(context.requestId, settings, text, function(sendError) {
    var current = isCurrentCompletion(context);
    var deliveryError = sendError || null;
    if (!sendError && current) {
      s_retry_capsule = null;
      rememberChatTurn(settings, userText, text);
    } else if (!sendError) {
      deliveryError = new Error('Stale request');
    }
    finishCompletionContext(context);
    if (onDelivered) {
      onDelivered(deliveryError);
    }
  }, function(sendError, preparedText) {
    if (!sendError || !isCurrentCompletion(context)) {
      return false;
    }
    return rememberDeliveryFailure(context, settings, userText, preparedText, text);
  });
}

function audioSpeechProvider(settings) {
  return require('./speech').audioSpeechProvider(settings);
}

function customTtsProvider(settings) {
  return require('./speech').customTtsProvider(settings);
}

function requestSpeechAudio(context, provider, text, callback) {
  return require('./speech').requestSpeechAudio(context, provider, text, callback, {
    watch: watch,
    isCurrent: function() {
      return !!context && context.generation === s_conversation_generation &&
        watch.isCurrentRequest(context.requestId);
    }
  });
}

function sendCompletionResponse(context, settings, userText, text) {
  var liveSettings = common.loadSettings();
  var speechState = {
    delivered: false,
    failed: false,
    pendingBytes: null,
    sent: false,
    handle: null
  };
  var speechKind = '';
  var spokenText;

  function stillCurrentForSpeech() {
    return !!context && context.generation === s_conversation_generation &&
      watch.isCurrentRequest(context.requestId);
  }

  function sameSetting(left, right) {
    var a = left === undefined || left === null ? '' : String(left);
    var b = right === undefined || right === null ? '' : String(right);
    return a === b;
  }

  function customTtsStillAllowed() {
    var current = common.loadSettings();
    if (!settings || !current || !settings.CustomTts || !current.CustomTts) {
      return false;
    }
    return sameSetting(settings.TtsProviderId, current.TtsProviderId) &&
      sameSetting(settings.TtsEndpoint, current.TtsEndpoint) &&
      sameSetting(settings.TtsModel, current.TtsModel) &&
      sameSetting(settings.TtsApiKey, current.TtsApiKey) &&
      sameSetting(settings.TtsHeadersJson, current.TtsHeadersJson);
  }

  function sendSpeechBytes(bytes) {
    if (!bytes || speechState.sent || speechState.failed || !speechState.delivered ||
        !stillCurrentForSpeech()) {
      return;
    }
    if (speechKind === 'custom' && !customTtsStillAllowed()) {
      return;
    }
    speechState.sent = true;
    if (typeof watch.sendAudioReady === 'function') {
      watch.sendAudioReady(context.requestId, bytes);
    }
  }

  function startSpeech() {
    var speechProvider;
    var handle;
    if (!speechKind || speechState.failed || speechState.handle) {
      return;
    }
    if (speechKind === 'custom' && !customTtsStillAllowed()) {
      return;
    }
    try {
      speechProvider = speechKind === 'audio' ?
        audioSpeechProvider(settings) : customTtsProvider(settings);
    } catch (e) {
      common.logDebug('speech setup failed');
      return;
    }
    try {
      handle = requestSpeechAudio(context, speechProvider, spokenText, function(bytes) {
        speechState.handle = null;
        if (!bytes || !stillCurrentForSpeech() || speechState.failed || speechState.sent) {
          return;
        }
        if (speechKind === 'custom' && !customTtsStillAllowed()) {
          return;
        }
        if (!speechState.delivered) {
          speechState.pendingBytes = bytes;
          return;
        }
        sendSpeechBytes(bytes);
      });
      speechState.handle = handle && typeof handle.isSettled === 'function' &&
        handle.isSettled() ? null : handle;
    } catch (e) {
      common.logDebug('speech request failed');
    }
  }

  if (context.replyAudio && liveSettings.SpokenReplies) {
    watch.setAudioReply(context.requestId, context.replyAudio);
    deliverCompletionResponse(context, settings, userText, text);
    return;
  }

  spokenText = stripThinkingWrapper(text);
  if (context.audio && liveSettings.SpokenReplies && !context.speechAttempted) {
    context.speechAttempted = true;
    if (common.trim(spokenText)) {
      speechKind = 'audio';
    }
  } else if (customTtsStillAllowed() && !context.speechAttempted) {
    context.speechAttempted = true;
    if (common.trim(spokenText)) {
      speechKind = 'custom';
    }
  }

  deliverCompletionResponse(context, settings, userText, text, function(sendError) {
    if (sendError) {
      speechState.failed = true;
      speechState.pendingBytes = null;
      if (speechState.handle && typeof speechState.handle.cancel === 'function') {
        speechState.handle.cancel();
      }
      speechState.handle = null;
      return;
    }
    if (!stillCurrentForSpeech()) {
      speechState.failed = true;
      speechState.pendingBytes = null;
      return;
    }
    speechState.delivered = true;
    if (speechState.handle && typeof speechState.handle.reattach === 'function') {
      speechState.handle.reattach();
    }
    if (speechState.pendingBytes) {
      var bytes = speechState.pendingBytes;
      speechState.pendingBytes = null;
      sendSpeechBytes(bytes);
    }
  });

  startSpeech();
}

function finishCompletionContext(context) {
  clearCompletionTimers(context);
  if (s_active_completion !== context) {
    return;
  }
  if (context.metrics) {
    var metrics = context.metrics;
    common.logDebug('performance request=' + context.requestId +
      ' protocol=' + (metrics.protocol || 'none') +
      ' toolMode=' + (context.retryState && context.retryState.mode || 'none') +
      ' rounds=' + metrics.rounds +
      ' inputTokens=' + (metrics.input === null ? 'unknown' : metrics.input) +
      ' outputTokens=' + (metrics.output === null ? 'unknown' : metrics.output) +
      ' discoveryMs=' + metrics.discoveryMs +
      ' outcome=' + (context.failed ? 'error' : 'completed'));
  }
  s_active_completion = null;
  watch.finishRequestLifecycle(context.requestId);
}

function failCompletionContext(context, message) {
  var retryAvailable;

  if (!isCurrentCompletion(context)) {
    return;
  }
  context.failed = true;
  if (context.retryKind === 'setup') {
    rememberSetupFailure(context);
  } else if (context.retryKind === 'before-tools') {
    rememberBeforeToolsFailure(context);
  }
  if (s_retry_capsule && Number(s_retry_capsule.requestId) === Number(context.requestId) &&
      s_retry_capsule.generation !== context.generation) {
    s_retry_capsule = null;
  }
  retryAvailable = !!(s_retry_capsule &&
      Number(s_retry_capsule.requestId) === Number(context.requestId) &&
      s_retry_capsule.generation === context.generation);
  watch.sendError(context.requestId, message, function() {
    finishCompletionContext(context);
  }, retryAvailable);
}

function invalidateConversationGeneration() {
  var context = s_active_completion;

  s_conversation_generation += 1;
  s_retry_capsule = null;
  s_active_completion = null;
  require('./speech').cancelActive();
  if (context) {
    clearCompletionTimers(context);
    cancelPendingDiscovery(context);
    watch.cancelRequestLifecycle(context.requestId);
  }
}

function resetChatHistory(reason) {
  var interrupted = reason === 'provider-change' && isCurrentCompletion(s_active_completion) ?
    s_active_completion : null;
  var cancelTools = interrupted && !interrupted.discoveryPending;
  invalidateConversationGeneration();
  if (cancelTools && tools.cancelMcpRequest) { tools.cancelMcpRequest(interrupted.requestId); }
  s_chat_history = [];
  s_saved_chat_history = [];
  s_active_chat_id = null;
  opencodeSession.rotateConversationSessionId();
  if (interrupted) {
    watch.sendProviderChangeError(interrupted.requestId);
  }
}

function listSavedChats() {
  return chatStore.listChats();
}

function loadSavedChat(chatId) {
  var chat = chatStore.getChat(chatId);

  if (!chat) {
    return null;
  }

  invalidateConversationGeneration();
  s_chat_history = copyChatHistory(chat.messages);
  s_saved_chat_history = copyChatHistory(chat.messages);
  s_active_chat_id = chat.id;
  opencodeSession.rotateConversationSessionId();
  return chat;
}

function deleteSavedChat(chatId) {
  var deleted = chatStore.deleteChat(chatId);

  if (deleted) {
    s_retry_capsule = null;
  }
  if (deleted && s_active_chat_id === String(chatId || '')) {
    invalidateConversationGeneration();
    s_active_chat_id = null;
    s_saved_chat_history = [];
    opencodeSession.rotateConversationSessionId();
  }

  return deleted;
}

function deleteAllSavedChats() {
  if (chatStore.deleteAllChats() === false) { return false; }
  invalidateConversationGeneration();
  s_active_chat_id = null;
  s_saved_chat_history = [];
  opencodeSession.rotateConversationSessionId();
  return true;
}

function buildBody(settings, conversation, options) {
  return modelRequest.buildBody(settings, conversation, options);
}

function parseRetryAfterMs(request) {
  var raw;
  var seconds;

  try {
    raw = request.getResponseHeader('Retry-After');
  } catch (e) {
    raw = null;
  }

  if (!raw) {
    return 0;
  }

  raw = common.trim(raw);
  if (!/^\d+$/.test(raw)) {
    var date = /^[A-Za-z]{3}/.test(raw) ? Date.parse(raw) : NaN;
    return isNaN(date) ? 0 : Math.min(common.MAX_RETRY_AFTER_MS, Math.max(0, date - Date.now()));
  }
  seconds = parseInt(raw, 10);
  if (isNaN(seconds) || seconds < 0) {
    return 0;
  }

  return Math.min(seconds * 1000, common.MAX_RETRY_AFTER_MS);
}

function requestModel(settings, conversation, requestId, options, callback) {
  if (typeof options === 'function') {
    callback = options;
    options = {};
  }
  options = options || {};

  var done = false;
  var plan = buildEndpointPlan(settings);
  var completionContext = s_active_completion && s_active_completion.requestId === requestId ? s_active_completion : null;
  var candidateStates = [];
  var retryCount = 0;
  var baseRequestOptions = copyRequestOptions(options);

  function finishOnce(error, json, meta) {
    if (done) {
      return;
    }
    done = true;
    if (!isCurrentCompletion(completionContext)) {
      return;
    }
    if (error) {
      rememberModelFailure(completionContext);
    }
    callback(error, json, meta);
  }

  function getState(index) {
    if (!candidateStates[index]) {
      candidateStates[index] = {
        transientRetried: false,
        streamRetried: false,
        reasoningSummarySkipped: false,
        reasoningEffortSkipped: false,
        contextReduced: false,
        maxTokensFallback: false
      };
    }
    return candidateStates[index];
  }

  function logPerformance(status, json, requestBytes, responseBytes, started) {
    var usage;
    var metrics;
    if (!settings.PerformanceDiagnostics) {
      return;
    }
    usage = modelTransport.extractUsage(json);
    metrics = {
      modelMs: Date.now() - started,
      status: status,
      finish: json ? modelTransport.extractFinishReason(json) : 'error',
      bytes: requestBytes,
      responseBytes: responseBytes,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedTokens: usage.cachedTokens,
      retries: retryCount
    };
    common.logDebug(modelTransport.formatMetrics(metrics));
    if (completionContext && completionContext.metrics) {
      completionContext.metrics.bytes = requestBytes;
      completionContext.metrics.responseBytes = responseBytes;
      completionContext.metrics.finish = modelTransport.sanitizeFinishReason(metrics.finish);
      completionContext.metrics.retries = retryCount;
    }
  }

  function makeErrorMeta(status, body, sentNativeTools, protocol) {
    var meta = {};
    if (typeof status === 'number' && status > 0) {
      meta.status = status;
    }
    if (protocol) {
      meta.protocol = protocol;
    }
    meta.nativeUnsupported = modelTransport.isToolsUnsupportedError(status, body, sentNativeTools);
    return meta;
  }

  function attempt(candidateIndex) {
    var candidate = plan.candidates[candidateIndex];
    var attemptSettings = candidate.settings;
    var state = getState(candidateIndex);
    var request;
    var baseOptions;
    var fitFunction;
    var fitted;
    var activeConversation = conversation;
    var attemptOptions;
    var includeReasoningSummary;
    var started;
    var payload;
    var stream = null;
    var receivedProgress = false;
    var requestBytes;
    var body;
    var headers;
    var sentNativeTools;
    var sentReasoningSummary;
    var sentReasoningEffort;
    var streamEligible;

    if (!isCurrentCompletion(completionContext)) {
      return;
    }

    request = new XMLHttpRequest();
    baseOptions = copyRequestOptions(baseRequestOptions);
    if (state.reasoningSummarySkipped) {
      baseOptions.skipReasoningSummary = true;
    }
    baseOptions.requestAudio = !!(completionContext.audio && settings.SpokenReplies);
    fitFunction = fitRequestContext;
    if (typeof fitFunction === 'function') {
      try {
        fitted = fitFunction(attemptSettings, conversation, baseOptions, state.contextReduced);
      } catch (e) {
        finishOnce('Request context could not be prepared.');
        return;
      }
      if (fitted && fitted.error) {
        finishOnce(String(fitted.error));
        return;
      }
      if (fitted && fitted.conversation) {
        activeConversation = fitted.conversation;
      }
      if (fitted && fitted.options) {
        attemptOptions = copyRequestOptions(fitted.options);
      } else {
        attemptOptions = baseOptions;
      }
    } else {
      attemptOptions = baseOptions;
    }
    if (state.reasoningSummarySkipped) {
      attemptOptions.skipReasoningSummary = true;
    }
    if (completionContext.audio && settings.SpokenReplies) {
      attemptOptions.requestAudio = true;
    }
    includeReasoningSummary = shouldRequestReasoningSummary(attemptSettings, attemptOptions);
    started = Date.now();
    payload = buildBody(attemptSettings, activeConversation, attemptOptions);
    if (payload && payload.max_completion_tokens !== undefined &&
        (state.maxTokensFallback || transportRuntime.maxTokensFallback(attemptSettings))) {
      payload.max_tokens = payload.max_completion_tokens;
      delete payload.max_completion_tokens;
    }
    if (payload && payload.reasoning) {
      if (state.reasoningSummarySkipped) {
        delete payload.reasoning.summary;
      }
      if (state.reasoningEffortSkipped) {
        delete payload.reasoning.effort;
      }
      if (payload.reasoning.summary === undefined && payload.reasoning.effort === undefined) {
        delete payload.reasoning;
      }
    }
    sentReasoningSummary = !!(payload && payload.reasoning && payload.reasoning.summary);
    sentReasoningEffort = !!(payload && payload.reasoning && payload.reasoning.effort);
    includeReasoningSummary = sentReasoningSummary;
    sentNativeTools = !!(payload && payload.tools && payload.tools.length && attemptOptions.nativeTools);

    streamEligible = candidate.protocol === 'responses' || candidate.protocol === 'chat';
    if (settings.StreamResponses && attemptOptions.allowStream && !settings.ShowThinking &&
        !transportRuntime.streamUnsupported(attemptSettings) && !state.streamRetried &&
        streamEligible && 'onprogress' in request) {
      stream = responseStream.create(function(text) {
        watch.previewResponse(requestId, settings, stripThinking(text));
      }, candidate.protocol);
      payload.stream = true;
      request.onprogress = function() {
        if (done || !isCurrentCompletion(completionContext) || request.status !== 200) { return; }
        try {
          if (request.responseText) {
            receivedProgress = true;
            stream.read(request.responseText, false);
          }
        } catch (e) {
          transportRuntime.markStreamUnsupported(attemptSettings);
        }
      };
    }
    body = JSON.stringify(payload);
    requestBytes = modelTransport.utf8ByteLength(body);

    common.logDebug('llm request mode=' + endpointProtocol(attemptSettings) + ' nativeTools=' + (attemptOptions.nativeTools ? '1' : '0') + ' tools=' + ((attemptOptions.toolDefinitions && attemptOptions.toolDefinitions.length) || 0) + ' reasoningSummary=' + (includeReasoningSummary ? '1' : '0') + ' messages=' + activeConversation.length + ' bytes=' + requestBytes + ' timeoutMs=' + attemptSettings.RequestTimeoutMs);

    headers = parseHeaders(attemptSettings.ProviderHeadersJson, attemptSettings.Endpoint);
    if (headers.error) { finishOnce(headers.error); return; }
    try {
      request.open('POST', attemptSettings.Endpoint, true);
      request.setRequestHeader('Content-Type', 'application/json');
      if (isMessagesEndpoint(attemptSettings)) {
        if (attemptSettings.ApiKey) {
          if (headers.rows.some(function(row) { return row.name.toLowerCase() === 'x-api-key'; })) {
            finishOnce('Use either API Key or an x-api-key header for Messages.');
            return;
          }
          request.setRequestHeader('x-api-key', attemptSettings.ApiKey);
        }
        request.setRequestHeader('anthropic-version', ANTHROPIC_API_VERSION);
      } else if (attemptSettings.ApiKey) {
        request.setRequestHeader('Authorization', 'Bearer ' + attemptSettings.ApiKey);
      }
      opencodeSession.applySessionHeader(request, attemptSettings.Endpoint);
      headers.rows.forEach(function(row) { request.setRequestHeader(row.name, row.value); });
    } catch (e) {
      finishOnce('Check the provider URL and request headers.');
      return;
    }
    request.timeout = attemptSettings.RequestTimeoutMs;

    if (!watch.trackXhr(requestId, request)) {
      return;
    }

    request.onload = function() {
      var json;
      var rawText;
      var responseBytes;
      var status = request.status;
      var detail;
      var reasoningKind;
      var reasoningRetry;
      var validationError;
      var recoverHandled;
      var recoverySettings;
      var message;

      watch.untrackXhr(requestId, request);
      if (!isCurrentCompletion(completionContext)) {
        return;
      }

      if (stream) { request.onprogress = null; }
      rawText = String(request.responseText || '');
      responseBytes = modelTransport.utf8ByteLength(rawText);
      if (stream && (status === 400 || status === 422) && /stream/i.test(rawText)) {
        state.streamRetried = true;
        retryCount += 1;
        transportRuntime.markStreamUnsupported(attemptSettings);
        common.logDebug('stream option rejected; retrying buffered');
        attempt(candidateIndex);
        return;
      }
      common.logDebug('llm response status=' + status + ' bytes=' + responseBytes);

      if (status < 200 || status >= 300) {
        // Classify known gates without echoing error pages that may repeat credentials.
        detail = describeProviderHttpError(status, rawText,
          request.getResponseHeader('cf-access-domain'),
          headers.rows.length);
        reasoningKind = modelTransport.classifyReasoningError(status, rawText);
        if (reasoningKind) {
          reasoningRetry = false;
          if ((reasoningKind === 'summary' || reasoningKind === 'all') &&
              sentReasoningSummary && !state.reasoningSummarySkipped) {
            state.reasoningSummarySkipped = true;
            reasoningRetry = true;
          }
          if ((reasoningKind === 'effort' || reasoningKind === 'all') &&
              sentReasoningEffort && !state.reasoningEffortSkipped) {
            state.reasoningEffortSkipped = true;
            reasoningRetry = true;
          }
          if (reasoningRetry) {
            retryCount += 1;
            common.logDebug('reasoning option rejected; retrying without rejected reasoning');
            attempt(candidateIndex);
            return;
          }
        }
        if (modelTransport.isUnsupportedMaxCompletionTokensError(status, rawText) &&
            payload && payload.max_completion_tokens !== undefined && !state.maxTokensFallback) {
          state.maxTokensFallback = true;
          transportRuntime.markMaxTokensFallback(attemptSettings);
          retryCount += 1;
          common.logDebug('max_completion_tokens rejected; retrying with max_tokens');
          attempt(candidateIndex);
          return;
        }
        if (modelTransport.isContextOverflowError(status, rawText) && !state.contextReduced) {
          if (typeof fitRequestContext === 'function') {
            state.contextReduced = true;
            retryCount += 1;
            common.logDebug('context overflow; retrying with reduced context');
            attempt(candidateIndex);
            return;
          }
        }
        if (modelTransport.isTransientStatus(status) && !state.transientRetried) {
          state.transientRetried = true;
          retryCount += 1;
          common.logDebug('transient http status=' + status + '; retrying once');
          scheduleCompletionTimer(completionContext, function() {
            if (done) {
              return;
            }
            attempt(candidateIndex);
          }, parseRetryAfterMs(request));
          return;
        }
        if (plan.rotationActive &&
            !(completionContext && completionContext.toolsStarted) &&
            !(options && (options.disableProtocolRotation || options.noRotation)) &&
            !(attemptOptions && (attemptOptions.disableProtocolRotation || attemptOptions.noRotation)) &&
            candidateIndex + 1 < plan.candidates.length &&
            modelTransport.isProtocolEndpointUnsupported(status, rawText)) {
          retryCount += 1;
          common.logDebug('protocol endpoint unsupported; rotating protocol candidate=' + (candidateIndex + 2) + '/' + plan.candidates.length + ' failedProtocol=' + candidate.protocol);
          attempt(candidateIndex + 1);
          return;
        }
        logPerformance(status, null, requestBytes, responseBytes, started);
        finishOnce('HTTP ' + status + ': ' + detail, null,
          makeErrorMeta(status, rawText, sentNativeTools, candidate.protocol));
        return;
      }

      try {
        if (stream && !receivedProgress) {
          transportRuntime.markStreamUnsupported(attemptSettings);
        }
        if (stream && !/^\s*\{/.test(rawText)) {
          json = stream.read(rawText + '\n\n', true);
          if (!json) { throw new Error('Incomplete response stream'); }
        } else {
          json = JSON.parse(rawText);
        }
      } catch (e) {
        if (stream) {
          state.streamRetried = true;
          retryCount += 1;
          transportRuntime.markStreamUnsupported(attemptSettings);
          common.logDebug('stream response failed; retrying buffered');
          attempt(candidateIndex);
          return;
        }
        logPerformance(status, null, requestBytes, responseBytes, started);
        finishOnce('Bad JSON response', null, { status: status, protocol: candidate.protocol, nativeUnsupported: false });
        return;
      }

      logPerformance(status, json, requestBytes, responseBytes, started);
      if (typeof validateModelResponse === 'function') {
        try {
          validationError = validateModelResponse(json, candidate.protocol);
        } catch (e2) {
          finishOnce('Invalid model response');
          return;
        }
        if (validationError) {
          finishOnce(String(validationError), null, { status: status, protocol: candidate.protocol, nativeUnsupported: false });
          return;
        }
      }
      if (settings) {
        settings.Endpoint = attemptSettings.Endpoint;
        settings._pinnedProtocol = candidate.protocol;
      }
      if (plan.rotationActive) {
        endpointCache.remember(plan.originalEndpoint, attemptSettings.Model, cacheProtocolNameFromInternal(candidate.protocol));
      }

      message = json && getChoiceMessage(json);
      if (completionContext) { completionContext.replyAudio = null; }
      if (completionContext && settings.SpokenReplies && message && message.audio &&
          !(message.tool_calls && message.tool_calls.length)) {
        completionContext.replyAudio = audioCodec.speech(message.audio);
        if (!message.content) {
          message.content = message.audio.transcript ||
            (completionContext.replyAudio ? 'Voice reply' : 'Voice reply unavailable. Check audio settings and format.');
        }
      }
      if (typeof recoverModelResponse === 'function') {
        try {
          recoverySettings = shallowCopySettings(settings);
          if (typeof recoverySettings._turnStart === 'number' &&
              isFinite(recoverySettings._turnStart)) {
            recoverySettings._turnStart -= conversation.length - activeConversation.length;
          }
          recoverHandled = recoverModelResponse(completionContext, recoverySettings,
            activeConversation, attemptOptions, json, finishOnce);
        } catch (e3) {
          finishOnce('Response recovery failed.');
          return;
        }
        if (recoverHandled === true) {
          return;
        }
      }
      finishOnce(null, json, { status: status, protocol: candidate.protocol });
    };

    request.onerror = function() {
      if (stream) { state.streamRetried = true; request.onprogress = null; }
      watch.untrackXhr(requestId, request);
      if (!isCurrentCompletion(completionContext)) {
        return;
      }
      common.logDebug('llm network error');
      if (!state.transientRetried) {
        state.transientRetried = true;
        retryCount += 1;
        scheduleCompletionTimer(completionContext, function() {
          if (done) {
            return;
          }
          attempt(candidateIndex);
        }, 0);
        return;
      }
      logPerformance(0, null, requestBytes, 0, started);
      finishOnce('Network error', null, { protocol: candidate.protocol, nativeUnsupported: false });
    };

    request.ontimeout = function() {
      if (stream) { state.streamRetried = true; request.onprogress = null; }
      watch.untrackXhr(requestId, request);
      if (!isCurrentCompletion(completionContext)) {
        return;
      }
      common.logDebug('llm timeout');
      if (!state.transientRetried) {
        state.transientRetried = true;
        retryCount += 1;
        scheduleCompletionTimer(completionContext, function() {
          if (done) {
            return;
          }
          attempt(candidateIndex);
        }, 0);
        return;
      }
      logPerformance(0, null, requestBytes, 0, started);
      finishOnce('Request timed out', null, { protocol: candidate.protocol, nativeUnsupported: false });
    };

    request.onabort = function() {
      watch.untrackXhr(requestId, request);
    };

    request.send(body);
  }

  attempt(0);
}

function getUsageToken(usage, primaryName, fallbackName) {
  var value;
  var number;

  if (!usage) {
    return null;
  }

  value = usage[primaryName];
  if (value === undefined || value === null) {
    value = usage[fallbackName];
  }

  number = parseInt(value, 10);
  if (isNaN(number) || number < 0) {
    return null;
  }

  return number;
}

function updateProgressContextSizes(requestId, settings, json) {
  var usage = json && json.usage;
  var inputTokens;
  var outputTokens;
  var inputText = '';
  var outputText = '';

  var metrics = s_active_completion && s_active_completion.metrics;
  if (!metrics && !settings.ShowInputContextSize && !settings.ShowOutputContextSize) {
    return;
  }

  inputTokens = getUsageToken(usage, 'input_tokens', 'prompt_tokens');
  outputTokens = getUsageToken(usage, 'output_tokens', 'completion_tokens');
  if (metrics) {
    metrics.protocol = endpointProtocol(settings);
    metrics.rounds += 1;
    if (inputTokens !== null) { metrics.input = (metrics.input || 0) + inputTokens; }
    if (outputTokens !== null) { metrics.output = (metrics.output || 0) + outputTokens; }
    if (!settings.ShowInputContextSize && !settings.ShowOutputContextSize) { return; }
  }

  if (settings.ShowInputContextSize && inputTokens !== null) {
    inputText = String(inputTokens);
  }
  if (settings.ShowOutputContextSize && outputTokens !== null) {
    outputText = String(outputTokens);
  }

  watch.progressSetContextSizes(requestId, inputText, outputText);
}

function validateModelResponse(json, protocol) {
  return require('./model_response').validateModelResponse(json, protocol);
}

function recoverModelResponse(context, settings, conversation, options, json, callback) {
  var modelResponse = require('./model_response');
  var protocol;
  var validationError;
  var visible;
  var partial;
  var exhausted;
  var emptyAnswer;
  var recoveryConversation;
  var fittedRecovery;
  var requestId;
  var partialNotice = '\n\nResponse incomplete: continuation failed.';
  var toolNotice = 'Recovery requested another tool. No additional actions were run. I can only provide a text answer.';

  if (typeof callback !== 'function') {
    return false;
  }
  if (!context || context.responseRecoveryAttempted === true ||
      context.audio || context.replyAudio) {
    return false;
  }
  if (!settings || !conversation ||
      Object.prototype.toString.call(conversation) !== '[object Array]') {
    return false;
  }
  if (options && (options.responseRecoveryAttempted === true ||
      options.recoveryAttempted === true || options.disableResponseRecovery === true ||
      options.requestAudio === true)) {
    return false;
  }
  protocol = (options && options.protocol) || endpointProtocol(settings);
  validationError = modelResponse.validateModelResponse(json, protocol);
  if (validationError) {
    return false;
  }
  if (modelResponse.findToolCalls(json) || modelResponse.extractRefusal(json) ||
      modelResponse.hasContentFilter(json) || modelResponse.hasAudioResponse(json)) {
    return false;
  }
  visible = modelResponse.stripThinking(modelResponse.extractResponseText(json));
  exhausted = modelResponse.isTokenExhausted(json);
  emptyAnswer = !common.trim(visible);
  if (!exhausted && !emptyAnswer) {
    return false;
  }
  partial = exhausted && !emptyAnswer ? String(visible) : '';
  if (partial.length > 12000) {
    partial = partial.substring(0, 12000);
  }

  context.responseRecoveryAttempted = true;
  if (options) {
    options.responseRecoveryAttempted = true;
  }
  recoveryConversation = modelResponse.buildRecoveryConversation(conversation, protocol, partial);
  requestId = context.requestId;
  var requestModelOptions = { allowStream: false };

  function finishPartial(reason) {
    var marked = partial + partialNotice;
    var result = modelResponse.sanitizeRecoveredResponse({}, marked, {
      status: 'incomplete',
      incomplete_details: { reason: 'continuation_failed' }
    });
    context.partialResponse = true;
    context.responseRecoveryFailed = true;
    if (reason) {
      context.responseRecoveryError = reason;
    }
    callback(null, result, {
      recovered: true,
      recoveryFailed: true,
      partial: true,
      error: reason || 'Continuation failed'
    });
  }

  function finishFallback(error) {
    context.responseRecoveryFailed = true;
    if (error) {
      context.responseRecoveryError = error;
      callback(error, json, {
        recovered: true,
        recoveryFailed: true,
        partial: false
      });
      return;
    }
    callback(null, json, {
      recovered: true,
      recoveryFailed: true,
      partial: false
    });
  }

  function onRecovered(error, recoveredJson) {
    var recoveredText;
    var recoveredRefusal;
    var finalText;
    var result;

    if (error) {
      if (partial) {
        finishPartial(error);
      } else {
        finishFallback(error);
      }
      return;
    }
    validationError = modelResponse.validateModelResponse(recoveredJson, protocol);
    if (validationError) {
      if (partial) {
        finishPartial(validationError);
      } else {
        finishFallback(validationError);
      }
      return;
    }
    if (modelResponse.findToolCalls(recoveredJson)) {
      finalText = partial ? modelResponse.joinContinuation(partial, '\n\n' + toolNotice) : toolNotice;
      if (partial) {
        context.partialResponse = true;
      }
      context.responseRecoveryToolBlocked = true;
      callback(null, modelResponse.sanitizeRecoveredResponse(recoveredJson, finalText), {
        recovered: true,
        recoveryFailed: false,
        partial: !!partial,
        toolCallBlocked: true
      });
      return;
    }
    recoveredRefusal = modelResponse.extractRefusal(recoveredJson);
    if (recoveredRefusal) {
      finalText = partial ? modelResponse.joinContinuation(partial, '\n\n' + recoveredRefusal) : recoveredRefusal;
      if (partial) {
        context.partialResponse = true;
      }
      callback(null, modelResponse.sanitizeRecoveredResponse(recoveredJson, finalText), {
        recovered: true,
        recoveryFailed: false,
        partial: !!partial,
        refusal: true
      });
      return;
    }
    if (modelResponse.hasContentFilter(recoveredJson) || modelResponse.hasAudioResponse(recoveredJson)) {
      if (partial) {
        finishPartial('Continuation blocked');
      } else {
        finishFallback('Response continuation was blocked.');
      }
      return;
    }
    recoveredText = modelResponse.stripThinking(modelResponse.extractResponseText(recoveredJson));
    if (!common.trim(recoveredText)) {
      if (partial) {
        finishPartial('Continuation produced no text');
      } else {
        finishFallback('');
      }
      return;
    }
    finalText = partial ? modelResponse.joinContinuation(partial, recoveredText) : recoveredText;
    result = modelResponse.sanitizeRecoveredResponse(recoveredJson, finalText);
    if (partial) {
      context.partialResponse = true;
    }
    callback(null, result, {
      recovered: true,
      recoveryFailed: false,
      partial: !!partial
    });
  }

  if (typeof fitRequestContext === 'function') {
    try {
      fittedRecovery = fitRequestContext(settings, recoveryConversation, requestModelOptions, false);
    } catch (e) {
      fittedRecovery = { error: 'Request context could not be prepared.' };
    }
    if (fittedRecovery && fittedRecovery.error) {
      if (partial) {
        finishPartial(String(fittedRecovery.error));
      } else {
        finishFallback(String(fittedRecovery.error));
      }
      return true;
    }
  }
  requestModel(settings, recoveryConversation, requestId, requestModelOptions, onRecovered);
  return true;
}

function getChoiceMessage(json) {
  return require('./model_response').getChoiceMessage(json);
}

function getFinishReason(json) {
  return require('./model_response').getFinishReason(json);
}

function appendThinkingText(base, value) {
  value = common.trim(value);
  if (!value) {
    return base;
  }

  return base + (base ? '\n\n' : '') + value;
}

function extractMessageThinking(message) {
  return require('./model_response').extractMessageThinking(message);
}

function extractResponseThinking(json) {
  return require('./model_response').extractResponseThinking(json);
}

function extractThinkingBlocks(text) {
  var thinking = '';
  var source = String(text || '');
  var pattern = /<think>([\s\S]*?)<\/think>/gi;
  var match;

  while ((match = pattern.exec(source)) !== null) {
    thinking = appendThinkingText(thinking, match[1]);
  }

  return {
    thinking: thinking,
    answer: stripThinking(source)
  };
}

function summarizeResponseShape(json) {
  var message = getChoiceMessage(json);
  var content = message ? message.content : null;
  var contentType = content === null ? 'null' : typeof content;
  var contentLength = typeof content === 'string' ? content.length : (content && content.length ? content.length : 0);
  var reasoningLength = extractMessageThinking(message).length;

  return 'finish=' + getFinishReason(json) + ' contentType=' + contentType + ' contentLen=' + contentLength + ' reasoningLen=' + reasoningLength;
}

function extractResponseText(json) {
  return require('./model_response').extractResponseText(json);
}

function stripThinking(text) {
  return String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '')
    .replace(/<\/think>/gi, '')
    .replace(/^\s+/, '');
}

function stripThinkingWrapper(text) {
  var value = stripThinking(text);
  var marker = '\n\nAnswer:\n';
  var index = value.indexOf(marker);

  if (value.substring(0, 'Thinking:\n'.length) === 'Thinking:\n' && index !== -1) {
    return value.substring(index + marker.length);
  }

  return value;
}

function formatToolCallTrace(toolCalls, toolMap) {
  var lines = [];
  var i;

  for (i = 0; i < toolCalls.length; i += 1) {
    lines.push('> ' + tools.formatToolCallLabel(toolCalls[i], toolMap));
  }

  return lines.join('\n');
}

function extractResponseThinkingText(json) {
  var answer = extractResponseText(json);
  var thinking = extractResponseThinking(json);
  var blocks = extractThinkingBlocks(answer);

  return appendThinkingText(thinking, blocks.thinking);
}

function appendToolRoundTrace(base, json, toolCalls, toolMap) {
  var trace = appendThinkingText(base, extractResponseThinkingText(json));

  return appendThinkingText(trace, formatToolCallTrace(toolCalls, toolMap));
}

function extractRefusal(json) {
  return require('./model_response').extractRefusal(json);
}

function extractIncompleteReason(json) {
  return require('./model_response').extractIncompleteReason(json);
}

function parseResponse(json, showThinking, extraThinking) {
  var answer = extractResponseText(json);
  var refusal;
  var incomplete;
  var thinking;
  var blocks;
  var result;

  if (!answer) {
    refusal = extractRefusal(json);
    if (refusal) {
      answer = refusal;
    }
  }

  if (!answer) {
    incomplete = extractIncompleteReason(json);
    if (incomplete) {
      answer = 'Response incomplete: ' + incomplete;
    }
  }

  if (!answer) {
    common.logDebug('no response text; shape=' + summarizeResponseShape(json));
    answer = 'No response text.';
  }

  if (!showThinking) {
    return stripThinking(answer);
  }

  blocks = extractThinkingBlocks(answer);
  thinking = extractResponseThinking(json);
  thinking = appendThinkingText(thinking, blocks.thinking);
  thinking = appendThinkingText(common.trim(extraThinking), thinking);
  result = blocks.answer;

  if (!thinking) {
    return result;
  }

  return 'Thinking:\n' + thinking + '\n\nAnswer:\n' + stripThinking(result);
}

var toolLoop = require('./tool_loop');

function extractNativeToolCalls(json) {
  return toolLoop.extractNativeToolCalls(json);
}

function extractToolCallBatch(json, mode, toolMap) {
  return toolLoop.extractToolCallBatch(json, mode, toolMap, {
    extractResponseText: extractResponseText
  });
}

function buildToolCapNotice() {
  return toolResults.buildToolCapNotice();
}

function formatToolResultOutput(result) {
  return toolResults.formatToolResultOutput(result);
}

function sanitizeToolResults(results) {
  return toolResults.sanitizeToolResults(results);
}

function capToolResults(results, remainingChars, options) {
  return toolResults.capToolResults(results, remainingChars, options);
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

function planToolCallsByBudget(toolCalls, toolMap, remainingToolCalls, mcpToolCallCounts, options) {
  var mergedOptions = {};
  var key;

  options = options || {};
  for (key in options) {
    if (Object.prototype.hasOwnProperty.call(options, key)) {
      mergedOptions[key] = options[key];
    }
  }
  mergedOptions.buildSkipped = buildSkippedToolResult;
  return toolLoop.planToolCallsByBudget(toolCalls, toolMap, remainingToolCalls,
    mcpToolCallCounts, mergedOptions);
}

function mergePlannedToolResults(plan, runnableResults, options) {
  var mergedOptions = {};
  var key;

  options = options || {};
  for (key in options) {
    if (Object.prototype.hasOwnProperty.call(options, key)) {
      mergedOptions[key] = options[key];
    }
  }
  mergedOptions.buildSkipped = buildSkippedToolResult;
  return toolLoop.mergePlannedToolResults(plan, runnableResults, mergedOptions);
}

function appendTextToolResults(conversation, assistantText, results, noMoreTools, skippedCount) {
  toolLoop.appendTextToolResults(conversation, assistantText, results, noMoreTools,
    skippedCount, {
      formatResults: sanitizeToolResults,
      capNotice: buildToolCapNotice
    });
}

function appendNativeToolResults(conversation, settings, json, toolCalls, results, noMoreTools, skippedCount) {
  toolLoop.appendNativeToolResults(conversation, settings, json, toolCalls, results,
    noMoreTools, skippedCount, {
      isMessages: isMessagesEndpoint,
      isChat: isChatEndpoint,
      getChoiceMessage: getChoiceMessage,
      extractResponseText: extractResponseText,
      formatResult: formatToolResultOutput,
      capNotice: buildToolCapNotice
    });
}

function appendToolResults(conversation, settings, json, assistantText, source, toolCalls, results, noMoreTools, skippedCount) {
  if (source === 'native') {
    appendNativeToolResults(conversation, settings, json, toolCalls, results, noMoreTools, skippedCount);
    return;
  }

  appendTextToolResults(conversation, assistantText, results, noMoreTools, skippedCount);
}

function requestFinalAfterToolCap(requestId, settings, conversation, toolDefinitions, mode,
                                  thinkingTrace, callback) {
  var completionContext = s_active_completion && s_active_completion.requestId === requestId ? s_active_completion : null;

  if (!isCurrentCompletion(completionContext)) {
    return;
  }
  if (mode === 'text' && conversation.length && conversation[0].role === 'system') {
    conversation[0].content = buildSystemPrompt(settings,
        buildToolInstructions(toolDefinitions, settings.MaxToolCalls, true));
  }
  watch.progressSet(requestId, 'Writing reply', 'tool call limit reached');
  setModelRetryState(completionContext, settings, conversation, mode, thinkingTrace);
  requestModel(settings, conversation, requestId, {}, function(error, json) {
    var batch;
    if (!isCurrentCompletion(completionContext)) {
      return;
    }
    if (error) {
      callback(error);
      return;
    }
    updateProgressContextSizes(requestId, settings, json);
    batch = extractNativeToolCalls(json);
    if (batch.length) {
      callback(null, 'I am out of tool calls, and the model requested another tool instead of producing a final answer. I can only answer from information already gathered.');
      return;
    }
    callback(null, parseResponse(json, settings.ShowThinking, thinkingTrace));
  });
}

function completeWithTools(requestId, settings, conversation, toolDefinitions, toolMap, mode, round, usedToolCalls, mcpToolCallCounts, thinkingTrace, remainingToolResultChars, callback) {
  var requestOptions = mode === 'native' && toolDefinitions.length ?
    { nativeTools: true, toolDefinitions: toolDefinitions } : {};
  var completionContext = s_active_completion && s_active_completion.requestId === requestId ? s_active_completion : null;
  var loopState;

  requestOptions.allowStream = !toolDefinitions.length && !Object.keys(toolMap).length;
  if (!isCurrentCompletion(completionContext)) {
    return;
  }
  if (!completionContext.toolLoopState) {
    completionContext.toolLoopState = toolLoop.createTurnState({
      maxToolCalls: settings.MaxToolCalls,
      usedToolCalls: usedToolCalls,
      mcpToolCallCounts: mcpToolCallCounts || {}
    });
  }
  loopState = completionContext.toolLoopState;
  mcpToolCallCounts = loopState.mcpToolCallCounts;
  usedToolCalls = Math.max(usedToolCalls || 0, loopState.dispatchedCalls || 0);
  if (loopState.dispatchedCalls < usedToolCalls) {
    loopState.dispatchedCalls = usedToolCalls;
  }
  thinkingTrace = thinkingTrace || '';
  remainingToolResultChars = typeof remainingToolResultChars === 'number' ? remainingToolResultChars : toolResults.MAX_TOOL_RESULTS_TOTAL_CHARS;

  common.logDebug('tool loop mode=' + mode + ' round=' + round + ' availableTools=' + Object.keys(toolMap).length + ' usedToolCalls=' + usedToolCalls + ' attempted=' + loopState.attemptedCalls + '/' + loopState.attemptLimit + ' maxToolCalls=' + settings.MaxToolCalls);
  watch.progressSet(requestId, 'Writing reply', round === 0 ? completionContext.mcpUnavailableDetail || '' : 'with tool results');
  setModelRetryState(completionContext, settings, conversation, mode, thinkingTrace);
  requestModel(settings, conversation, requestId, requestOptions, function(error, json, meta) {
    var assistantText;
    var batch;
    var toolCalls;
    var originalToolCalls;
    var remainingToolCalls;
    var noMoreTools;
    var skippedCount;
    var budgetPlan;
    var futureToolCallSlots;
    var results;
    var failure;
    var blockedReason;
    var errorMeta;
    var forwardedKey;
    var malformedError;
    var malformedResults;
    var extraCalls;
    var session;
    var toolStart;

    if (!isCurrentCompletion(completionContext)) {
      return;
    }
    if (error) {
      errorMeta = meta;
      if (errorMeta && errorMeta.nativeUnsupported === true) {
        errorMeta = {};
        for (forwardedKey in meta) {
          if (Object.prototype.hasOwnProperty.call(meta, forwardedKey)) {
            errorMeta[forwardedKey] = meta[forwardedKey];
          }
        }
        errorMeta.nativeToolsSent = requestOptions.nativeTools === true;
      }
      callback(error, null, errorMeta);
      return;
    }

    updateProgressContextSizes(requestId, settings, json);
    assistantText = extractResponseText(json);
    if (Object.keys(toolMap).length <= 0) {
      callback(null, parseResponse(json, settings.ShowThinking, thinkingTrace));
      return;
    }
    failure = toolLoop.responseFailureReason(json);
    blockedReason = failure ?
      'Tool call blocked: response was truncated or failed (' + failure + ')' : '';
    batch = extractToolCallBatch(json, mode, toolMap);
    toolCalls = batch.calls;
    common.logDebug('llm response shape ' + summarizeResponseShape(json));
    common.logDebug('tool loop source=' + (batch.source || 'none') + ' model textChars=' + assistantText.length + ' toolCalls=' + toolCalls.length + ' blocked=' + (blockedReason ? '1' : '0'));

    if (!toolCalls.length) {
      if (batch.malformed && mode === 'text') {
        if (loopState.attemptedCalls < loopState.attemptLimit) {
          loopState.attemptedCalls += 1;
          malformedError = blockedReason || ('Tool call blocked: ' + batch.malformed);
        } else {
          malformedError = 'Tool call attempt limit reached';
        }
        malformedResults = [buildSkippedToolResult({
          id: 'call_1',
          call_id: 'call_1',
          name: 'unknown'
        }, 0, malformedError)];
        remainingToolCalls = Math.max(0, settings.MaxToolCalls - usedToolCalls);
        noMoreTools = remainingToolCalls <= 0 ||
          loopState.attemptedCalls >= loopState.attemptLimit;
        remainingToolResultChars = capToolResults(malformedResults, remainingToolResultChars, {
          futureSlots: 0,
          includeCapNotice: noMoreTools
        });
        appendTextToolResults(conversation, assistantText, malformedResults,
          noMoreTools, 1);
        if (noMoreTools) {
          requestFinalAfterToolCap(requestId, settings, conversation,
            toolDefinitions, mode, thinkingTrace, callback);
          return;
        }
        completeWithTools(requestId, settings, conversation, toolDefinitions,
          toolMap, mode, round + 1, usedToolCalls, mcpToolCallCounts, thinkingTrace,
          remainingToolResultChars, callback);
        return;
      }
      callback(null, parseResponse(json, settings.ShowThinking, thinkingTrace));
      return;
    }

    thinkingTrace = appendToolRoundTrace(thinkingTrace, json, toolCalls, toolMap);
    originalToolCalls = toolCalls;
    remainingToolCalls = Math.max(0, settings.MaxToolCalls - usedToolCalls);
    budgetPlan = planToolCallsByBudget(originalToolCalls, toolMap,
      remainingToolCalls, mcpToolCallCounts, {
        state: loopState,
        blockedReason: blockedReason
      });
    toolCalls = budgetPlan.toolCalls;
    noMoreTools = budgetPlan.noMoreTools;
    skippedCount = budgetPlan.skippedCount;
    if (skippedCount > 0) {
      common.logDebug('tool loop blocked=' + skippedCount + ' runnable=' + toolCalls.length + ' requested=' + originalToolCalls.length + ' remaining=' + remainingToolCalls + ' attempted=' + loopState.attemptedCalls + '/' + loopState.attemptLimit);
    }
    if (toolCalls.length) {
      completionContext.toolsStarted = true;
    }
    toolStart = Date.now();
    extraCalls = 0;
    session = completionContext.codeMode;
    if (session && toolCalls.length) {
      // Reserve one slot per outer call. Its first nested call uses that slot.
      session.dispatch = function(name, input, included, done) {
        var available = remainingToolCalls - originalToolCalls.length - extraCalls;
        var call = { name: name, arguments: input };
        var plan;
        var row;
        if (!isCurrentCompletion(completionContext)) { return; }
        if (!included && available <= 0) { done({ error: 'Tool call budget exhausted' }); return; }
        if (!Object.prototype.hasOwnProperty.call(session.hostTools, name)) {
          done({ error: 'Unknown or unavailable tool' });
          return;
        }
        plan = planToolCallsByBudget([call], session.hostTools, 1, mcpToolCallCounts, {
          state: loopState,
          consumeGlobal: false
        });
        if (!plan.toolCalls.length) { done(plan.plan[0].result); return; }
        if (!included) { extraCalls += 1; }
        tools.runToolCalls(requestId, plan.toolCalls, session.hostTools, function(rows) {
          row = mergePlannedToolResults(plan.plan, [rows && rows[0]], {
            state: loopState
          })[0];
          done(row);
        });
      };
    }
    if (!toolCalls.length) {
      results = mergePlannedToolResults(budgetPlan.plan, [], {
        state: loopState
      });
      remainingToolResultChars = capToolResults(results, remainingToolResultChars, {
        futureSlots: 0,
        includeCapNotice: noMoreTools
      });
      common.logDebug('tool loop results=' + results.length + ' skipped=' + skippedCount);
      appendToolResults(conversation, settings, json, assistantText, batch.source,
        originalToolCalls, results, noMoreTools, skippedCount);
      if (noMoreTools) {
        requestFinalAfterToolCap(requestId, settings, conversation,
          toolDefinitions, mode, thinkingTrace, callback);
        return;
      }
      completeWithTools(requestId, settings, conversation, toolDefinitions,
        toolMap, mode, round + 1, usedToolCalls, mcpToolCallCounts, thinkingTrace,
        remainingToolResultChars, callback);
      return;
    }
    tools.runToolCalls(requestId, toolCalls, toolMap, function(results) {
      if (settings.PerformanceDiagnostics) { common.logDebug('performance toolBatchMs=' + (Date.now() - toolStart)); }
      if (!isCurrentCompletion(completionContext)) {
        return;
      }
      results = mergePlannedToolResults(budgetPlan.plan, results, {
        state: loopState
      });
      usedToolCalls = loopState.dispatchedCalls + extraCalls;
      loopState.dispatchedCalls = usedToolCalls;
      remainingToolCalls = Math.max(0, settings.MaxToolCalls - usedToolCalls);
      noMoreTools = budgetPlan.noMoreTools || remainingToolCalls <= 0 ||
        loopState.attemptedCalls >= loopState.attemptLimit;
      futureToolCallSlots = noMoreTools ? 0 : Math.max(0, remainingToolCalls);
      remainingToolResultChars = capToolResults(results, remainingToolResultChars, {
        futureSlots: futureToolCallSlots,
        includeCapNotice: noMoreTools
      });
      common.logDebug('tool loop results=' + results.length + ' skipped=' + skippedCount);
      appendToolResults(conversation, settings, json, assistantText, batch.source,
        originalToolCalls, results, noMoreTools, skippedCount);
      if (noMoreTools) {
        requestFinalAfterToolCap(requestId, settings, conversation,
          toolDefinitions, mode, thinkingTrace, callback);
        return;
      }
      completeWithTools(requestId, settings, conversation, toolDefinitions,
        toolMap, mode, round + 1, usedToolCalls, mcpToolCallCounts, thinkingTrace,
        remainingToolResultChars, callback);
    });
  });
}

function finishToolCompletion(context, settings, conversation, toolDefinitions, toolMap,
                              mode, completionError, text, meta) {
  var toolInstructions;
  var canFallback;

  if (!isCurrentCompletion(context)) {
    return;
  }
  canFallback = completionError && meta && meta.nativeUnsupported === true &&
    meta.nativeToolsSent === true && mode === 'native' &&
    toolDefinitions && toolDefinitions.length > 0 &&
    !(context.toolLoopState && context.toolLoopState.dispatchedCalls > 0);
  if (canFallback) {
    common.logDebug('native tool request rejected; retrying text tool fallback');
    markNativeToolsUnsupported(settings);
    toolInstructions = buildToolInstructions(toolDefinitions, settings.MaxToolCalls, false);
    conversation = buildConversation(settings, context.userText, toolInstructions,
        context.historyAtStart, context.audio);
    delete context.toolLoopState;
    completeWithTools(context.requestId, settings, conversation, toolDefinitions, toolMap,
        'text', 0, 0, {}, '', toolResults.MAX_TOOL_RESULTS_TOTAL_CHARS,
        function(error, answer, fallbackMeta) {
          finishToolCompletion(context, settings, conversation, toolDefinitions, toolMap,
              'text', error, answer, fallbackMeta);
        });
    return;
  }
  if (completionError) {
    failCompletionContext(context, completionError);
    return;
  }
  sendCompletionResponse(context, settings, context.userText, text);
}

function startCompletion(context, settings) {
  // Protocol negotiation belongs to this completion, never to stored settings.
  settings = shallowCopySettings(settings);
  // One system message precedes history. Later tool and recovery instructions
  // also use role=user, so the last user message is not a reliable boundary.
  settings._turnStart = 1 + context.historyAtStart.length;
  // Resolve a versioned provider base before building prompts, tools or retries.
  var base = /^(https?:\/\/[^\/?#\s]+(?:\/[^?#]*)?\/v\d+)\/*([?#].*)?$/i.exec(common.trim(settings.Endpoint));
  if (base) {
    var protocol = isExplicitApiMode(settings) ? endpointProtocol(settings) : 'chat';
    settings.Endpoint = base[1] + CANONICAL_SUFFIX_BY_PROTOCOL[protocol] + (base[2] || '');
  }
  var requestId = context.requestId;
  if (settings.PerformanceDiagnostics) {
    context.metrics = { rounds: 0, input: null, output: null, discoveryMs: 0 };
    watch.startMetrics(requestId);
  }
  var userText = context.userText;
  var conversation;
  var toolInstructions;

  common.logDebug('request start id=' + requestId + ' textChars=' + String(userText || '').length + ' maxToolCalls=' + settings.MaxToolCalls + ' preserveChats=' + (settings.PreserveChats ? '1' : '0') + ' geoTool=' + settings.GeolocationToolEnabled + ' timelineTool=' + settings.TimelineToolEnabled + ' healthTool=' + settings.HealthToolEnabled + ' history=' + context.historyAtStart.length);
  watch.progressStart(requestId, 'Working', '');

  if (!settings.Endpoint) {
    context.retryKind = 'setup';
    failCompletionContext(context, 'Endpoint missing. Open settings on phone.');
    return;
  }

  var headers = parseHeaders(settings.ProviderHeadersJson, settings.Endpoint);
  if (headers.error) {
    failCompletionContext(context, headers.error);
    return;
  }
  if (!settings.ApiKey && !context.audio && !headers.rows.length) {
    context.retryKind = 'setup';
    failCompletionContext(context, 'API key missing. Open settings on phone.');
    return;
  }

  if (!settings.PreserveChats) {
    // A turn excluded from storage must not join two unrelated saved segments.
    s_saved_chat_history = [];
    s_active_chat_id = null;
  }
  if (settings.MaxToolCalls <= 0) {
    common.logDebug('tools disabled maxToolCalls=0');
    conversation = buildConversation(settings, userText, '', context.historyAtStart, context.audio);
    completeWithTools(requestId, settings, conversation, [], {}, 'text', 0, 0, {}, '',
        toolResults.MAX_TOOL_RESULTS_TOTAL_CHARS, function(completionError, text) {
          finishToolCompletion(context, settings, conversation, [], {}, 'text',
              completionError, text, null);
        });
    return;
  }

  watch.progressSet(requestId, 'Finding tools', '');
  context.discoveryPending = true;
  var discoveryStart = Date.now();
  tools.discoverPhoneTools(settings, requestId, function(error, discoveredTools, toolMap, unavailableServers) {
    if (context.metrics) {
      context.metrics.discoveryMs = Date.now() - discoveryStart;
      common.logDebug('performance discoveryMs=' + context.metrics.discoveryMs);
    }
    var mode;
    var unavailableDetail;

    context.discoveryPending = false;
    if (!isCurrentCompletion(context)) {
      return;
    }
    if (error) {
      context.retryKind = 'before-tools';
      failCompletionContext(context, error);
      return;
    }

    function begin() {
      toolInstructions = buildToolInstructions(discoveredTools, settings.MaxToolCalls,
        !isNativeToolsUnsupported(settings));
      unavailableDetail = formatMcpUnavailableDetail(unavailableServers);
      if (unavailableDetail) {
        context.mcpUnavailableDetail = unavailableDetail;
      }
      conversation = buildConversation(settings, userText, toolInstructions,
          context.historyAtStart, context.audio);
      common.logDebug('tools discover done tools=' + discoveredTools.length + ' nativeUnsupported=' + (isNativeToolsUnsupported(settings) ? '1' : '0'));
      watch.progressDone(requestId, 'Tools loaded', context.codeMode ? 'Code Mode' : discoveredTools.length + ' tools');
      mode = !discoveredTools.length || isNativeToolsUnsupported(settings) ? 'text' : 'native';
      completeWithTools(requestId, settings, conversation, discoveredTools, toolMap, mode,
          0, 0, {}, '', toolResults.MAX_TOOL_RESULTS_TOTAL_CHARS,
          function(completionError, text, meta) {
            finishToolCompletion(context, settings, conversation, discoveredTools, toolMap,
                mode, completionError, text, meta);
          });
    }

    if (!settings.CodeMode || !discoveredTools.length) { begin(); return; }
    var session = codeMode.create(discoveredTools, function() { return isCurrentCompletion(context); });
    context.codeMode = session;
    session.start(function(ok) {
      if (!isCurrentCompletion(context)) { return; }
      if (ok) {
        session.hostTools = toolMap;
        session.definition.timelineInScript = hasTimelineTools(discoveredTools);
        discoveredTools = [session.definition];
        toolMap = {
          execute: {
            kind: 'builtin', name: 'execute', label: 'Code Mode', logArguments: false,
            parameters: session.definition.parameters, call: session.execute, structuredResult: true
          }
        };
      } else {
        context.codeMode = null;
        watch.progressSet(requestId, 'Code Mode unavailable', 'Using ordinary tools');
      }
      begin();
    });
  });
}

function createCompletionContext(requestId, userText, history) {
  return {
    generation: s_conversation_generation,
    requestId: requestId,
    userText: String(userText || ''),
    historyAtStart: copyChatHistory(history),
    timers: [],
    toolsStarted: false,
    retryKind: null
  };
}

function activateCompletion(context) {
  var previousContext = s_active_completion;

  clearCompletionTimers(previousContext);
  watch.beginRequestLifecycle(context.requestId);
  cancelPendingDiscovery(previousContext);
  s_active_completion = context;
}

function appendRecoveryInstruction(conversation, settings) {
  var instruction = 'FINAL-ANSWER-ONLY RECOVERY. Do not call or request any tools. Summarize available evidence from recorded tool results. Report incomplete or unknown actions honestly. Never claim an action ran unless a recorded result proves it. If more work would need a tool, state that no additional action was run.';
  var last = conversation.length ? conversation[conversation.length - 1] : null;

  if (isMessagesEndpoint(settings) && last && last.role === 'user' &&
      Object.prototype.toString.call(last.content) === '[object Array]') {
    last.content.push({ type: 'text', text: instruction });
    return;
  }
  if (last && last.role === 'user' && typeof last.content === 'string') {
    last.content += '\n\n' + instruction;
    return;
  }
  conversation.push({ role: 'user', content: instruction });
}

function formatMcpUnavailableDetail(labels) {
  var prefix = 'MCP unavailable: ';
  var parts = [];
  var text;
  var i;

  if (!labels || !labels.length) {
    return '';
  }
  for (i = 0; i < labels.length; i += 1) {
    text = String(labels[i] || '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
    if (text) {
      parts.push(text);
    }
  }
  if (!parts.length) {
    return '';
  }
  text = prefix + parts.join(', ');
  if (text.length > 60) {
    text = text.substring(0, 59).replace(/[,\s]+$/, '') + '…';
  }
  return text;
}

function cancelPendingDiscovery(context) {
  if (context && context.discoveryPending && tools.cancelMcpRequest) {
    context.discoveryPending = false;
    tools.cancelMcpRequest(context.requestId);
  }
}

function sendRetryUnavailable(requestId, message, failedRequestId) {
  if (!watch.isCurrentRequest(failedRequestId) || s_active_completion) {
    return false;
  }
  watch.beginRequestLifecycle(requestId);
  watch.progressStart(requestId, 'Error', '');
  watch.sendError(requestId, message, function() {
    watch.finishRequestLifecycle(requestId);
  }, false);
  return true;
}

function retryCompletion(requestId, failedRequestId) {
  var capsule = s_retry_capsule;
  var context;
  var settings;
  var conversation;
  var knownKind;

  if (!watch.isCurrentRequest(failedRequestId) || !requestId ||
      Number(requestId) === Number(failedRequestId)) {
    return false;
  }
  if (s_active_completion) {
    return false;
  }
  if (!capsule || Number(capsule.requestId) !== Number(failedRequestId) ||
      capsule.generation !== s_conversation_generation) {
    if (capsule && Number(capsule.requestId) === Number(failedRequestId)) {
      s_retry_capsule = null;
    }
    return sendRetryUnavailable(requestId, 'Retry is no longer available. Start a new request.', failedRequestId);
  }

  knownKind = capsule.kind === 'setup' || capsule.kind === 'before-tools' ||
      capsule.kind === 'delivery' || capsule.kind === 'final-only';
  if (!knownKind || typeof capsule.userText !== 'string') {
    s_retry_capsule = null;
    return sendRetryUnavailable(requestId, 'Retry context is unavailable. Start a new request.', failedRequestId);
  }

  if ((capsule.kind === 'setup' || capsule.kind === 'before-tools') &&
      Object.prototype.toString.call(capsule.history) !== '[object Array]') {
    s_retry_capsule = null;
    return sendRetryUnavailable(requestId, 'Retry context is unavailable. Start a new request.', failedRequestId);
  }
  if (capsule.kind === 'final-only') {
    settings = capsule.settings;
    conversation = cloneBoundedRetryCapsule(capsule.conversation);
    if (Object.prototype.toString.call(settings) !== '[object Object]' || !conversation ||
        Object.prototype.toString.call(conversation) !== '[object Array]') {
      s_retry_capsule = null;
      return sendRetryUnavailable(requestId,
          'Recorded tool results are unavailable. Start a new request.', failedRequestId);
    }
  }
  if (capsule.kind === 'delivery' &&
      (Object.prototype.toString.call(capsule.settings) !== '[object Object]' ||
       typeof capsule.text !== 'string' || typeof capsule.answerText !== 'string')) {
    s_retry_capsule = null;
    return sendRetryUnavailable(requestId, 'Retry context is unavailable. Start a new request.', failedRequestId);
  }

  s_retry_capsule = null;
  context = createCompletionContext(requestId, capsule.userText, capsule.history || []);
  context.toolsStarted = capsule.kind === 'final-only';
  activateCompletion(context);

  if (capsule.kind === 'setup' || capsule.kind === 'before-tools') {
    startCompletion(context, common.loadSettings());
    return true;
  }

  if (capsule.kind === 'delivery') {
    watch.progressStart(requestId, 'Receiving', 'retrying response');
    watch.sendPreparedResponse(requestId, capsule.text, function(sendError) {
      if (!sendError && isCurrentCompletion(context)) {
        s_retry_capsule = null;
        rememberChatTurn(capsule.settings, capsule.userText, capsule.answerText);
      }
      finishCompletionContext(context);
    }, function(sendError, preparedText) {
      if (!sendError || !isCurrentCompletion(context)) {
        return false;
      }
      return rememberDeliveryFailure(context, capsule.settings, capsule.userText, preparedText,
          capsule.answerText);
    });
    return true;
  }

  if (capsule.kind === 'final-only') {
    appendRecoveryInstruction(conversation, settings);
    setModelRetryState(context, settings, conversation, capsule.mode, capsule.thinkingTrace,
        capsule.conversation);
    watch.progressStart(requestId, 'Writing reply', 'summarizing recorded tool results');
    requestModel(settings, conversation, requestId, {}, function(error, json) {
      var batch;
      var answer;

      if (!isCurrentCompletion(context)) {
        return;
      }
      if (error) {
        failCompletionContext(context, error);
        return;
      }
      updateProgressContextSizes(requestId, settings, json);
      batch = extractToolCallBatch(json, capsule.mode, {});
      if (batch.calls.length) {
        answer = 'Recovery requested another tool. No additional actions were run. I can only summarize recorded results.';
      } else {
        answer = parseResponse(json, settings.ShowThinking, capsule.thinkingTrace);
      }
      sendCompletionResponse(context, settings, capsule.userText, answer);
    });
    return true;
  }
  return false;
}

function requestCompletion(requestId, userText, wav) {
  var settings = common.loadSettings();
  var previousContext = s_active_completion;
  var completionContext;

  clearCompletionTimers(previousContext);
  s_retry_capsule = null;
  completionContext = createCompletionContext(requestId, userText, s_chat_history);
  activateCompletion(completionContext);
  if (wav) {
    completionContext.audio = wav;
    if (!settings.AudioMode || !common.trim(settings.AudioEndpoint) || !common.trim(settings.AudioModel)) {
      failCompletionContext(completionContext, 'Direct Audio is not configured.');
      return;
    }
    settings = shallowCopySettings(settings);
    settings.Endpoint = common.trim(settings.AudioEndpoint);
    settings.ApiKey = common.trim(settings.AudioApiKey);
    settings.ProviderHeadersJson = settings.AudioHeadersJson || '[]';
    settings.Model = common.trim(settings.AudioModel);
    settings.MainProviderId = settings.AudioProviderId;
    // Discovery metadata belongs to the text model, not the recording model.
    settings.ContextWindow = 0;
    settings.ModelCompatibility = 'auto';
    delete settings.NativeToolsSupported;
    settings.ApiMode = 'chat-completions';
  }
  startCompletion(completionContext, settings);
}

function cancelCompletion(requestId) {
  var context;
  var canceled;

  if (!watch.isCurrentRequest(requestId)) {
    return false;
  }
  s_retry_capsule = null;
  context = s_active_completion;
  if (context && Number(context.requestId) === Number(requestId)) {
    clearCompletionTimers(context);
    s_active_completion = null;
  }
  canceled = watch.cancelRequestLifecycle(requestId);
  if (canceled && tools.cancelMcpRequest) {
    tools.cancelMcpRequest(requestId);
  }
  return canceled;
}

module.exports = {
  resetChatHistory: resetChatHistory,
  listSavedChats: listSavedChats,
  loadSavedChat: loadSavedChat,
  deleteSavedChat: deleteSavedChat,
  deleteAllSavedChats: deleteAllSavedChats,
  requestCompletion: requestCompletion,
  cancelCompletion: cancelCompletion,
  retryCompletion: retryCompletion
};
