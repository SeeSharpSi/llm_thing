'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var path = require('node:path');
var FakeLocalStorage = require('./helpers/fake_local_storage');
var load = require('./helpers/load_with_stubs');

var conversationPath = path.resolve(__dirname, '../../src/pkjs/conversation');
var storePath = path.resolve(__dirname, '../../src/pkjs/chat_store');

function freshConversation() {
  load.clearModule(conversationPath);
  return require(conversationPath);
}

test.afterEach(function() {
  delete global.localStorage;
  load.clearModule(storePath);
  load.clearModule(conversationPath);
});

test('normalizeMessages keeps valid roles, stringifies content, and preserves empty assistant turns', function() {
  var conversation = freshConversation();
  var longText = new Array(3100).join('x');
  var normalized = conversation.normalizeMessages([
    { role: 'system', content: 'ignored' },
    { role: 'user', content: 123 },
    { role: 'assistant', content: '' },
    null,
    { role: 'assistant', content: longText }
  ]);

  assert.deepEqual(normalized.slice(0, 3), [
    { role: 'user', content: '123' },
    { role: 'assistant', content: '' },
    { role: 'assistant', content: new Array(2998).join('x') + '...' }
  ]);
  assert.equal(normalized.length, 3);
  assert.equal(normalized[2].content.length, 3000);
});

test('live history evicts oldest whole pairs under the total character budget', function() {
  var conversation = freshConversation();
  var big = new Array(3001).join('a');
  var messages = [
    { role: 'user', content: 'q0' },
    { role: 'assistant', content: '' }
  ];
  var i;

  for (i = 1; i <= 4; i += 1) {
    messages.push({ role: 'user', content: 'q' + i });
    messages.push({ role: 'assistant', content: big });
  }

  var copied = conversation.copyChatHistory(messages);

  assert.deepEqual(copied.map(function(message) { return message.content; }), [
    'q2', big, 'q3', big, 'q4', big
  ]);
  assert.ok(conversation.historyTotalChars(copied) <= 12000);
});

test('live copies handle an empty assistant turn without splitting adjacent pairs', function() {
  var conversation = freshConversation();
  var messages = [{ role: 'assistant', content: '' }];
  var i;

  for (i = 0; i < 8; i += 1) {
    messages.push({ role: 'user', content: 'q' + i });
    messages.push({ role: 'assistant', content: 'a' + i });
  }

  var copied = conversation.copyChatHistory(messages);

  assert.equal(copied.length, 16);
  assert.deepEqual(copied.map(function(message) { return message.role; }), [
    'user', 'assistant', 'user', 'assistant', 'user', 'assistant', 'user', 'assistant',
    'user', 'assistant', 'user', 'assistant', 'user', 'assistant', 'user', 'assistant'
  ]);
  assert.deepEqual(copied[0], { role: 'user', content: 'q0' });
  assert.deepEqual(copied[1], { role: 'assistant', content: 'a0' });
  assert.deepEqual(copied[15], { role: 'assistant', content: 'a7' });
});

test('live copies drop blank assistant turns with paired user while archive keeps them', function() {
  var conversation = freshConversation();
  var legacy = [
    { role: 'user', content: 'q0' },
    { role: 'assistant', content: 'a0' },
    { role: 'user', content: 'legacy prompt' },
    { role: 'assistant', content: '' },
    { role: 'user', content: 'q2' },
    { role: 'assistant', content: 'a2' },
    { role: 'user', content: 'whitespace prompt' },
    { role: 'assistant', content: '   \n' },
    { role: 'user', content: 'q4' },
    { role: 'assistant', content: 'a4' }
  ];
  var live = conversation.copyChatHistory(legacy);
  var archived = conversation.copyLegacyMessages(legacy);

  assert.deepEqual(live, [
    { role: 'user', content: 'q0' },
    { role: 'assistant', content: 'a0' },
    { role: 'user', content: 'q2' },
    { role: 'assistant', content: 'a2' },
    { role: 'user', content: 'q4' },
    { role: 'assistant', content: 'a4' }
  ]);
  assert.deepEqual(archived, legacy);
});

test('trimHistoryByCountAndChars enforces count and total budgets in one in-place pass', function() {
  var conversation = freshConversation();
  var big = new Array(3001).join('t');
  var messages = [];
  var i;
  var history;

  for (i = 0; i < 10; i += 1) {
    messages.push({ role: 'user', content: 'q' + i });
    messages.push({ role: 'assistant', content: big });
  }
  history = messages.slice();

  var result = conversation.trimHistoryByCountAndChars(history);

  assert.equal(result, history);
  assert.deepEqual(history.map(function(message) { return message.content; }), [
    'q7', big, 'q8', big, 'q9', big
  ]);
});

test('saved archive legacy copy keeps count and per-message limits only', function() {
  var conversation = freshConversation();
  var big = new Array(3001).join('s');
  var messages = [];
  var i;

  for (i = 0; i < 10; i += 1) {
    messages.push({ role: 'user', content: big });
    messages.push({ role: 'assistant', content: big });
  }

  var copied = conversation.copyLegacyMessages(messages);

  assert.equal(copied.length, 16);
  assert.equal(copied[0].role, 'user');
  assert.equal(copied[0].content.length, 3000);
  assert.equal(conversation.historyTotalChars(copied), 48000);
});

test('saved chat store retains archive messages over the live total character budget', function() {
  var big = new Array(3001).join('s');
  var messages = [];
  var i;
  var store;
  var saved;
  var loaded;

  global.localStorage = new FakeLocalStorage();
  load.clearModule(storePath);
  store = require(storePath);
  for (i = 0; i < 10; i += 1) {
    messages.push({ role: 'user', content: big });
    messages.push({ role: 'assistant', content: big });
  }

  saved = store.saveChatHistory(null, messages);
  loaded = store.getChat(saved.id);

  assert.equal(loaded.messages.length, 16);
  assert.equal(loaded.messages[0].content.length, 3000);
  assert.equal(loaded.messages.reduce(function(total, message) {
    return total + message.content.length;
  }, 0), 48000);
});
