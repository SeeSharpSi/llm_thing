var common = require('./settings');
var providerRoutes = require('./provider_routes').create();
var endpointProtocol = providerRoutes.endpointProtocol;
var isChatEndpoint = providerRoutes.isChatEndpoint;
var isMessagesEndpoint = providerRoutes.isMessagesEndpoint;
var isOpenAiResponsesEndpoint = providerRoutes.isOpenAiResponsesEndpoint;

var DEFAULT_MESSAGES_MAX_TOKENS = 4096;

function pad2(value) {
  return value < 10 ? '0' + value : String(value);
}

function formatDateTime(date) {
  var offsetMinutes = -date.getTimezoneOffset();
  var offsetSign = offsetMinutes >= 0 ? '+' : '-';
  var absOffset = Math.abs(offsetMinutes);

  return date.getFullYear() + '-' +
    pad2(date.getMonth() + 1) + '-' +
    pad2(date.getDate()) + ' ' +
    pad2(date.getHours()) + ':' +
    pad2(date.getMinutes()) + ':' +
    pad2(date.getSeconds()) + ' GMT' +
    offsetSign +
    pad2(Math.floor(absOffset / 60)) + ':' +
    pad2(absOffset % 60);
}

function expandSystemPromptVariables(prompt) {
  return String(prompt || '').replace(/\$DATETIME/g, formatDateTime(new Date()));
}

function hasTimelineTools(tools) {
  var i;

  for (i = 0; i < tools.length; i += 1) {
    if (String((tools[i] && tools[i].name) || '').indexOf('pebble_timeline_') === 0) {
      return true;
    }
  }

  return false;
}

function buildToolGuidance(toolDefinitions, maxToolCalls) {
  var text;

  if (!toolDefinitions || !toolDefinitions.length || maxToolCalls <= 0) {
    return '';
  }

  text = '\n\nPhone-side tools are available.' +
    '\nOnly listed phone-side tools are enabled.' +
    '\nUse at most ' + maxToolCalls + ' tool call(s) total.';

  if (hasTimelineTools(toolDefinitions) ||
      (toolDefinitions[0] && toolDefinitions[0].timelineInScript)) {
    text += '\nTimeline rules:' +
      '\n- For "remind me" or reminders, call pebble_timeline_create_reminder. It is a scheduled Pebble Timeline reminder notification attached to a pin, not an OS/system alarm. For an alarm request, explain this limitation and offer the Timeline reminder; never claim a system alarm was set.' +
      '\n- Set reminderTime (exact) or remindMinutesBefore (0 means pin time); omit both to use time.' +
      '\n- Otherwise call pebble_timeline_create_pin. Creation tools generate ids; never supply an id when creating.' +
      '\n- To edit, call pebble_timeline_list_pins, then pebble_timeline_edit_pin with a listed id. Only supplied fields change; other fields stay as stored.' +
      '\n- Empty string clears supported optional text fields; integer/enum fields cannot be cleared with empty string. clearReminder:true removes scheduled alerts.' +
      '\n- Claim creation, update, or deletion only if the timeline tool result succeeded. Local acceptance does not confirm watch delivery.' +
      '\n- After success, include title/time when known and returned pin id. If ambiguous, ask one concise clarification instead of calling a tool.';
  }

  return text;
}

function buildToolInstructions(toolDefinitions, maxToolCalls, nativeTools) {
  var text = buildToolGuidance(toolDefinitions, maxToolCalls);
  var i;

  if (!text || nativeTools) {
    return text;
  }

  text += '\nIf a tool is needed, respond with only JSON in this exact shape:' +
    '\n{"tool_calls":[{"id":"call_1","name":"tool_name","arguments":{}}]}' +
    '\nDo not include markdown, explanation, or final answer with tool call JSON. After tool results are provided, answer the user normally or request more tools with the same JSON shape.';

  text += '\nAvailable tools:';

  for (i = 0; i < toolDefinitions.length; i += 1) {
    text += '\n- ' + toolDefinitions[i].name + ': ' + toolDefinitions[i].description +
      '\n  Parameters JSON Schema: ' + common.safeJson(toolDefinitions[i].parameters);
  }

  text += '\nCurrent phone date/time: ' + formatDateTime(new Date()) + '.';

  return text;
}

function buildSystemPrompt(settings, toolInstructions) {
  var standard = common.DEFAULT_SETTINGS.SystemPrompt;
  var clock = 'The current date-time is $DATETIME.';
  var instructions = standard.replace(clock, '').trim();
  var text;
  var custom;

  if (settings.SystemPrompt === standard ||
      settings.SystemPrompt === clock + ' ' + instructions) {
    text = instructions + (toolInstructions || '') +
      (toolInstructions && toolInstructions.indexOf('\nCurrent phone date/time: ') >= 0 ? '' :
        '\n' + expandSystemPromptVariables(clock));
  } else {
    text = expandSystemPromptVariables(settings.SystemPrompt) + (toolInstructions || '');
  }
  if (settings.CustomTts) {
    custom = expandSystemPromptVariables(common.trim(settings.TtsPrompt || ''));
    if (custom) {
      text += (text ? '\n\n' : '') + custom;
    }
  }
  return text;
}

function shouldRequestReasoningSummary(settings, options) {
  return !!(settings && settings.ShowThinking) &&
    endpointProtocol(settings) === 'responses' &&
    !(options && options.skipReasoningSummary);
}

function normalizeToolParameters(parameters) {
  var normalized = {};
  var key;

  if (!parameters || typeof parameters !== 'object' ||
      Object.prototype.toString.call(parameters) === '[object Array]') {
    return { type: 'object', properties: {} };
  }

  for (key in parameters) {
    if (Object.prototype.hasOwnProperty.call(parameters, key)) {
      normalized[key] = parameters[key];
    }
  }
  if (!normalized.type) {
    normalized.type = 'object';
  }
  if (normalized.type === 'object' && !normalized.properties) {
    normalized.properties = {};
  }

  return normalized;
}

function buildNativeTools(toolDefinitions, protocol) {
  var result = [];
  var i;
  var tool;
  var definition;

  for (i = 0; i < toolDefinitions.length; i += 1) {
    tool = toolDefinitions[i] || {};
    definition = {
      name: tool.name,
      description: tool.description || 'Phone-side tool',
      parameters: normalizeToolParameters(tool.parameters)
    };

    if (protocol === 'chat') {
      result.push({
        type: 'function',
        function: definition
      });
    } else if (protocol === 'messages') {
      result.push({
        name: definition.name,
        description: definition.description,
        input_schema: definition.parameters
      });
    } else {
      result.push({
        type: 'function',
        name: definition.name,
        description: definition.description,
        parameters: definition.parameters
      });
    }
  }

  return result;
}

function buildReasoningObject(settings, options) {
  var reasoning = {};
  var effort;

  if (shouldRequestReasoningSummary(settings, options)) {
    reasoning.summary = 'auto';
  }

  effort = common.REASONING_EFFORTS && common.REASONING_EFFORTS.hasOwnProperty(settings.ReasoningEffort)
    ? common.REASONING_EFFORTS[settings.ReasoningEffort]
    : '';
  if (effort) {
    reasoning.effort = effort;
  }

  return Object.keys(reasoning).length ? reasoning : null;
}

function responsesTextFromContent(content) {
  var text = '';
  var i;

  if (typeof content === 'string') {
    return content;
  }
  if (!content || !content.length) {
    return '';
  }
  for (i = 0; i < content.length; i += 1) {
    if (content[i] && typeof content[i].text === 'string') {
      text += content[i].text;
    } else if (typeof content[i] === 'string') {
      text += content[i];
    }
  }
  return text;
}

function extractSystemPrompt(conversation) {
  if (conversation.length && conversation[0] && conversation[0].role === 'system') {
    return responsesTextFromContent(conversation[0].content);
  }

  return '';
}

function toResponsesInput(conversation) {
  var input = [];
  var i;
  var item;
  var j;
  var part;
  var content;

  for (i = 0; i < conversation.length; i += 1) {
    item = conversation[i] || {};
    if (item.type) {
      input.push(item);
      continue;
    }
    if (item.role !== 'system' && item.role !== 'developer' &&
        item.role !== 'user' && item.role !== 'assistant') {
      continue;
    }
    if (typeof item.content === 'string') {
      content = [{ type: item.role === 'assistant' ? 'output_text' : 'input_text', text: item.content }];
      input.push({ role: item.role, content: content });
      continue;
    }
    if (item.content && item.content.length) {
      content = [];
      for (j = 0; j < item.content.length; j += 1) {
        part = item.content[j] || {};
        if (part.type === 'text') {
          content.push({
            type: item.role === 'assistant' ? 'output_text' : 'input_text',
            text: String(part.text || '')
          });
        } else {
          content.push(part);
        }
      }
      input.push({ role: item.role, content: content });
      continue;
    }
    content = [{ type: item.role === 'assistant' ? 'output_text' : 'input_text', text: '' }];
    input.push({ role: item.role, content: content });
  }

  return input;
}

function collectRoleTurns(conversation) {
  var turns = [];
  var i;

  for (i = 0; i < conversation.length; i += 1) {
    if (conversation[i] && (conversation[i].role === 'user' || conversation[i].role === 'assistant')) {
      turns.push(conversation[i]);
    }
  }

  return turns;
}

function buildMessagesMaxTokens(settings) {
  var windowTokens;
  var quarter;

  if (settings && settings.MaxOutputTokens && settings.MaxOutputTokens > 0) {
    return settings.MaxOutputTokens;
  }
  windowTokens = parseInt(settings && settings.ContextWindow, 10);
  if (!isNaN(windowTokens) && windowTokens > 0) {
    quarter = Math.floor(windowTokens / 4);
    if (quarter < 1) {
      quarter = 1;
    }
    if (quarter < DEFAULT_MESSAGES_MAX_TOKENS) {
      return quarter;
    }
  }

  return DEFAULT_MESSAGES_MAX_TOKENS;
}

function buildBody(settings, conversation, options) {
  var chatMode = isChatEndpoint(settings);
  var protocol = endpointProtocol(settings);
  var body;
  var reasoning;
  var tools;

  options = options || {};

  if (chatMode) {
    body = {
      model: settings.Model,
      messages: conversation
    };
    if (options.requestAudio) {
      body.modalities = ['text', 'audio'];
      body.audio = { format: 'wav', voice: common.trim(settings.AudioVoice) || 'alloy' };
    }
    if (options.nativeTools && options.toolDefinitions && options.toolDefinitions.length) {
      body.tools = buildNativeTools(options.toolDefinitions, 'chat');
    }
    if (settings.MaxOutputTokens && settings.MaxOutputTokens > 0) {
      body.max_completion_tokens = settings.MaxOutputTokens;
    }
    return body;
  }

  if (protocol === 'messages') {
    body = {
      model: settings.Model,
      max_tokens: buildMessagesMaxTokens(settings),
      system: extractSystemPrompt(conversation),
      messages: collectRoleTurns(conversation)
    };
    if (options.nativeTools && options.toolDefinitions && options.toolDefinitions.length) {
      body.tools = buildNativeTools(options.toolDefinitions, 'messages');
    }
    return body;
  }

  body = {
    model: settings.Model,
    input: toResponsesInput(conversation)
  };

  reasoning = buildReasoningObject(settings, options);
  if (reasoning) {
    body.reasoning = reasoning;
    if (isOpenAiResponsesEndpoint(settings)) {
      reasoning.encrypted_content = 'auto';
    }
  }

  tools = [];
  if (options.nativeTools && options.toolDefinitions && options.toolDefinitions.length) {
    tools = buildNativeTools(options.toolDefinitions, 'responses');
  }
  if (tools.length) {
    body.tools = tools;
  }

  if (settings.MaxOutputTokens && settings.MaxOutputTokens > 0) {
    body.max_output_tokens = settings.MaxOutputTokens;
  }

  if (isOpenAiResponsesEndpoint(settings)) {
    body.store = false;
  }

  return body;
}

module.exports = {
  DEFAULT_MESSAGES_MAX_TOKENS: DEFAULT_MESSAGES_MAX_TOKENS,
  buildToolGuidance: buildToolGuidance,
  buildToolInstructions: buildToolInstructions,
  buildSystemPrompt: buildSystemPrompt,
  hasTimelineTools: hasTimelineTools,
  endpointProtocol: endpointProtocol,
  isChatEndpoint: isChatEndpoint,
  isMessagesEndpoint: isMessagesEndpoint,
  isOpenAiResponsesEndpoint: isOpenAiResponsesEndpoint,
  normalizeToolParameters: normalizeToolParameters,
  buildNativeTools: buildNativeTools,
  buildReasoningObject: buildReasoningObject,
  responsesTextFromContent: responsesTextFromContent,
  extractSystemPrompt: extractSystemPrompt,
  toResponsesInput: toResponsesInput,
  collectRoleTurns: collectRoleTurns,
  buildMessagesMaxTokens: buildMessagesMaxTokens,
  buildBody: buildBody
};
