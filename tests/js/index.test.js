'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var path = require('node:path');
var createFakePebble = require('./helpers/fake_pebble');
var load = require('./helpers/load_with_stubs');
var indexPath = path.resolve(__dirname, '../../src/pkjs/index');

function createHarness(options) {
  options = options || {};
  global.Pebble = createFakePebble();
  var currentSettings = options.settings || {
    FontSize: 18,
    PreserveChats: true
  };
  var settings = {
    DEFAULT_SETTINGS: currentSettings,
    saved: [],
    loadSettings: function() { return currentSettings; },
    saveSettings: function(value) { settings.saved.push(value); },
    extend: function(base, value) {
      var result = {};
      Object.keys(base).forEach(function(key) { result[key] = base[key]; });
      Object.keys(value || {}).forEach(function(key) { result[key] = value[key]; });
      return result;
    },
    logDebug: function() {}
  };
  var watch = {
    calls: [],
    syncWatchSettings: function(value, force) { watch.calls.push(['sync', value, force]); },
    handleHealthInfoResponse: function(value) { watch.calls.push(['health', value]); },
    handleActionApprovalResponse: function(value) { watch.calls.push(['action-approval', value]); },
    sendPastChatsError: function(value) { watch.calls.push(['list-error', value]); },
    sendPastChats: function(value) { watch.calls.push(['list', value]); },
    sendPastChatTranscript: function(value) { watch.calls.push(['transcript', value]); },
    sendPastChatDeleted: function(value) { watch.calls.push(['deleted', value]); }
  };
  var model = {
    calls: [],
    resetChatHistory: function() { model.calls.push(['reset']); },
    listSavedChats: function() { return [{ id: 'one' }]; },
    loadSavedChat: function(id) { return id === 'one' ? { id: 'one', messages: [] } : null; },
    deleteSavedChat: function(id) { model.calls.push(['delete', id]); },
    deleteAllSavedChats: function() { model.calls.push(['delete-all']); },
    requestCompletion: function(id, text) { model.calls.push(['request', id, text]); },
    cancelCompletion: function(id) { model.calls.push(['cancel', id]); },
    retryCompletion: function(id, failedId) { model.calls.push(['retry', id, failedId]); }
  };
  var tools = {
    warmCalls: [],
    warmMcpTools: function(value) { tools.warmCalls.push(value); }
  };
  load.loadWithStubs(indexPath, {
    './config_bridge': function() {},
    './settings': settings,
    './tools': tools,
    './watch': watch,
    './model': model
  });
  return { settings: settings, watch: watch, model: model, tools: tools };
}

test.afterEach(function() {
  delete global.Pebble;
  load.clearModule(indexPath);
});

test('startup resets the conversation, syncs the watch and warms MCP', function() {
  var harness = createHarness();
  global.Pebble.emit('ready');
  assert.deepEqual(harness.model.calls, [['reset']]);
  assert.equal(harness.watch.calls[0][0], 'sync');
  assert.equal(harness.watch.calls[0][2], true, 'startup always performs full settings sync');
  assert.deepEqual(harness.tools.warmCalls, [harness.settings.loadSettings()]);
});

test('appmessage routes reset, request, saved chat, delete, and health flows', function() {
  var harness = createHarness();

  global.Pebble.emit('appmessage', { payload: { ChatReset: 1, RequestId: 7, RequestText: 'Hello' } });
  global.Pebble.emit('appmessage', { payload: { PastChatsRequest: 1 } });
  global.Pebble.emit('appmessage', { payload: { PastChatLoad: 'one' } });
  global.Pebble.emit('appmessage', { payload: { PastChatDelete: 'one' } });
  global.Pebble.emit('appmessage', { payload: {
    RequestId: 7,
    HealthSummaryRequest: 2,
    HealthSummaryJson: '{}'
  } });

  assert.deepEqual(harness.model.calls.slice(0, 2), [['reset'], ['request', 7, 'Hello']]);
  assert.ok(harness.watch.calls.some(function(call) { return call[0] === 'list'; }));
  assert.ok(harness.watch.calls.some(function(call) { return call[0] === 'transcript'; }));
  assert.ok(harness.watch.calls.some(function(call) { return call[0] === 'deleted'; }));
  assert.ok(harness.watch.calls.some(function(call) { return call[0] === 'health'; }));
});

test('appmessage routes cancel and safe retry request ids', function() {
  var harness = createHarness();

  global.Pebble.emit('appmessage', { payload: { RequestId: 42, RequestCancel: 1 } });
  global.Pebble.emit('appmessage', { payload: { RequestId: 43, RequestRetry: 42 } });

  assert.deepEqual(harness.model.calls, [['cancel', 42], ['retry', 43, 42]]);
});

test('approval decisions including zero and malformed values route to watch validation', function() {
  var harness = createHarness();
  var denied = { RequestId: 12, ApprovalId: 4, ApprovalDecision: 0 };
  var malformed = { RequestId: 'bad', ApprovalId: null, ApprovalDecision: 'maybe' };
  global.Pebble.emit('appmessage', { payload: denied });
  global.Pebble.emit('appmessage', { payload: malformed });
  assert.deepEqual(harness.watch.calls, [
    ['action-approval', denied],
    ['action-approval', malformed]
  ]);
});

test('saved-chat requests reject disabled preservation and missing chats', function() {
  var harness = createHarness({ settings: { PreserveChats: false } });

  global.Pebble.emit('appmessage', { payload: { PastChatsRequest: 1 } });
  global.Pebble.emit('appmessage', { payload: { PastChatLoad: 'missing' } });

  assert.deepEqual(harness.watch.calls, [
    ['list-error', 'Enable Preserve Chats in settings.'],
    ['list-error', 'Enable Preserve Chats in settings.']
  ]);
});

test('token-only health responses route to missing-data handling', function() {
  var harness = createHarness();

  global.Pebble.emit('appmessage', { payload: { RequestId: 7, HealthSummaryRequest: 2 } });

  assert.deepEqual(harness.watch.calls, [['health', { RequestId: 7, HealthSummaryRequest: 2 }]]);
});
