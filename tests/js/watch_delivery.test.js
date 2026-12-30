'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var path = require('node:path');
var createFakePebble = require('./helpers/fake_pebble');
var installFakeTimers = require('./helpers/fake_timers');
var FakeLocalStorage = require('./helpers/fake_local_storage');
var load = require('./helpers/load_with_stubs');

var watchPath = path.resolve(__dirname, '../../src/pkjs/watch');
var settingsPath = path.resolve(__dirname, '../../src/pkjs/settings');

function freshWatch(options) {
  options = options || {};
  global.Pebble = createFakePebble(options);
  if (options.storage) {
    global.localStorage = new FakeLocalStorage(options.storage);
  } else {
    delete global.localStorage;
  }
  load.clearModule(settingsPath);
  if (options.storage) {
    require(settingsPath).loadSettings();
  }
  load.clearModule(watchPath);
  return require(watchPath);
}

function joinChunks(pebble) {
  return pebble.messages.filter(function(message) {
    return message.ResponseChunk !== undefined;
  }).map(function(message) {
    return message.ResponseChunk;
  }).join('');
}

function activeTimer(timers, delay) {
  var matches = timers.timers.filter(function(timer) {
    return timer.delay === delay && !timer.cleared;
  });
  return matches.length ? matches[matches.length - 1] : null;
}

function runTimer(timers, delay) {
  var timer = activeTimer(timers, delay);
  assert.ok(timer, 'expected active timer for ' + delay + 'ms');
  timers.run(timer.id);
}

test.afterEach(function() {
  delete global.Pebble;
  delete global.localStorage;
  load.clearModule(watchPath);
  load.clearModule(settingsPath);
});

test('streaming previews coalesce while busy and final response resumes once', function() {
  var watch = freshWatch({ manualSends: true });
  var completions = [];

  watch.beginRequestLifecycle(1);
  watch.sendMessage({ RequestId: 1, ProgressText: 'Working' });
  global.Pebble.flushNextSend();

  watch.previewResponse(1, { FontSize: 18 }, 'First');
  assert.equal(global.Pebble.messages.at(-1).ResponseReset, 1, 'preview reset is in flight');
  watch.previewResponse(1, { FontSize: 18 }, 'First Second');
  watch.previewResponse(1, { FontSize: 18 }, 'First Second Third');
  global.Pebble.flushNextSend();
  assert.equal(global.Pebble.messages.at(-1).ResponseChunk, 'First Second Third',
    'latest preview replaces coalesced intermediate previews');

  watch.sendResponse(1, { FontSize: 18 }, 'First Second Third Final', function(error) {
    completions.push(error);
  });
  while (global.Pebble.pendingSendCount()) {
    global.Pebble.flushNextSend();
  }

  var chunks = global.Pebble.messages.filter(function(message) {
    return message.ResponseChunk !== undefined;
  });
  assert.deepEqual(chunks.map(function(message) { return message.ResponseChunkIndex; }), [0, 1]);
  assert.equal(chunks.map(function(message) { return message.ResponseChunk; }).join(''),
    'First Second Third Final');
  assert.equal(global.Pebble.messages.filter(function(message) {
    return message.ResponseDone === 1;
  }).length, 1);
  assert.deepEqual(completions, [null]);
});

test('failed preview defers to the authoritative final response', function() {
  var timers = installFakeTimers();
  try {
    var watch = freshWatch({ manualSends: true });
    var completions = [];
    watch.beginRequestLifecycle(2);
    watch.previewResponse(2, { FontSize: 18 }, 'Broken preview');
    var attempt;
    for (attempt = 0; attempt < 3; attempt += 1) {
      global.Pebble.flushNextSend({ error: 'offline' });
      if (attempt < 2) { runTimer(timers, 100); }
    }
    assert.deepEqual(global.Pebble.messages.filter(function(message) {
      return message.ResponseReset === 1 && Number(message.RequestId) === 2;
    }).length, 3, 'preview reset exhausted retries');

    watch.sendResponse(2, { FontSize: 18 }, 'Authoritative answer', function(error) {
      completions.push(error);
    });
    while (global.Pebble.pendingSendCount()) {
      global.Pebble.flushNextSend();
    }
    assert.equal(joinChunks(global.Pebble), 'Authoritative answer');
    assert.equal(global.Pebble.messages.at(-1).ResponseDone, 1);
    assert.deepEqual(completions, [null]);
  } finally {
    timers.restore();
  }
});

test('stuck AppMessage watchdog advances retries and ignores late callbacks', function() {
  var timers = installFakeTimers();
  try {
    var watch = freshWatch({ manualSends: true });
    var completions = [];
    watch.beginRequestLifecycle(3);
    watch.sendMessage({ RequestId: 3, ResponseChunkIndex: 0, ResponseChunk: 'A' }, function() {
      completions.push('ok');
    }, function(error) {
      completions.push(error);
    });
    assert.equal(global.Pebble.messages.length, 1);

    runTimer(timers, 5000);
    runTimer(timers, 100);
    assert.equal(global.Pebble.messages.length, 2, 'watchdog retries the same message');
    global.Pebble.flushNextSend();
    assert.deepEqual(completions, [], 'late success from timed-out attempt is ignored');
    assert.equal(global.Pebble.pendingSendCount(), 1, 'retry attempt remains in flight');

    runTimer(timers, 5000);
    runTimer(timers, 100);
    global.Pebble.flushNextSend();
    assert.deepEqual(completions, [], 'late failure from previous attempt is ignored');

    runTimer(timers, 5000);
    assert.equal(completions.length, 1);
    assert.ok(completions[0] && completions[0].error, 'exhausted watchdog attempt fails once');
    global.Pebble.flushNextSend();
    assert.equal(completions.length, 1, 'last late callback cannot settle twice');
  } finally {
    timers.restore();
  }
});

test('watchdog fail-closed settles approval and ignores late decision', function() {
  var timers = installFakeTimers();
  try {
    var watch = freshWatch({ manualSends: true });
    var result = null;
    watch.beginRequestLifecycle(4);
    watch.requestActionApproval({
      plugin: 'abcdefab-cdef-abcd-efab-cdefabcdefab',
      pluginName: 'Fixture',
      action: 'setMode',
      args: {}
    }, 4, function(error, approved) {
      result = [error, approved];
    });
    assert.equal(global.Pebble.messages[0].ApprovalRequest, 1);
    runTimer(timers, 5000);
    runTimer(timers, 100);
    runTimer(timers, 5000);
    runTimer(timers, 100);
    runTimer(timers, 5000);
    assert.ok(result && /Could not send watch confirmation/.test(result[0]));
    assert.equal(result[1], false);
    assert.equal(watch.handleActionApprovalResponse({
      RequestId: 4,
      ApprovalId: global.Pebble.messages[0].ApprovalId,
      ApprovalDecision: 1
    }), false);
  } finally {
    timers.restore();
  }
});

test('answer priority trims reasoning and distinguishes display and generation truncation', function() {
  var watch = freshWatch();
  var text = 'Thinking:\n' + new Array(3001).join('r') + '\n\nAnswer:\n**FINAL ANSWER**';
  var metadata = null;
  var completed = null;

  watch.beginRequestLifecycle(5);
  watch.sendResponse(5, { FontSize: 28 }, text, function(error, info) {
    completed = error;
    metadata = info;
  });
  var output = joinChunks(global.Pebble);
  var noticeIndex = output.indexOf('\n\n[Truncated]');
  assert.ok(output.length <= 2400);
  assert.ok(output.indexOf('Thinking:') !== -1);
  assert.ok(output.indexOf('\n\nAnswer:\n\u0001FINAL ANSWER\u0002') !== -1,
    'final answer remains intact');
  assert.ok(noticeIndex !== -1);
  assert.equal(output.substring(noticeIndex), '\n\n[Truncated]');
  var beforeNotice = output.substring(0, noticeIndex);
  assert.equal(beforeNotice.split('\u0001').length, beforeNotice.split('\u0002').length,
    'bold markers close before notice');
  assert.equal(beforeNotice.split('\u0005').length, beforeNotice.split('\u0006').length,
    'thinking markers close before notice');
  assert.equal(completed, null);
  assert.equal(metadata.displayTruncated, true);
  assert.equal(metadata.generationTruncated, false);
  assert.equal(metadata.reasoningTrimmed, true);
  assert.equal(metadata.answerTruncated, false);

  var generated = watch.formatResponseForWatch('plain', 2400, { generationTruncated: true });
  assert.equal(generated.displayTruncated, false);
  assert.equal(generated.generationTruncated, true);
});

test('sendAudioReady sends standalone reply after text delivery with playback settings', function() {
  var watch = freshWatch({
    storage: { 'llm_thing_settings': JSON.stringify({ ConfirmPlayback: true, PlaybackVolume: 75 }) }
  });
  var bytes = new Uint8Array(400);
  var sent;

  watch.beginRequestLifecycle(6);
  watch.sendResponse(6, { FontSize: 18 }, 'Hello');
  assert.equal(global.Pebble.messages.at(-1).ResponseDone, 1);
  assert.equal(global.Pebble.messages.at(-1).AudioReply, undefined);
  assert.equal(watch.sendAudioReady(6, bytes), true);
  sent = global.Pebble.messages.at(-1);
  assert.equal(sent.RequestId, 6);
  assert.equal(sent.AudioReply, 400);
  assert.equal(sent.ConfirmPlayback, 1);
  assert.equal(sent.PlaybackVolume, 75);
  assert.equal(sent.ResponseDone, undefined);

  watch.sendAudioBlock(6, 0);
  assert.equal(global.Pebble.messages.at(-1).AudioOffset, 0);
  assert.equal(global.Pebble.messages.at(-1).AudioBytes.length, 400);
});

test('sendAudioReady before delivery waits for text and cancellation preserves tracked speech abort', function() {
  var watch = freshWatch({
    storage: { 'llm_thing_settings': JSON.stringify({ ConfirmPlayback: false, PlaybackVolume: 45 }) }
  });
  var bytes = new Uint8Array(100);
  var xhr = { aborted: 0, abort: function() { this.aborted += 1; } };

  watch.beginRequestLifecycle(7);
  assert.equal(watch.sendAudioReady(7, bytes), true);
  assert.equal(global.Pebble.messages.length, 0, 'audio waits until text is delivered');
  watch.sendResponse(7, { FontSize: 18 }, 'Hello');
  assert.equal(global.Pebble.messages.filter(function(message) {
    return message.ResponseDone === 1;
  }).length, 1);
  assert.equal(global.Pebble.messages.at(-1).RequestId, 7);
  assert.equal(global.Pebble.messages.at(-1).AudioReply, 100);
  assert.equal(global.Pebble.messages.at(-1).ConfirmPlayback, 0);
  assert.equal(global.Pebble.messages.at(-1).PlaybackVolume, 45);
  assert.equal(global.Pebble.messages.filter(function(message) {
    return message.ResponseDone === 1 && message.AudioReply !== undefined;
  }).length, 0);

  watch.finishRequestLifecycle(7);
  assert.equal(watch.trackXhr(7, xhr), true, 'speech XHR can be reattached after text delivery');
  assert.equal(watch.cancelRequestLifecycle(7), true);
  assert.equal(xhr.aborted, 1);
  assert.equal(watch.sendAudioReady(7, bytes), false);
});

test('provider-change error only bypasses stale guard as the fixed terminal packet while inactive', function() {
  var watch = freshWatch({ manualSends: true });

  watch.beginRequestLifecycle(8);
  watch.cancelRequestLifecycle(8);
  assert.equal(watch.isCurrentRequest(8), false);
  assert.equal(watch.sendMessage({
    RequestId: 8, ResponseError: 'Provider changed. Start a new request.', RetryAvailable: 0
  }), false, 'normal stale packet remains blocked');
  assert.equal(watch.sendMessage({
    RequestId: 8, ResponseError: 'other', RetryAvailable: 0
  }, null, null, { providerChangeError: true }), false, 'option cannot bypass with other payload');
  assert.equal(watch.sendProviderChangeError(8), true);
  assert.equal(watch.isCurrentRequest(8), false, 'provider change does not reactivate request');
  assert.deepEqual(global.Pebble.messages.at(-1), {
    RequestId: 8,
    ResponseError: 'Provider changed. Start a new request.',
    RetryAvailable: 0
  });

  watch.beginRequestLifecycle(9);
  watch.sendMessage({ RequestId: 9, Hold: 1 });
  watch.cancelRequestLifecycle(9);
  watch.sendProviderChangeError(9);
  watch.beginRequestLifecycle(10);
  while (global.Pebble.pendingSendCount()) {
    global.Pebble.flushNextSend();
  }
  assert.equal(global.Pebble.messages.some(function(message) {
    return Number(message.RequestId) === 9 && message.ResponseError;
  }), false, 'provider-change packet is dropped when a newer request starts');
});

test('metrics are isolated per request and only emitted for instrumented requests', function() {
  var watch = freshWatch({
    storage: { 'llm_thing_settings': JSON.stringify({ PerformanceDiagnostics: true }) }
  });
  var originalLog = console.log;
  var logs = [];
  try {
    console.log = function(message) { logs.push(String(message)); };
    watch.beginRequestLifecycle(11);
    watch.startMetrics(11);
    watch.progressStart(11, 'Working', '');
    assert.equal(global.Pebble.messages.at(-1).PerformanceDiagnostics, 1);

    watch.beginRequestLifecycle(12);
    watch.progressStart(12, 'Working', '');
    assert.equal(global.Pebble.messages.at(-1).PerformanceDiagnostics, undefined,
      'uninstrumented request does not borrow previous metrics');
    watch.startMetrics(12);
    watch.progressSet(12, 'Step', '');
    assert.equal(global.Pebble.messages.at(-1).PerformanceDiagnostics, 1);

    watch.finishRequestLifecycle(11);
    watch.finishRequestLifecycle(12);
    assert.ok(logs.some(function(line) {
      return line.indexOf('performance request=11 ') !== -1 && line.indexOf('messages=1') !== -1;
    }), 'request 11 metrics logged with its own message count');
    assert.ok(logs.some(function(line) {
      return line.indexOf('performance request=12 ') !== -1 && line.indexOf('messages=1') !== -1;
    }), 'request 12 metrics logged independently');
  } finally {
    console.log = originalLog;
  }
});

test('cancel drops queued progress and rejects stale progress after new request', function() {
  var watch = freshWatch({ manualSends: true });

  watch.beginRequestLifecycle(13);
  watch.sendMessage({ RequestId: 13, Hold: 1 });
  watch.progressStart(13, 'Old progress', 'old detail');
  assert.equal(watch.cancelRequestLifecycle(13), true);
  watch.progressSet(13, 'Stale progress', '');
  watch.beginRequestLifecycle(14);
  watch.progressStart(14, 'New progress', '');
  while (global.Pebble.pendingSendCount()) {
    global.Pebble.flushNextSend();
  }
  assert.equal(global.Pebble.messages.some(function(message) {
    return message.ProgressText === 'Old progress' || message.ProgressText === 'Stale progress';
  }), false);
  assert.equal(global.Pebble.messages.some(function(message) {
    return message.RequestId === 14 && message.ProgressText === 'New progress';
  }), true);

  watch.beginRequestLifecycle(15);
  watch.progressStart(15, 'Done progress', '');
  watch.finishRequestLifecycle(15);
  watch.progressSet(15, 'Late progress', '');
  assert.equal(global.Pebble.messages.some(function(message) {
    return message.ProgressText === 'Late progress';
  }), false, 'progress cannot restart after finish lifecycle');
});
