// Responses and Chat Completions SSE are cumulative in XHR. Only parse complete events once.
var MAX_STREAM_ANSWER_CHARS = 6000;

function chatContentText(content) {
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

function hasOutputText(response) {
  var i;
  var j;
  var item;
  var part;
  var message;

  if (!response || typeof response !== 'object') {
    return false;
  }
  if (typeof response.output_text === 'string' && response.output_text) {
    return true;
  }
  if (response.choices && response.choices.length) {
    message = response.choices[0] && response.choices[0].message;
    if (message && chatContentText(message.content)) {
      return true;
    }
  }
  if (response.output && response.output.length) {
    for (i = 0; i < response.output.length; i += 1) {
      item = response.output[i] || {};
      if (item.content && item.content.length) {
        for (j = 0; j < item.content.length; j += 1) {
          part = item.content[j] || {};
          if (typeof part.text === 'string' && part.text) {
            return true;
          }
        }
      }
    }
  }
  if (response.content && response.content.length) {
    for (i = 0; i < response.content.length; i += 1) {
      item = response.content[i] || {};
      if (item.type === 'text' && typeof item.text === 'string' && item.text) {
        return true;
      }
    }
  }
  return false;
}

function copyObject(source) {
  var result = {};
  var key;
  if (!source || typeof source !== 'object') {
    return result;
  }
  for (key in source) {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      result[key] = source[key];
    }
  }
  return result;
}

function create(onText, protocol) {
  var offset = 0;
  var answer = '';
  var emitted = 0;
  var response = null;
  var failed = false;
  var sawChat = false;
  var sawResponses = false;
  var sawTerminal = false;
  var chatDone = false;
  var chatFinishReason = '';
  var usage = null;
  var mode = protocol === 'chat' || protocol === 'responses' ? protocol : '';

  function appendAnswer(text) {
    if (typeof text !== 'string' || !text) {
      return;
    }
    if (answer.length < MAX_STREAM_ANSWER_CHARS) {
      answer += text.substring(0, MAX_STREAM_ANSWER_CHARS - answer.length);
    }
  }

  function mergeUsage(value) {
    var key;
    var target;
    if (!value || typeof value !== 'object') {
      return;
    }
    target = usage || {};
    for (key in value) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        target[key] = value[key];
      }
    }
    usage = target;
  }

  function handleChatChunk(event) {
    var choices = event.choices;
    var i;
    var choice;
    var delta;
    var text;

    sawChat = true;
    if (!mode) {
      mode = 'chat';
    }
    if (event.usage) {
      mergeUsage(event.usage);
    }
    if (!choices || !choices.length) {
      return;
    }
    for (i = 0; i < choices.length; i += 1) {
      choice = choices[i] || {};
      delta = choice.delta;
      if (delta) {
        text = chatContentText(delta.content);
        if (text) {
          appendAnswer(text);
        }
      } else if (choice.message && !answer) {
        text = chatContentText(choice.message.content);
        if (text) {
          appendAnswer(text);
        }
      }
      if (choice.finish_reason !== undefined && choice.finish_reason !== null &&
          choice.finish_reason !== '') {
        chatFinishReason = String(choice.finish_reason);
      }
    }
  }

  function handleResponseEvent(event) {
    if (event.type === 'response.output_text.delta') {
      if (typeof event.delta === 'string') {
        appendAnswer(event.delta);
      }
      return;
    }
    if (event.type === 'response.output_text.done' && typeof event.text === 'string') {
      if (!answer) {
        appendAnswer(event.text);
      }
      return;
    }
    if (event.type === 'response.completed' || event.type === 'response.incomplete' ||
        event.type === 'response.done') {
      sawTerminal = true;
      if (event.response && typeof event.response === 'object') {
        response = event.response;
        if (event.response.usage) {
          mergeUsage(event.response.usage);
        }
      } else if (event.object === 'response') {
        response = event;
        if (event.usage) {
          mergeUsage(event.usage);
        }
      } else {
        response = {};
      }
      return;
    }
    if (event.object === 'response' && !event.choices) {
      sawTerminal = true;
      response = event;
      if (event.usage) {
        mergeUsage(event.usage);
      }
    }
  }

  function handleEvent(event) {
    if (!event || typeof event !== 'object') {
      return;
    }
    if (event.error || event.type === 'error' || event.type === 'response.failed') {
      failed = true;
      return;
    }
    if (event.choices && event.choices.length) {
      handleChatChunk(event);
      return;
    }
    if (event.type || event.object === 'response') {
      sawResponses = true;
      if (!mode) {
        mode = 'responses';
      }
      if (event.usage) {
        mergeUsage(event.usage);
      }
      handleResponseEvent(event);
      return;
    }
    if (mode === 'chat') {
      handleChatChunk(event);
    } else if (mode === 'responses') {
      handleResponseEvent(event);
    }
  }

  function finalize() {
    var result;
    var message;
    if (failed) {
      return null;
    }
    if (mode === 'chat' || sawChat) {
      if (!chatDone && !chatFinishReason) {
        return null;
      }
      if (!answer && !chatFinishReason) {
        return null;
      }
      message = { role: 'assistant', content: answer };
      result = {
        object: 'chat.completion',
        choices: [{
          index: 0,
          message: message,
          finish_reason: chatFinishReason || 'stop'
        }]
      };
      if (usage) {
        result.usage = usage;
      }
      return result;
    }
    if (sawResponses || mode === 'responses') {
      if (!sawTerminal) {
        return null;
      }
      if (!response || typeof response !== 'object') {
        response = {};
      }
      if (!hasOutputText(response) && answer) {
        response = copyObject(response);
        response.output_text = answer;
      }
      if (usage && !response.usage) {
        response = copyObject(response);
        response.usage = usage;
      }
      return response;
    }
    return null;
  }

  function read(source, final) {
    var boundary = /\r?\n\r?\n/g;
    var match;
    var data;
    var event;
    var lines;
    var i;

    if (failed || typeof source !== 'string' || source.length < offset) {
      return null;
    }
    boundary.lastIndex = offset;
    while ((match = boundary.exec(source))) {
      lines = source.substring(offset, match.index).split(/\r?\n/);
      data = [];
      for (i = 0; i < lines.length; i += 1) {
        if (lines[i].indexOf('data:') === 0) {
          data.push(lines[i].substring(5));
        }
      }
      data = data.join('\n').trim();
      offset = boundary.lastIndex;
      if (!data) {
        continue;
      }
      if (data === '[DONE]') {
        chatDone = true;
        sawChat = true;
        if (!mode) {
          mode = 'chat';
        }
        continue;
      }
      try {
        event = JSON.parse(data);
      } catch (e) {
        failed = true;
        return null;
      }
      handleEvent(event);
      if (failed) {
        return null;
      }
    }
    // Avoid sending partial markup, reasoning blocks, or a trailing surrogate.
    if (!final && !response && !sawTerminal && !chatDone &&
        answer.length - emitted >= (emitted ? 240 : 32) &&
        !/[<*]|[\ud800-\udbff]$/.test(answer)) {
      emitted = answer.length;
      if (typeof onText === 'function') {
        onText(answer);
      }
    }
    if (final) {
      return finalize();
    }
    return response || undefined;
  }

  return { read: read };
}

module.exports = { create: create };
