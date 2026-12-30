var common = require('./settings');

function normalizeMessage(message) {
  if (!message) {
    return null;
  }
  if (message.role !== 'user' && message.role !== 'assistant') {
    return null;
  }
  return {
    role: message.role,
    content: common.truncate(String(message.content || ''), common.MAX_CHAT_HISTORY_MESSAGE_CHARS)
  };
}

function normalizeMessages(messages) {
  var result = [];
  var i;
  var message;

  messages = messages || [];
  for (i = 0; i < messages.length; i += 1) {
    message = normalizeMessage(messages[i]);
    if (message) {
      result.push(message);
    }
  }

  return result;
}

function messageChars(message) {
  return String((message && message.content) || '').length;
}

function historyTotalChars(history) {
  var total = 0;
  var i;

  history = history || [];
  for (i = 0; i < history.length; i += 1) {
    total += messageChars(history[i]);
  }

  return total;
}

function nextGroupSize(history, start) {
  if (start + 1 < history.length &&
      history[start] && history[start].role === 'user' &&
      history[start + 1] && history[start + 1].role === 'assistant') {
    return 2;
  }
  return 1;
}

function trimStart(history) {
  var start = 0;
  var count = history.length;
  var total = historyTotalChars(history);
  var size;
  var i;

  while (count > 0 &&
      (count > common.MAX_CHAT_HISTORY_MESSAGES ||
       (count >= 2 && total > common.MAX_CHAT_HISTORY_TOTAL_CHARS))) {
    size = nextGroupSize(history, start);
    if (start + size > history.length) {
      size = history.length - start;
    }
    for (i = 0; i < size; i += 1) {
      total -= messageChars(history[start + i]);
    }
    start += size;
    count -= size;
  }

  return start;
}

function trimHistoryByCountAndChars(history) {
  var start;

  if (!history || !history.length) {
    return history;
  }
  start = trimStart(history);
  if (start > 0) {
    history.splice(0, start);
  }
  return history;
}

function isBlankAssistant(message) {
  return message && message.role === 'assistant' && common.trim(message.content) === '';
}

function filterLiveMessages(messages) {
  var result = [];
  var i;
  var message;

  for (i = 0; i < messages.length; i += 1) {
    message = messages[i];
    if (isBlankAssistant(message)) {
      if (result.length && result[result.length - 1].role === 'user') {
        result.pop();
      }
      continue;
    }
    result.push(message);
  }

  return result;
}

function copyChatHistory(messages) {
  var normalized = filterLiveMessages(normalizeMessages(messages));
  var start = trimStart(normalized);

  return start > 0 ? normalized.slice(start) : normalized;
}

function copyLegacyMessages(messages) {
  var result = normalizeMessages(messages);

  while (result.length > common.MAX_CHAT_HISTORY_MESSAGES) {
    result.splice(0, 2);
  }

  return result;
}

module.exports = {
  normalizeMessage: normalizeMessage,
  normalizeMessages: normalizeMessages,
  historyTotalChars: historyTotalChars,
  trimHistoryByCountAndChars: trimHistoryByCountAndChars,
  copyChatHistory: copyChatHistory,
  copyLegacyMessages: copyLegacyMessages
};
