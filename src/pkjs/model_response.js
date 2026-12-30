'use strict';

function isArray(value) {
  return Object.prototype.toString.call(value) === '[object Array]';
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !isArray(value);
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function trim(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/^\s+|\s+$/g, '');
}

function normalizeProtocol(protocol) {
  var value = String(protocol || '').toLowerCase();

  if (value === 'chat-completions' || value === 'chat_completions' || value === 'chat') {
    return 'chat';
  }
  if (value === 'responses') {
    return 'responses';
  }
  if (value === 'messages') {
    return 'messages';
  }
  return '';
}

function providerError(error) {
  var message;
  var code;

  if (typeof error === 'string') {
    message = trim(error);
  } else if (isObject(error)) {
    message = error.message !== undefined ? trim(error.message) : '';
    code = error.code !== undefined ? trim(error.code) : '';
    if (!message && error.type !== undefined) {
      message = trim(error.type);
    }
    if (!message && code) {
      message = code;
    }
  }
  if (!message) {
    return 'Provider error.';
  }
  if (message.length > 200) {
    message = message.substring(0, 197) + '...';
  }
  return 'Provider error: ' + message;
}

function malformed(path, detail) {
  if (path) {
    return 'Malformed response at ' + path + ': ' + detail;
  }
  return 'Malformed response: ' + detail;
}

function validateContentPart(part, path, depth) {
  var error;
  var key;
  var textKeys = ['text', 'thinking', 'thinking_content', 'refusal', 'output_text', 'reasoning', 'reasoning_content'];
  var type;

  if (depth > 32) {
    return malformed(path, 'nested content is too deep.');
  }
  if (typeof part === 'string') {
    return '';
  }
  if (!isObject(part)) {
    return malformed(path, 'content entry must be an object or string.');
  }
  if (hasOwn(part, 'type') && typeof part.type !== 'string') {
    return malformed(path + '.type', 'expected a string.');
  }
  type = typeof part.type === 'string' ? part.type : '';
  for (var i = 0; i < textKeys.length; i += 1) {
    key = textKeys[i];
    if (hasOwn(part, key) && part[key] !== null && typeof part[key] !== 'string') {
      return malformed(path + '.' + key, 'expected a string.');
    }
  }
  if (hasOwn(part, 'content') && part.content !== null &&
      typeof part.content !== 'string' && !isArray(part.content) && !isObject(part.content)) {
    return malformed(path + '.content', 'expected text or content list.');
  }
  if (hasOwn(part, 'content') && part.content !== null) {
    error = validateContent(part.content, path + '.content', depth + 1);
    if (error) { return error; }
  }
  if (hasOwn(part, 'summary') && part.summary !== null) {
    if (typeof part.summary !== 'string' && !isArray(part.summary) && !isObject(part.summary)) {
      return malformed(path + '.summary', 'expected text or content list.');
    }
    error = validateContent(part.summary, path + '.summary', depth + 1);
    if (error) { return error; }
  }
  if (hasOwn(part, 'input') && part.input !== null && part.input !== undefined &&
      typeof part.input !== 'string') {
    if (!isObject(part.input) && !isArray(part.input)) {
      return malformed(path + '.input', 'expected an object.');
    }
  }
  if ((type === 'tool_use' || type === 'function_call' || type === 'tool_call') &&
      hasOwn(part, 'name') && typeof part['name'] !== 'string') {
    return malformed(path + '.name', 'expected a string.');
  }
  if (hasOwn(part, 'id') && part.id !== null && typeof part.id !== 'string') {
    return malformed(path + '.id', 'expected a string.');
  }
  if (hasOwn(part, 'source') && part.source !== null && !isObject(part.source)) {
    return malformed(path + '.source', 'expected an object.');
  }
  return '';
}

function validateContent(content, path, depth) {
  var i;
  var error;

  if (content === null || content === undefined) {
    return '';
  }
  if (typeof content === 'string') {
    return '';
  }
  if (isArray(content)) {
    for (i = 0; i < content.length; i += 1) {
      error = validateContentPart(content[i], path + '[' + i + ']', depth || 0);
      if (error) { return error; }
    }
    return '';
  }
  if (isObject(content)) {
    if (hasOwn(content, 'type') || hasOwn(content, 'text') ||
        hasOwn(content, 'content') || hasOwn(content, 'refusal')) {
      return validateContentPart(content, path, depth || 0);
    }
    return malformed(path, 'expected text or content list.');
  }
  return malformed(path, 'expected text or content list.');
}

function validateToolCall(call, path) {
  var error;
  var fn;
  var args;

  if (!isObject(call)) {
    return malformed(path, 'tool call must be an object.');
  }
  if (hasOwn(call, 'id') && call.id !== null && typeof call.id !== 'string') {
    return malformed(path + '.id', 'expected a string.');
  }
  if (hasOwn(call, 'call_id') && call.call_id !== null && typeof call.call_id !== 'string') {
    return malformed(path + '.call_id', 'expected a string.');
  }
  if (hasOwn(call, 'function')) {
    if (!isObject(call['function'])) {
      return malformed(path + '.function', 'expected an object.');
    }
    fn = call['function'];
    if (hasOwn(fn, 'name') && fn['name'] !== null && typeof fn['name'] !== 'string') {
      return malformed(path + '.function.name', 'expected a string.');
    }
    args = fn.arguments;
  } else {
    if (hasOwn(call, 'name') && typeof call['name'] !== 'string') {
      return malformed(path + '.name', 'expected a string.');
    }
    args = call.arguments !== undefined ? call.arguments : call.input;
  }
  if (args !== undefined && args !== null && typeof args !== 'string' &&
      !isObject(args) && !isArray(args)) {
    return malformed(path + '.arguments', 'expected a string or object.');
  }
  error = '';
  return error;
}

function validateMessage(message, path, depth) {
  var error;
  var i;
  var fields = ['refusal', 'output_text', 'text', 'reasoning', 'reasoning_content',
    'thinking', 'thinking_content'];

  if (!isObject(message)) {
    return malformed(path, 'message must be an object.');
  }
  if (depth > 32) {
    return malformed(path, 'nested message is too deep.');
  }
  if (hasOwn(message, 'role') && message.role !== null && typeof message.role !== 'string') {
    return malformed(path + '.role', 'expected a string.');
  }
  if (hasOwn(message, 'content')) {
    error = validateContent(message.content, path + '.content', depth + 1);
    if (error) { return error; }
  }
  for (i = 0; i < fields.length; i += 1) {
    if (hasOwn(message, fields[i]) && message[fields[i]] !== null &&
        typeof message[fields[i]] !== 'string') {
      return malformed(path + '.' + fields[i], 'expected a string.');
    }
  }
  if (hasOwn(message, 'reasoning_details') && message.reasoning_details !== null &&
      typeof message.reasoning_details !== 'string' && !isArray(message.reasoning_details) &&
      !isObject(message.reasoning_details)) {
    return malformed(path + '.reasoning_details', 'expected text or content list.');
  }
  if (hasOwn(message, 'audio') && message.audio !== null && message.audio !== undefined &&
      message.audio !== false && !isObject(message.audio)) {
    return malformed(path + '.audio', 'expected an object.');
  }
  if (isObject(message.audio)) {
    if (hasOwn(message.audio, 'data') && message.audio.data !== null &&
        typeof message.audio.data !== 'string') {
      return malformed(path + '.audio.data', 'expected a string.');
    }
    if (hasOwn(message.audio, 'transcript') && message.audio.transcript !== null &&
        typeof message.audio.transcript !== 'string') {
      return malformed(path + '.audio.transcript', 'expected a string.');
    }
  }
  if (hasOwn(message, 'tool_calls') && message.tool_calls !== null) {
    if (!isArray(message.tool_calls)) {
      return malformed(path + '.tool_calls', 'expected an array.');
    }
    for (i = 0; i < message.tool_calls.length; i += 1) {
      error = validateToolCall(message.tool_calls[i], path + '.tool_calls[' + i + ']');
      if (error) { return error; }
    }
  }
  if (hasOwn(message, 'function_call') && message.function_call !== null) {
    error = validateToolCall(message.function_call, path + '.function_call');
    if (error) { return error; }
  }
  return '';
}

function validateChoices(choices, depth) {
  var i;
  var choice;
  var error;
  var path;

  if (!isArray(choices)) {
    return malformed('choices', 'expected an array.');
  }
  for (i = 0; i < choices.length; i += 1) {
    path = 'choices[' + i + ']';
    choice = choices[i];
    if (!isObject(choice)) {
      return malformed(path, 'choice must be an object.');
    }
    if (depth > 32) {
      return malformed(path, 'nested choice is too deep.');
    }
    if (hasOwn(choice, 'message')) {
      error = validateMessage(choice.message, path + '.message', depth + 1);
      if (error) { return error; }
    }
    if (hasOwn(choice, 'delta')) {
      error = validateMessage(choice.delta, path + '.delta', depth + 1);
      if (error) { return error; }
    }
    if (hasOwn(choice, 'text') && choice.text !== null && typeof choice.text !== 'string') {
      return malformed(path + '.text', 'expected a string.');
    }
    if (hasOwn(choice, 'refusal') && choice.refusal !== null && typeof choice.refusal !== 'string') {
      return malformed(path + '.refusal', 'expected a string.');
    }
    if (hasOwn(choice, 'finish_reason') && choice.finish_reason !== null &&
        choice.finish_reason !== undefined && typeof choice.finish_reason !== 'string') {
      return malformed(path + '.finish_reason', 'expected a string.');
    }
    if (!hasOwn(choice, 'message') && !hasOwn(choice, 'delta') &&
        !hasOwn(choice, 'text') && !hasOwn(choice, 'refusal') &&
        !hasOwn(choice, 'finish_reason') && !hasOwn(choice, 'error')) {
      return malformed(path, 'choice has no message.');
    }
  }
  return '';
}

function validateOutputItem(item, path, depth) {
  var error;
  var fields = ['output_text', 'text', 'refusal', 'thinking', 'thinking_content'];
  var i;
  var args;

  if (!isObject(item)) {
    return malformed(path, 'output item must be an object.');
  }
  if (depth > 32) {
    return malformed(path, 'nested output is too deep.');
  }
  if (hasOwn(item, 'type') && item.type !== null && typeof item.type !== 'string') {
    return malformed(path + '.type', 'expected a string.');
  }
  if (hasOwn(item, 'content')) {
    error = validateContent(item.content, path + '.content', depth + 1);
    if (error) { return error; }
  }
  for (i = 0; i < fields.length; i += 1) {
    if (hasOwn(item, fields[i]) && item[fields[i]] !== null &&
        typeof item[fields[i]] !== 'string') {
      return malformed(path + '.' + fields[i], 'expected a string.');
    }
  }
  if (hasOwn(item, 'summary') && item.summary !== null) {
    if (typeof item.summary !== 'string' && !isArray(item.summary) && !isObject(item.summary)) {
      return malformed(path + '.summary', 'expected text or content list.');
    }
    error = validateContent(item.summary, path + '.summary', depth + 1);
    if (error) { return error; }
  }
  if (hasOwn(item, 'name') && item.name !== null && typeof item.name !== 'string') {
    return malformed(path + '.name', 'expected a string.');
  }
  if (hasOwn(item, 'call_id') && item.call_id !== null && typeof item.call_id !== 'string') {
    return malformed(path + '.call_id', 'expected a string.');
  }
  if (hasOwn(item, 'id') && item.id !== null && typeof item.id !== 'string') {
    return malformed(path + '.id', 'expected a string.');
  }
  args = item.arguments !== undefined ? item.arguments : item.input;
  if (args !== undefined && args !== null && typeof args !== 'string' &&
      !isObject(args) && !isArray(args)) {
    return malformed(path + '.arguments', 'expected a string or object.');
  }
  if (hasOwn(item, 'audio') && item.audio !== null && item.audio !== undefined &&
      item.audio !== false && !isObject(item.audio)) {
    return malformed(path + '.audio', 'expected an object.');
  }
  if (hasOwn(item, 'error') && item.error !== null && item.error !== undefined &&
      item.error !== false && item.error !== '') {
    if (!isObject(item.error) && typeof item.error !== 'string') {
      return malformed(path + '.error', 'expected error text or object.');
    }
  }
  return '';
}

function validateOutput(output, depth) {
  var i;
  var error;

  if (!isArray(output)) {
    return malformed('output', 'expected an array.');
  }
  for (i = 0; i < output.length; i += 1) {
    error = validateOutputItem(output[i], 'output[' + i + ']', depth || 0);
    if (error) { return error; }
  }
  return '';
}

function validateModelResponse(json, protocol) {
  var normalized = normalizeProtocol(protocol);
  var error;
  var sawPayload = false;
  var i;
  var key;
  var status;

  if (protocol !== undefined && protocol !== null && protocol !== '' && !normalized) {
    return 'Unsupported response protocol: ' + String(protocol) + '.';
  }
  if (!isObject(json)) {
    return 'Malformed response: expected a JSON object.';
  }
  if (hasOwn(json, 'error') && json.error !== null && json.error !== undefined &&
      json.error !== false && json.error !== '') {
    return providerError(json.error);
  }
  if (json.type === 'error') {
    return providerError(json.error || json);
  }
  status = typeof json.status === 'string' ? json.status.toLowerCase() : '';
  if (status === 'failed' || status === 'error' || status === 'cancelled' ||
      status === 'canceled') {
    return 'Provider error: response status ' + status + '.';
  }
  if (hasOwn(json, 'choices')) {
    sawPayload = true;
    error = validateChoices(json.choices, 0);
    if (error) { return error; }
  }
  if (hasOwn(json, 'output')) {
    sawPayload = true;
    error = validateOutput(json.output, 0);
    if (error) { return error; }
  }
  if (hasOwn(json, 'content')) {
    sawPayload = true;
    error = validateContent(json.content, 'content', 0);
    if (error) { return error; }
  }
  if (hasOwn(json, 'output_text')) {
    sawPayload = true;
    if (typeof json.output_text !== 'string') {
      return malformed('output_text', 'expected a string.');
    }
  }
  if (hasOwn(json, 'message')) {
    sawPayload = true;
    error = validateMessage(json.message, 'message', 0);
    if (error) { return error; }
  }
  if (hasOwn(json, 'text')) {
    sawPayload = true;
    if (typeof json.text !== 'string') {
      return malformed('text', 'expected a string.');
    }
  }
  if (hasOwn(json, 'refusal')) {
    sawPayload = true;
    if (json.refusal !== null && typeof json.refusal !== 'string') {
      return malformed('refusal', 'expected a string.');
    }
  }
  if (hasOwn(json, 'audio') && json.audio !== null && json.audio !== undefined &&
      json.audio !== false) {
    sawPayload = true;
    if (!isObject(json.audio)) {
      return malformed('audio', 'expected an object.');
    }
  }
  for (i = 0; i < 2; i += 1) {
    key = i === 0 ? 'finish_reason' : 'stop_reason';
    if (hasOwn(json, key) && json[key] !== null && json[key] !== undefined &&
        typeof json[key] !== 'string') {
      return malformed(key, 'expected a string.');
    }
  }
  if (hasOwn(json, 'incomplete_details') && json.incomplete_details !== null &&
      !isObject(json.incomplete_details)) {
    return malformed('incomplete_details', 'expected an object.');
  }
  if (isObject(json.incomplete_details) && hasOwn(json.incomplete_details, 'reason') &&
      json.incomplete_details.reason !== null &&
      typeof json.incomplete_details.reason !== 'string') {
    return malformed('incomplete_details.reason', 'expected a string.');
  }
  if (hasOwn(json, 'reasoning_content') && json.reasoning_content !== null &&
      typeof json.reasoning_content !== 'string' && !isArray(json.reasoning_content)) {
    return malformed('reasoning_content', 'expected a string.');
  }
  if (hasOwn(json, 'reasoning') && json.reasoning !== null &&
      typeof json.reasoning !== 'string' && !isArray(json.reasoning) && !isObject(json.reasoning)) {
    return malformed('reasoning', 'expected a string.');
  }
  if (!sawPayload) {
    return malformed('', 'missing choices, output, or content.');
  }
  return '';
}

function contentText(content, depth) {
  var text = '';
  var i;
  var part;

  if (depth > 32 || content === null || content === undefined) {
    return '';
  }
  if (typeof content === 'string') {
    return content;
  }
  if (isObject(content)) {
    if (typeof content.text === 'string' &&
        content.type !== 'thinking' && content.type !== 'reasoning' &&
        content.type !== 'redacted_thinking' && content.type !== 'refusal' &&
        content.type !== 'input_audio' && content.type !== 'audio') {
      return content.text;
    }
    if (typeof content.output_text === 'string') {
      return content.output_text;
    }
    if (content.content !== undefined) {
      return contentText(content.content, depth + 1);
    }
    return '';
  }
  if (!isArray(content)) {
    return '';
  }
  for (i = 0; i < content.length; i += 1) {
    part = content[i];
    if (typeof part === 'string') {
      text += part;
    } else if (isObject(part)) {
      if (part.type === 'thinking' || part.type === 'reasoning' ||
          part.type === 'redacted_thinking' || part.type === 'refusal' ||
          part.type === 'input_audio' || part.type === 'audio' ||
          part.type === 'tool_use' || part.type === 'tool_result' ||
          part.type === 'function_call' || part.type === 'tool_call') {
        continue;
      }
      if (typeof part.text === 'string' && (part.type === undefined ||
          part.type === 'text' || part.type === 'output_text' ||
          part.type === 'summary_text')) {
        text += part.text;
      } else if (typeof part.output_text === 'string') {
        text += part.output_text;
      } else if (part.content !== undefined) {
        text += contentText(part.content, depth + 1);
      }
    }
  }
  return text;
}

function messageText(message) {
  if (!isObject(message)) {
    return '';
  }
  if (message.content !== undefined && message.content !== null) {
    return contentText(message.content, 0) || contentText(message.output_text, 0) ||
      (typeof message.text === 'string' ? message.text : '');
  }
  return contentText(message.output_text, 0) ||
    (typeof message.text === 'string' ? message.text : '');
}

function getChoiceMessage(json) {
  var choice;
  var i;

  if (!isObject(json)) {
    return null;
  }
  if (isArray(json.choices) && json.choices.length) {
    choice = json.choices[0];
    if (isObject(choice)) {
      if (isObject(choice.message)) {
        return choice.message;
      }
      if (choice.content !== undefined || choice.refusal !== undefined ||
          choice.tool_calls !== undefined || choice.audio !== undefined ||
          choice.function_call !== undefined) {
        return choice;
      }
      if (isObject(choice.delta)) {
        return choice.delta;
      }
    }
  }
  if (isObject(json.message)) {
    return json.message;
  }
  if (isArray(json.output)) {
    for (i = 0; i < json.output.length; i += 1) {
      if (isObject(json.output[i]) && json.output[i].type === 'message') {
        return json.output[i];
      }
    }
  }
  if (json.content !== undefined && (typeof json.content === 'string' || isArray(json.content))) {
    return { role: json.role || 'assistant', content: json.content, refusal: json.refusal };
  }
  if (typeof json.output_text === 'string') {
    return { role: 'assistant', content: json.output_text };
  }
  return null;
}

function getFinishReason(json) {
  if (!isObject(json)) {
    return '';
  }
  if (isArray(json.choices) && json.choices.length && isObject(json.choices[0])) {
    return json.choices[0].finish_reason || '';
  }
  if (typeof json.stop_reason === 'string') {
    return json.stop_reason;
  }
  return '';
}

function appendThinkingText(base, value) {
  value = trim(value);
  if (!value) {
    return base;
  }
  return base + (base ? '\n\n' : '') + value;
}

function thinkingText(content, depth) {
  var text = '';
  var i;
  var part;

  if (depth > 32 || content === null || content === undefined) {
    return '';
  }
  if (typeof content === 'string') {
    return content;
  }
  if (isObject(content)) {
    if (typeof content.thinking === 'string') {
      return content.thinking;
    }
    if (typeof content.thinking_content === 'string') {
      return content.thinking_content;
    }
    if (typeof content.reasoning_content === 'string') {
      return content.reasoning_content;
    }
    if (typeof content.reasoning === 'string') {
      return content.reasoning;
    }
    if (typeof content.text === 'string') {
      return content.text;
    }
    if (content.summary !== undefined) {
      return thinkingText(content.summary, depth + 1);
    }
    if (content.content !== undefined) {
      return thinkingText(content.content, depth + 1);
    }
    if (content.reasoning_details !== undefined) {
      return thinkingText(content.reasoning_details, depth + 1);
    }
    return '';
  }
  if (!isArray(content)) {
    return '';
  }
  for (i = 0; i < content.length; i += 1) {
    part = content[i];
    if (typeof part === 'string') {
      text = appendThinkingText(text, part);
    } else if (isObject(part)) {
      if (typeof part.thinking === 'string') {
        text = appendThinkingText(text, part.thinking);
      } else if (typeof part.thinking_content === 'string') {
        text = appendThinkingText(text, part.thinking_content);
      } else if (typeof part.reasoning_content === 'string') {
        text = appendThinkingText(text, part.reasoning_content);
      } else if (typeof part.reasoning === 'string') {
        text = appendThinkingText(text, part.reasoning);
      } else if (typeof part.text === 'string') {
        text = appendThinkingText(text, part.text);
      } else if (part.summary !== undefined) {
        text = appendThinkingText(text, thinkingText(part.summary, depth + 1));
      } else if (part.content !== undefined) {
        text = appendThinkingText(text, thinkingText(part.content, depth + 1));
      }
    }
  }
  return text;
}

function extractMessageThinking(message) {
  var thinking = '';

  if (!isObject(message)) {
    return '';
  }
  thinking = appendThinkingText(thinking, thinkingText(message.reasoning_content, 0));
  thinking = appendThinkingText(thinking, thinkingText(message.reasoning, 0));
  thinking = appendThinkingText(thinking, thinkingText(message.reasoning_details, 0));
  thinking = appendThinkingText(thinking, thinkingText(message.thinking, 0));
  thinking = appendThinkingText(thinking, thinkingText(message.thinking_content, 0));
  return thinking;
}

function extractResponseThinking(json) {
  var thinking = '';
  var message;
  var i;
  var item;

  if (!isObject(json)) {
    return '';
  }
  message = getChoiceMessage(json);
  thinking = extractMessageThinking(message);
  if (isArray(json.output)) {
    for (i = 0; i < json.output.length; i += 1) {
      item = json.output[i];
      if (!isObject(item)) {
        continue;
      }
      if (item.type === 'reasoning' || item.reasoning) {
        thinking = appendThinkingText(thinking,
          thinkingText(item.summary !== undefined ? item.summary :
            (item.content !== undefined ? item.content :
              (item.reasoning !== undefined ? item.reasoning : item)), 0));
      }
    }
  }
  if (isArray(json.content)) {
    for (i = 0; i < json.content.length; i += 1) {
      item = json.content[i];
      if (!isObject(item)) {
        continue;
      }
      if (item.type === 'thinking' || item.type === 'redacted_thinking') {
        if (item.type === 'thinking' && typeof item.thinking === 'string') {
          thinking = appendThinkingText(thinking, item.thinking);
        }
      } else if (item.type === 'reasoning' || item.reasoning_content || item.reasoning) {
        thinking = appendThinkingText(thinking, thinkingText(item, 0));
      }
    }
  }
  return thinking;
}

function extractResponseText(json) {
  var i;
  var item;
  var text = '';

  if (!isObject(json)) {
    return '';
  }
  if (typeof json.output_text === 'string' && json.output_text !== '') {
    return json.output_text;
  }
  if (isArray(json.choices) && json.choices.length && isObject(json.choices[0])) {
    if (isObject(json.choices[0].message)) {
      text = messageText(json.choices[0].message);
      if (text) { return text; }
    } else if (typeof json.choices[0].text === 'string') {
      return json.choices[0].text;
    }
  }
  if (json.content !== undefined && json.content !== null) {
    text = contentText(json.content, 0);
    if (text) { return text; }
  }
  if (isArray(json.output)) {
    for (i = 0; i < json.output.length; i += 1) {
      item = json.output[i];
      if (!isObject(item)) {
        continue;
      }
      if (item.type === 'reasoning' || item.type === 'function_call' ||
          item.type === 'tool_call' || item.type === 'tool_use' ||
          item.type === 'web_search_call' || item.type === 'mcp_call' ||
          item.type === 'audio') {
        continue;
      }
      if (item.content !== undefined && item.content !== null) {
        text += contentText(item.content, 0);
      } else if (typeof item.text === 'string') {
        text += item.text;
      }
    }
    if (text) { return text; }
  }
  if (isObject(json.message)) {
    text = messageText(json.message);
    if (text) { return text; }
  }
  if (typeof json.text === 'string') {
    return json.text;
  }
  return '';
}

function refusalFromContent(content, depth) {
  var i;
  var part;

  if (depth > 32 || content === null || content === undefined) {
    return '';
  }
  if (isArray(content)) {
    for (i = 0; i < content.length; i += 1) {
      part = content[i];
      if (isObject(part)) {
        if ((part.type === 'refusal' || part.type === 'refusal_delta') &&
            typeof part.text === 'string' && trim(part.text)) {
          return trim(part.text);
        }
        if (typeof part.refusal === 'string' && trim(part.refusal)) {
          return trim(part.refusal);
        }
        if (part.content !== undefined) {
          var nested = refusalFromContent(part.content, depth + 1);
          if (nested) { return nested; }
        }
      } else if (typeof part === 'string') {
        continue;
      }
    }
  } else if (isObject(content)) {
    if (typeof content.refusal === 'string' && trim(content.refusal)) {
      return trim(content.refusal);
    }
    if (typeof content.text === 'string' && content.type === 'refusal' && trim(content.text)) {
      return trim(content.text);
    }
    if (content.content !== undefined) {
      return refusalFromContent(content.content, depth + 1);
    }
  }
  return '';
}

function extractRefusal(json) {
  var refusal = '';
  var message;
  var i;
  var item;

  if (!isObject(json)) {
    return '';
  }
  if (typeof json.refusal === 'string' && trim(json.refusal)) {
    return trim(json.refusal);
  }
  message = getChoiceMessage(json);
  if (isObject(message)) {
    if (typeof message.refusal === 'string' && trim(message.refusal)) {
      return trim(message.refusal);
    }
    if (message.content !== undefined) {
      refusal = refusalFromContent(message.content, 0);
      if (refusal) { return refusal; }
    }
  }
  if (isArray(json.choices)) {
    for (i = 0; i < json.choices.length; i += 1) {
      item = json.choices[i];
      if (isObject(item)) {
        if (typeof item.refusal === 'string' && trim(item.refusal)) {
          return trim(item.refusal);
        }
        if (isObject(item.message)) {
          refusal = refusalFromContent(item.message.content, 0);
          if (refusal) { return refusal; }
          if (typeof item.message.refusal === 'string' && trim(item.message.refusal)) {
            return trim(item.message.refusal);
          }
        }
      }
    }
  }
  if (isArray(json.output)) {
    for (i = 0; i < json.output.length; i += 1) {
      item = json.output[i];
      if (!isObject(item)) {
        continue;
      }
      if (typeof item.refusal === 'string' && trim(item.refusal)) {
        return trim(item.refusal);
      }
      refusal = refusalFromContent(item.content, 0);
      if (refusal) { return refusal; }
    }
  }
  if (json.content !== undefined) {
    refusal = refusalFromContent(json.content, 0);
    if (refusal) { return refusal; }
  }
  return '';
}

function extractIncompleteReason(json) {
  var status;
  var details;
  var finish;

  if (!isObject(json)) {
    return '';
  }
  status = String(json.status || '');
  details = json.incomplete_details;
  finish = getFinishReason(json);

  if (typeof json.stop_reason === 'string' && json.stop_reason === 'max_tokens') {
    return 'max_tokens';
  }
  if (finish === 'length' || finish === 'max_tokens' || finish === 'max_output_tokens') {
    return finish;
  }
  if (status !== 'incomplete') {
    return '';
  }
  if (details && typeof details.reason === 'string') {
    return trim(details.reason);
  }
  return '';
}

function thinkingPatterns() {
  var lt = String.fromCharCode(60);
  var gt = String.fromCharCode(62);
  var slash = String.fromCharCode(47);
  var open = lt + 'think' + gt;
  var close = lt + slash + 'think' + gt;

  return {
    block: new RegExp(open + '[\\s\\S]*?' + close, 'gi'),
    unclosed: new RegExp(open + '[\\s\\S]*$', 'gi'),
    close: new RegExp(close, 'gi'),
    blockSource: new RegExp(open + '([\\s\\S]*?)' + close, 'gi')
  };
}

function stripThinking(text) {
  var patterns = thinkingPatterns();

  return String(text || '')
    .replace(patterns.block, '')
    .replace(patterns.unclosed, '')
    .replace(patterns.close, '')
    .replace(/^\s+/, '');
}

function stripThinkingWrapper(text) {
  var value = stripThinking(text);
  var marker = '\n\nAnswer:\n';
  var index = value.indexOf(marker);
  var prefix = 'Thinking:\n';

  if (value.substring(0, prefix.length) === prefix && index !== -1) {
    return value.substring(index + marker.length);
  }
  return value;
}

function extractThinkingBlocks(text) {
  var thinking = '';
  var source = String(text || '');
  var pattern = thinkingPatterns().blockSource;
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
  var content = isObject(message) ? message.content : null;
  var contentType = content === null || content === undefined ? 'null' : typeof content;
  var contentLength = typeof content === 'string' ? content.length :
    (content && content.length ? content.length : 0);
  var reasoningLength = extractResponseThinking(json).length;

  return 'finish=' + getFinishReason(json) + ' contentType=' + contentType +
    ' contentLen=' + contentLength + ' reasoningLen=' + reasoningLength;
}

function findToolCalls(json) {
  var message;
  var output;
  var content;
  var i;
  var j;
  var parsed;
  var text;

  if (!isObject(json)) {
    return false;
  }
  if (isArray(json.tool_calls) && json.tool_calls.length) {
    return true;
  }
  if (isObject(json.function_call) && hasOwn(json.function_call, 'name')) {
    return true;
  }
  message = getChoiceMessage(json);
  if (isObject(message)) {
    if ((isArray(message.tool_calls) && message.tool_calls.length) ||
        (isObject(message.function_call) && hasOwn(message.function_call, 'name'))) {
      return true;
    }
  }
  output = json.output;
  if (isArray(output)) {
    for (i = 0; i < output.length; i += 1) {
      if (!isObject(output[i])) {
        continue;
      }
      if (output[i].type === 'function_call' || output[i].type === 'tool_use' ||
          output[i].type === 'tool_call' || output[i].type === 'custom_tool_call' ||
          output[i].type === 'mcp_call' || output[i].type === 'web_search_call') {
        return true;
      }
      if (hasOwn(output[i], 'name') &&
          (hasOwn(output[i], 'arguments') || hasOwn(output[i], 'input')) &&
          (hasOwn(output[i], 'call_id') || hasOwn(output[i], 'id'))) {
        return true;
      }
    }
  }
  content = json.content;
  if (isArray(content)) {
    for (i = 0; i < content.length; i += 1) {
      if (isObject(content[i])) {
        if (content[i].type === 'tool_use' || content[i].type === 'tool_call' ||
            content[i].type === 'function_call') {
          return true;
        }
        if (isArray(content[i].content)) {
          for (j = 0; j < content[i].content.length; j += 1) {
            if (isObject(content[i].content[j]) &&
                (content[i].content[j].type === 'tool_use' ||
                 content[i].content[j].type === 'tool_call' ||
                 content[i].content[j].type === 'function_call')) {
              return true;
            }
          }
        }
      }
    }
  } else if (isObject(content) &&
      (content.type === 'tool_use' || content.type === 'tool_call' ||
       content.type === 'function_call')) {
    return true;
  }
  text = trim(stripThinking(extractResponseText(json)));
  if (text.length > 7 && text.substring(0, 3) === '```') {
    var start = text.indexOf('\n');
    var end = text.lastIndexOf('```');
    if (start !== -1 && end > start) {
      text = trim(text.substring(start + 1, end));
    }
  }
  if (text.charAt(0) === '{' || text.charAt(0) === '[') {
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      parsed = null;
      var open = text.indexOf('{');
      var close = text.lastIndexOf('}');
      if (open !== -1 && close > open) {
        try {
          parsed = JSON.parse(text.substring(open, close + 1));
        } catch (e2) {}
      }
    }
    if (isObject(parsed) &&
        ((isArray(parsed.tool_calls) && parsed.tool_calls.length) ||
         (isObject(parsed.tool_call) && hasOwn(parsed.tool_call, 'name')) ||
         (isObject(parsed.function_call) && hasOwn(parsed.function_call, 'name')))) {
      return true;
    }
    if (isArray(parsed) && parsed.length) {
      for (var index = 0; index < parsed.length; index += 1) {
        if (isObject(parsed[index]) && typeof parsed[index].name === 'string' &&
            (hasOwn(parsed[index], 'arguments') || hasOwn(parsed[index], 'input'))) {
          return true;
        }
      }
    }
  }
  return false;
}

function hasAudioResponse(json) {
  var message;
  var output;
  var i;

  if (!isObject(json)) {
    return false;
  }
  if (hasOwn(json, 'audio') && json.audio !== null && json.audio !== undefined &&
      json.audio !== '' && json.audio !== false) {
    return true;
  }
  if (isArray(json.choices)) {
    for (i = 0; i < json.choices.length; i += 1) {
      if (!isObject(json.choices[i])) {
        continue;
      }
      message = json.choices[i].message || json.choices[i].delta;
      if (isObject(message) && hasOwn(message, 'audio') &&
          message.audio !== null && message.audio !== undefined &&
          message.audio !== '' && message.audio !== false) {
        return true;
      }
    }
  }
  if (isObject(json.message) && hasOwn(json.message, 'audio') &&
      json.message.audio !== null && json.message.audio !== undefined &&
      json.message.audio !== '' && json.message.audio !== false) {
    return true;
  }
  output = json.output;
  if (isArray(output)) {
    for (i = 0; i < output.length; i += 1) {
      if (isObject(output[i]) && (output[i].type === 'audio' ||
          (hasOwn(output[i], 'audio') && output[i].audio !== null &&
           output[i].audio !== undefined && output[i].audio !== '' &&
           output[i].audio !== false))) {
        return true;
      }
    }
  }
  return false;
}

function hasContentFilter(json) {
  var finish = String(getFinishReason(json) || '').toLowerCase();
  var stop = isObject(json) && typeof json.stop_reason === 'string' ?
    json.stop_reason.toLowerCase() : '';
  var reason = isObject(json) && isObject(json.incomplete_details) &&
    typeof json.incomplete_details.reason === 'string' ?
    json.incomplete_details.reason.toLowerCase() : '';

  if (finish === 'content_filter' || finish === 'safety' ||
      stop === 'content_filter' || stop === 'safety' || stop === 'refusal' ||
      reason === 'content_filter' || reason === 'safety' ||
      reason.indexOf('content_filter') !== -1 || reason.indexOf('safety') !== -1) {
    return true;
  }
  return false;
}

function isTokenExhausted(json) {
  var finish = String(getFinishReason(json) || '').toLowerCase();
  var stop = isObject(json) && typeof json.stop_reason === 'string' ?
    json.stop_reason.toLowerCase() : '';
  var reason = isObject(json) && isObject(json.incomplete_details) &&
    typeof json.incomplete_details.reason === 'string' ?
    json.incomplete_details.reason.toLowerCase() : '';

  if (finish === 'length' || finish === 'max_tokens' || finish === 'max_output_tokens') {
    return true;
  }
  if (stop === 'max_tokens' || stop === 'max_output_tokens') {
    return true;
  }
  if (reason === 'max_output_tokens' || reason === 'max_tokens' ||
      reason === 'length' || reason === 'token_limit') {
    return true;
  }
  return false;
}

function storableAssistantText(text) {
  var value = String(text || '');
  var notice = '\n\nResponse incomplete: continuation failed.';
  var trimmed;

  if (value.length > notice.length &&
      value.substring(value.length - notice.length) === notice) {
    value = value.substring(0, value.length - notice.length);
  }
  trimmed = trim(value);
  if (!trimmed) {
    return '';
  }
  if (trimmed === 'No response text.' || trimmed.indexOf('Response incomplete:') === 0) {
    return '';
  }
  return value;
}

function copyWithoutAudio(value, depth) {
  var result;
  var key;
  var i;

  if (depth > 32 || value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (isArray(value)) {
    result = [];
    for (i = 0; i < value.length; i += 1) {
      if (isObject(value[i]) && (value[i].type === 'input_audio' ||
          value[i].type === 'audio')) {
        continue;
      }
      result.push(copyWithoutAudio(value[i], depth + 1));
    }
    return result;
  }
  result = {};
  for (key in value) {
    if (hasOwn(value, key) && key !== 'audio' && key !== 'input_audio') {
      result[key] = copyWithoutAudio(value[key], depth + 1);
    }
  }
  return result;
}

function appendRecoveryInstruction(conversation, protocol, instruction) {
  var last = conversation.length ? conversation[conversation.length - 1] : null;

  if (last && last.role === 'user') {
    if (protocol === 'messages' && isArray(last.content)) {
      last.content.push({ type: 'text', text: instruction });
      return;
    }
    if (typeof last.content === 'string') {
      last.content += '\n\n' + instruction;
      return;
    }
  }
  conversation.push({ role: 'user', content: instruction });
}

function buildRecoveryConversation(conversation, protocol, partial) {
  var copy = copyWithoutAudio(conversation, 0);
  var result = [];

  if (!isArray(copy)) {
    copy = [];
  }
  for (var i = 0; i < copy.length; i += 1) {
    if (isObject(copy[i])) {
      result.push(copy[i]);
    }
  }
  if (partial) {
    result.push({ role: 'assistant', content: partial });
    appendRecoveryInstruction(result, protocol,
      'CONTINUE-ONLY RECOVERY. Continue the previous assistant answer from exactly where it stopped. Do not repeat preserved text. Do not call or request any tools. If more work would need a tool, state that no additional action was run.');
  } else {
    appendRecoveryInstruction(result, protocol,
      'FINAL-ANSWER-ONLY RECOVERY. Your previous response contained no final answer. Provide the final answer now. Do not call or request any tools. Never claim an action ran unless a recorded result proves it.');
  }
  return result;
}

function sanitizeRecoveredResponse(json, finalText, extra) {
  var clean = copyWithoutAudio(json, 0);
  var key;
  var i;

  function stripToolFields(value, depth) {
    var out;
    if (depth > 32 || value === null || value === undefined || typeof value !== 'object') {
      return value;
    }
    if (isArray(value)) {
      out = [];
      for (var index = 0; index < value.length; index += 1) {
        if (isObject(value[index]) && (value[index].type === 'function_call' ||
            value[index].type === 'tool_use' || value[index].type === 'tool_call' ||
            value[index].type === 'custom_tool_call' ||
            value[index].type === 'mcp_call')) {
          continue;
        }
        out.push(stripToolFields(value[index], depth + 1));
      }
      return out;
    }
    out = {};
    for (var name in value) {
      if (!hasOwn(value, name)) {
        continue;
      }
      if (name === 'tool_calls' || name === 'tool_call' || name === 'function_call') {
        continue;
      }
      out[name] = stripToolFields(value[name], depth + 1);
    }
    return out;
  }

  clean = stripToolFields(isObject(clean) ? clean : {}, 0);
  if (typeof finalText === 'string') {
    clean.output_text = finalText;
  }
  if (isArray(clean.choices)) {
    for (i = 0; i < clean.choices.length; i += 1) {
      if (isObject(clean.choices[i]) && clean.choices[i].finish_reason === 'tool_use') {
        clean.choices[i].finish_reason = 'stop';
      }
    }
  }
  if (clean.stop_reason === 'tool_use') {
    clean.stop_reason = 'end_turn';
  }
  if (extra) {
    for (key in extra) {
      if (hasOwn(extra, key)) {
        clean[key] = extra[key];
      }
    }
  }
  return clean;
}

function joinContinuation(partial, continuation) {
  partial = String(partial || '');
  continuation = String(continuation || '');
  if (!partial) {
    return continuation;
  }
  if (!continuation) {
    return partial;
  }
  if (continuation.indexOf(partial) === 0) {
    return continuation;
  }
  if (partial.indexOf(continuation) === 0) {
    return partial;
  }
  if (!/\s$/.test(partial) && !/^\s/.test(continuation) &&
      !/^[.,!?;:)\]}]/.test(continuation)) {
    return partial + ' ' + continuation;
  }
  return partial + continuation;
}

module.exports = {
  validateModelResponse: validateModelResponse,
  getChoiceMessage: getChoiceMessage,
  getFinishReason: getFinishReason,
  extractResponseText: extractResponseText,
  extractResponseThinking: extractResponseThinking,
  extractMessageThinking: extractMessageThinking,
  extractRefusal: extractRefusal,
  extractIncompleteReason: extractIncompleteReason,
  extractThinkingBlocks: extractThinkingBlocks,
  stripThinking: stripThinking,
  stripThinkingWrapper: stripThinkingWrapper,
  summarizeResponseShape: summarizeResponseShape,
  findToolCalls: findToolCalls,
  hasAudioResponse: hasAudioResponse,
  hasContentFilter: hasContentFilter,
  isTokenExhausted: isTokenExhausted,
  storableAssistantText: storableAssistantText,
  buildRecoveryConversation: buildRecoveryConversation,
  sanitizeRecoveredResponse: sanitizeRecoveredResponse,
  joinContinuation: joinContinuation
};
