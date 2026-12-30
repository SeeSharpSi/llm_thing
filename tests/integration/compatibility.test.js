'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var FakeXMLHttpRequest = require('../js/helpers/fake_xhr');
var compat = require('./helpers/compatibility');

var createHarness = compat.createHarness;
var settingsHarness = compat.settingsHarness;
var saveSettings = compat.saveSettings;
var sendText = compat.sendText;
var flushManualSends = compat.flushManualSends;
var responseChunks = compat.responseChunks;
var responseText = compat.responseText;
var responseErrors = compat.responseErrors;

function providersFixture() {
  return [
    {
      id: 'p1', name: 'One', endpoint: 'https://one.invalid/v1/responses',
      apiKey: 'one-key', headers: [{ name: 'X-One', value: 'one' }], models: ['one-model']
    },
    {
      id: 'p2', name: 'Two', endpoint: 'https://two.invalid/v1/responses',
      apiKey: 'two-key', headers: [{ name: 'X-Two', value: 'two' }], models: ['two-model']
    }
  ];
}

function providerHarness(overrides) {
  return settingsHarness(Object.assign({
    ProvidersJson: JSON.stringify(providersFixture()),
    MainProviderId: 'p1',
    Model: 'one-model',
    Endpoint: 'https://one.invalid/v1/responses',
    ApiKey: 'one-key',
    PreserveChats: false,
    PebbleMemoryToolEnabled: false
  }, overrides || {}));
}

function parseBody(request) {
  return JSON.parse(request.body);
}

test('prose that mentions a memory save tool call never executes it', function() {
  var harness = settingsHarness({ PebbleMemoryToolEnabled: true, MaxToolCalls: 1 });
  var pebble = harness.pebble;
  pebble.emit('ready');
  sendText(pebble, 101, 'Explain memory tools');
  var request = FakeXMLHttpRequest.last();
  var body = parseBody(request);
  assert.ok(body.tools.some(function(tool) { return tool.name === 'pebble_memory_save'; }));

  var prose = 'A tool call looks like ' + JSON.stringify({
    tool_calls: [{ id: 'prose-1', name: 'pebble_memory_save', arguments: { text: 'MUST NOT SAVE' } }]
  }) + ' but mentioning it must not run it.';
  request.respond(200, { output_text: prose });

  assert.equal(harness.localStorage.getItem('llm_thing_memories_v1'), null,
    'prose mentioning pebble_memory_save never writes phone memory');
  assert.equal(FakeXMLHttpRequest.instances.length, 1, 'no tool follow-up request is sent');
  assert.match(responseText(pebble, 101), /must not run it/);
  assert.ok(pebble.messages.some(function(message) {
    return message.ResponseDone === 1 && Number(message.RequestId) === 101;
  }));
});

test('a truncated structured memory save cannot execute', function() {
  var harness = settingsHarness({ PebbleMemoryToolEnabled: true, MaxToolCalls: 1 });
  var pebble = harness.pebble;
  pebble.emit('ready');
  sendText(pebble, 102, 'Remember the complete note');
  var request = FakeXMLHttpRequest.last();
  assert.ok(parseBody(request).tools.some(function(tool) { return tool.name === 'pebble_memory_save'; }));

  request.respond(200, {
    output: [{
      type: 'function_call',
      call_id: 'truncated-save',
      name: 'pebble_memory_save',
      arguments: '{"text":"remember this unfinished note'
    }]
  });

  assert.equal(harness.localStorage.getItem('llm_thing_memories_v1'), null,
    'truncated arguments never create a memory');
  var followUp = FakeXMLHttpRequest.last();
  assert.notEqual(followUp, request, 'model receives the malformed-arguments result');
  var output = parseBody(followUp).input.filter(function(item) {
    return item.type === 'function_call_output' && item.call_id === 'truncated-save';
  })[0];
  assert.ok(output, 'truncated function call is replayed as an output');
  assert.match(output.output, /Malformed tool arguments JSON/i);

  followUp.respond(200, { output_text: 'I could not save that note.' });
  assert.match(responseText(pebble, 102), /could not save/);
  assert.ok(pebble.messages.some(function(message) {
    return message.ResponseDone === 1 && Number(message.RequestId) === 102;
  }));
});

test('a finish_reason length chat memory save with valid arguments cannot execute', function() {
  var harness = settingsHarness({
    Endpoint: 'https://offline.invalid/v1/chat/completions',
    ApiMode: 'chat-completions',
    PebbleMemoryToolEnabled: true,
    MaxToolCalls: 1
  });
  var pebble = harness.pebble;
  pebble.emit('ready');
  sendText(pebble, 118, 'Remember a long note');
  var request = FakeXMLHttpRequest.last();
  assert.equal(request.url, 'https://offline.invalid/v1/chat/completions');
  assert.ok(parseBody(request).tools.some(function(tool) {
    return (tool.name || (tool.function && tool.function.name)) === 'pebble_memory_save';
  }));

  request.respond(200, {
    choices: [{
      finish_reason: 'length',
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'length-truncated-save',
          type: 'function',
          function: {
            name: 'pebble_memory_save',
            arguments: JSON.stringify({ text: 'MUST NOT SAVE AFTER LENGTH CUTOFF' })
          }
        }]
      }
    }]
  });

  assert.equal(harness.localStorage.getItem('llm_thing_memories_v1'), null,
    'finish_reason length prevents executing a valid-looking structured save');
});

test('a generic HTTP 400 does not downgrade native tools to text tools', function() {
  var harness = settingsHarness({ PebbleMemoryToolEnabled: true, MaxToolCalls: 1 });
  var pebble = harness.pebble;
  pebble.emit('ready');
  sendText(pebble, 103, 'Use a tool');
  var request = FakeXMLHttpRequest.last();
  assert.ok(parseBody(request).tools.length > 0, 'first request offers native tools');

  request.respond(400, { error: { message: 'invalid model parameter' } });

  assert.equal(FakeXMLHttpRequest.instances.length, 1,
    'generic 400 does not retry as a text-tool request');
  var errors = responseErrors(pebble, 103);
  assert.equal(errors.length, 1);
  assert.match(errors[0].ResponseError, /HTTP 400/);
  assert.equal(responseText(pebble, 103), '');
});

test('Auto Chat 404 unknown endpoint rotates to Responses with search result preserved and cached', function() {
  var harness = settingsHarness({
    Endpoint: 'https://route.invalid/v1',
    ApiKey: 'route-key',
    Model: 'route-model',
    ApiMode: 'auto',
    PebbleMemoryToolEnabled: true,
    MaxToolCalls: 2
  });
  var pebble = harness.pebble;
  harness.localStorage.setItem('llm_thing_memories_v1', JSON.stringify({
    version: 1,
    memories: [{
      id: 'note-one', text: 'alpha stored note', createdAt: 1, updatedAt: 1
    }]
  }));
  pebble.emit('ready');
  sendText(pebble, 104, 'Find my stored note');
  var chatRequest = FakeXMLHttpRequest.last();
  assert.equal(chatRequest.url, 'https://route.invalid/v1/chat/completions');
  assert.ok(Array.isArray(parseBody(chatRequest).messages));

  chatRequest.respond(404, 'unknown endpoint /chat/completions');
  var responsesRequest = FakeXMLHttpRequest.last();
  assert.notEqual(responsesRequest, chatRequest);
  assert.equal(responsesRequest.url, 'https://route.invalid/v1/responses');
  var responsesBody = parseBody(responsesRequest);
  assert.ok(Array.isArray(responsesBody.input), 'rotated request uses Responses body');
  assert.ok(responsesBody.tools.some(function(tool) {
    return tool.name === 'pebble_memory_search';
  }), 'rotated request retains Responses native search tool');
  assert.equal(responseErrors(pebble, 104).length, 0, 'explicit unsupported endpoint 404 is not terminal');

  responsesRequest.respond(200, {
    output: [{
      type: 'function_call',
      call_id: 'search-call-1',
      name: 'pebble_memory_search',
      arguments: '{}'
    }]
  });
  var searchFollowUp = FakeXMLHttpRequest.last();
  assert.notEqual(searchFollowUp, responsesRequest);
  assert.equal(searchFollowUp.url, 'https://route.invalid/v1/responses');
  var followUpBody = parseBody(searchFollowUp);
  assert.ok(followUpBody.input.some(function(item) {
    return item.type === 'function_call' && item.call_id === 'search-call-1';
  }), 'search function call is preserved in follow-up input');
  var output = followUpBody.input.filter(function(item) {
    return item.type === 'function_call_output' && item.call_id === 'search-call-1';
  })[0];
  assert.ok(output, 'search result is sent back with matching call id');
  assert.match(output.output, /alpha stored note/);

  searchFollowUp.respond(200, { output_text: 'I found alpha stored note.' });
  assert.match(responseText(pebble, 104), /alpha stored note/);
  assert.ok(pebble.messages.some(function(message) {
    return message.ResponseDone === 1 && Number(message.RequestId) === 104;
  }));
  var cached = JSON.parse(harness.localStorage.getItem('llm_thing_endpoint_cache_v1'));
  assert.equal(cached.entries[0].provider, 'https://route.invalid/v1');
  assert.equal(cached.entries[0].model, 'route-model');
  assert.equal(cached.entries[0].protocol, 'responses');

  sendText(pebble, 105, 'Next turn');
  var nextRequest = FakeXMLHttpRequest.last();
  assert.equal(nextRequest.url, 'https://route.invalid/v1/responses',
    'cached protocol starts the next turn on Responses');
  assert.equal(nextRequest.url.indexOf('/chat/completions'), -1);
  nextRequest.respond(200, {
    output: [{
      type: 'function_call',
      call_id: 'search-call-2',
      name: 'pebble_memory_search',
      arguments: JSON.stringify({ query: 'alpha' })
    }]
  });
  var cachedFollowUp = FakeXMLHttpRequest.last();
  assert.notEqual(cachedFollowUp, nextRequest);
  assert.equal(cachedFollowUp.url, 'https://route.invalid/v1/responses',
    'cached turn keeps Responses for its tool follow-up');
  var cachedInput = parseBody(cachedFollowUp).input;
  assert.ok(cachedInput.some(function(item) {
    return item.type === 'function_call' && item.call_id === 'search-call-2';
  }), 'cached turn search function call is preserved');
  var cachedOutput = cachedInput.filter(function(item) {
    return item.type === 'function_call_output' && item.call_id === 'search-call-2';
  })[0];
  assert.ok(cachedOutput, 'cached turn search output matches its call id');
  assert.match(cachedOutput.output, /alpha stored note/);
  cachedFollowUp.respond(200, { output_text: 'Cached next answer.' });
  assert.match(responseText(pebble, 105), /Cached next answer/);
  assert.ok(pebble.messages.some(function(message) {
    return message.ResponseDone === 1 && Number(message.RequestId) === 105;
  }));
});

test('reasoning display at FontSize 28 preserves the final answer', function() {
  var harness = settingsHarness({
    ShowThinking: true,
    FontSize: 28
  });
  var pebble = harness.pebble;
  pebble.emit('ready');
  sendText(pebble, 106, 'Think then answer');
  var request = FakeXMLHttpRequest.last();
  var reasoning = new Array(401).join('extended reasoning detail ');
  request.respond(200, {
    output_text: 'FINAL ANSWER AT 28',
    output: [{ type: 'reasoning', summary: [{ text: reasoning }] }]
  });

  var combined = responseText(pebble, 106);
  assert.ok(combined.length <= 2400, 'FontSize 28 response respects character budget');
  assert.match(combined, /Thinking:/);
  assert.match(combined, /Answer:\s*FINAL ANSWER AT 28/,
    'long reasoning cannot hide the final answer');
  assert.ok(pebble.messages.some(function(message) {
    return message.ResponseDone === 1 && Number(message.RequestId) === 106;
  }));
});

test('delayed preview ACK still delivers the authoritative final response once', function() {
  var harness = settingsHarness({
    StreamResponses: true,
    ShowThinking: false
  }, { manualSends: true });
  var pebble = harness.pebble;
  pebble.emit('ready');
  flushManualSends(pebble);
  sendText(pebble, 107, 'Stream a preview');
  flushManualSends(pebble);
  var request = FakeXMLHttpRequest.last();
  assert.equal(parseBody(request).stream, true);

  var prefix = 'The first preview prefix of a longer streamed response.';
  request.status = 200;
  request.responseText = 'data: ' + JSON.stringify({
    type: 'response.output_text.delta', delta: prefix
  }) + '\n\n';
  request.onprogress();
  pebble.flushNextSend();
  assert.equal(pebble.messages.at(-1).ResponseChunk, prefix,
    'preview chunk waits for its ACK');

  request.respond(200, request.responseText + 'data: ' + JSON.stringify({
    type: 'response.completed',
    response: { output_text: prefix + ' Final tail.' }
  }) + '\n\n');
  assert.ok(pebble.pendingSendCount() > 0, 'final response waits behind the preview ACK');
  flushManualSends(pebble);

  var chunks = responseChunks(pebble, 107);
  assert.ok(chunks.length >= 2);
  assert.deepEqual(chunks.map(function(message) { return message.ResponseChunkIndex; }),
    chunks.map(function(_, index) { return index; }), 'chunks remain sequential without duplicates');
  assert.equal(chunks.map(function(message) { return message.ResponseChunk; }).join(''),
    prefix + ' Final tail.');
  assert.equal(pebble.messages.filter(function(message) {
    return message.ResponseDone === 1 && Number(message.RequestId) === 107;
  }).length, 1);
  assert.equal(responseErrors(pebble, 107).length, 0);
});

test('saving a different provider isolates chat history from the old provider', function() {
  var harness = providerHarness();
  var pebble = harness.pebble;
  pebble.emit('ready');
  sendText(pebble, 108, 'old provider question');
  var first = FakeXMLHttpRequest.last();
  assert.equal(first.url, 'https://one.invalid/v1/responses');
  assert.equal(first.headers.Authorization, 'Bearer one-key');
  first.respond(200, { output_text: 'old provider answer' });
  assert.ok(pebble.messages.some(function(message) {
    return message.ResponseDone === 1 && Number(message.RequestId) === 108;
  }));

  var saved = saveSettings(pebble, { MainProviderId: 'p2', Model: 'two-model' });
  assert.equal(saved.ok, true);

  sendText(pebble, 109, 'new provider question');
  var second = FakeXMLHttpRequest.last();
  assert.equal(second.url, 'https://two.invalid/v1/responses');
  assert.equal(second.headers.Authorization, 'Bearer two-key');
  assert.equal(second.headers['X-One'], undefined);
  var body = parseBody(second);
  assert.equal(body.model, 'two-model');
  assert.equal(second.body.indexOf('old provider question'), -1);
  assert.equal(second.body.indexOf('old provider answer'), -1);

  second.respond(200, { output_text: 'new provider answer' });
  assert.match(responseText(pebble, 109), /new provider answer/);
  assert.ok(pebble.messages.some(function(message) {
    return message.ResponseDone === 1 && Number(message.RequestId) === 109;
  }));
});

test('malformed 200 null response settles as an error and allows another request', function() {
  var harness = settingsHarness({});
  var pebble = harness.pebble;
  pebble.emit('ready');
  sendText(pebble, 110, 'Malformed response');
  var request = FakeXMLHttpRequest.last();
  request.respond(200, 'null');

  var errors = responseErrors(pebble, 110);
  assert.equal(errors.length, 1, 'malformed null response reports one terminal error');
  assert.ok(errors[0].ResponseError.length > 0);
  assert.equal(pebble.messages.some(function(message) {
    return message.ResponseDone === 1 && Number(message.RequestId) === 110;
  }), false);

  sendText(pebble, 111, 'Recover after malformed response');
  var next = FakeXMLHttpRequest.last();
  assert.notEqual(next, request);
  next.respond(200, { output_text: 'Recovered answer' });
  assert.match(responseText(pebble, 111), /Recovered answer/);
  assert.ok(pebble.messages.some(function(message) {
    return message.ResponseDone === 1 && Number(message.RequestId) === 111;
  }));
});

test('provider switch save aborts the active request and reports old-id Provider changed', function() {
  var harness = providerHarness();
  var pebble = harness.pebble;
  pebble.emit('ready');
  sendText(pebble, 112, 'old completed prompt');
  var completed = FakeXMLHttpRequest.last();
  assert.equal(completed.url, 'https://one.invalid/v1/responses');
  completed.respond(200, { output_text: 'old completed answer' });
  assert.ok(pebble.messages.some(function(message) {
    return message.ResponseDone === 1 && Number(message.RequestId) === 112;
  }));

  sendText(pebble, 113, 'in-flight old prompt');
  var oldRequest = FakeXMLHttpRequest.last();
  assert.equal(oldRequest.url, 'https://one.invalid/v1/responses');
  assert.equal(oldRequest.aborted, false);

  var saved = saveSettings(pebble, { MainProviderId: 'p2', Model: 'two-model' });
  assert.equal(saved.ok, true);
  assert.equal(oldRequest.aborted, true, 'old provider XHR is aborted on provider save');

  var errors = responseErrors(pebble, 113);
  assert.equal(errors.length, 1, 'old request receives a terminal provider-change error');
  assert.match(errors[0].ResponseError, /Provider changed/);
  assert.equal(pebble.messages.some(function(message) {
    return message.ResponseDone === 1 && Number(message.RequestId) === 113;
  }), false);

  oldRequest.respond(200, { output_text: 'LATE OLD ANSWER' });
  assert.equal(responseText(pebble, 113).indexOf('LATE OLD ANSWER'), -1);
  assert.equal(FakeXMLHttpRequest.instances.length, 2, 'late old response starts no follow-up');

  sendText(pebble, 114, 'fresh prompt after switch');
  var fresh = FakeXMLHttpRequest.last();
  assert.notEqual(fresh, oldRequest);
  assert.equal(fresh.url, 'https://two.invalid/v1/responses');
  assert.equal(fresh.headers.Authorization, 'Bearer two-key');
  var body = parseBody(fresh);
  assert.equal(body.model, 'two-model');
  assert.equal(fresh.body.indexOf('old completed prompt'), -1);
  assert.equal(fresh.body.indexOf('old completed answer'), -1);
  assert.equal(fresh.body.indexOf('in-flight old prompt'), -1);

  fresh.respond(200, { output_text: 'fresh answer after switch' });
  assert.match(responseText(pebble, 114), /fresh answer after switch/);
  assert.ok(pebble.messages.some(function(message) {
    return message.ResponseDone === 1 && Number(message.RequestId) === 114;
  }));
});

test('PreserveChats off segment breaks archive into two two-message chats without archiving middle turn', function() {
  var harness = settingsHarness({ PreserveChats: true });
  var pebble = harness.pebble;
  pebble.emit('ready');

  sendText(pebble, 115, 'segment one question');
  FakeXMLHttpRequest.last().respond(200, { output_text: 'segment one answer' });
  assert.ok(pebble.messages.some(function(message) {
    return message.ResponseDone === 1 && Number(message.RequestId) === 115;
  }));
  var firstArchive = JSON.parse(harness.localStorage.getItem('llm_thing_saved_chats_v1'));
  assert.equal(firstArchive.chats.length, 1);
  assert.deepEqual(firstArchive.chats[0].messages.map(function(message) {
    return [message.role, message.content];
  }), [
    ['user', 'segment one question'],
    ['assistant', 'segment one answer']
  ]);

  assert.equal(saveSettings(pebble, { PreserveChats: false }).ok, true);
  sendText(pebble, 116, 'middle unsaved question');
  FakeXMLHttpRequest.last().respond(200, { output_text: 'middle unsaved answer' });
  assert.ok(pebble.messages.some(function(message) {
    return message.ResponseDone === 1 && Number(message.RequestId) === 116;
  }));
  var middleArchive = JSON.parse(harness.localStorage.getItem('llm_thing_saved_chats_v1'));
  assert.equal(middleArchive.chats.length, 1);
  assert.deepEqual(middleArchive.chats[0].messages.map(function(message) {
    return message.content;
  }), ['segment one question', 'segment one answer']);
  assert.equal(JSON.stringify(middleArchive).indexOf('middle unsaved'), -1);

  assert.equal(saveSettings(pebble, { PreserveChats: true }).ok, true);
  sendText(pebble, 117, 'segment two question');
  FakeXMLHttpRequest.last().respond(200, { output_text: 'segment two answer' });
  assert.ok(pebble.messages.some(function(message) {
    return message.ResponseDone === 1 && Number(message.RequestId) === 117;
  }));

  var archive = JSON.parse(harness.localStorage.getItem('llm_thing_saved_chats_v1'));
  assert.equal(archive.chats.length, 2, 'archive contains two separate segments');
  archive.chats.forEach(function(chat) {
    assert.equal(chat.messages.length, 2, 'each preserved segment has one user and one assistant message');
  });
  var byFirst = {};
  archive.chats.forEach(function(chat) {
    byFirst[chat.messages[0].content] = chat;
  });
  assert.ok(byFirst['segment one question']);
  assert.ok(byFirst['segment two question']);
  assert.notEqual(byFirst['segment one question'].id, byFirst['segment two question'].id);
  assert.deepEqual(byFirst['segment one question'].messages.map(function(message) {
    return message.content;
  }), ['segment one question', 'segment one answer']);
  assert.deepEqual(byFirst['segment two question'].messages.map(function(message) {
    return message.content;
  }), ['segment two question', 'segment two answer']);
  assert.equal(JSON.stringify(archive).indexOf('middle unsaved'), -1,
    'middle turn is never archived');
});
