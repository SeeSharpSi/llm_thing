'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var loop = require('../../src/pkjs/tool_loop');

function toolMapFor(entries) {
  var map = {};
  var name;
  var i;

  for (i = 0; i < entries.length; i += 1) {
    name = entries[i].name || entries[i];
    map[name] = typeof entries[i] === 'string' ?
      { kind: 'builtin', name: name, builtinName: name, parameters: { type: 'object', properties: {} } } :
      entries[i];
  }
  return map;
}

function call(name, args, id) {
  return {
    id: id || ('call-' + name),
    call_id: id || ('call-' + name),
    name: name,
    arguments: args
  };
}

test('text fallback accepts only one entire explicit tool_calls JSON document', function() {
  var toolMap = toolMapFor(['lookup']);
  var good = '{"tool_calls":[{"id":"c1","name":"lookup","arguments":{"q":1}}]}';
  var batch;

  batch = loop.extractToolCallBatch({
    output_text: '<think>plan</think>```json\n' + good + '\n```'
  }, 'text', toolMap);
  assert.equal(batch.source, 'text');
  assert.equal(batch.calls.length, 1);
  assert.equal(batch.calls[0].name, 'lookup');

  batch = loop.extractToolCallBatch({
    output_text: 'Let me call lookup ' + good
  }, 'text', toolMap);
  assert.deepEqual(batch, { source: '', calls: [], malformed: '' });

  batch = loop.extractToolCallBatch({
    output_text: good + ' trailing prose'
  }, 'text', toolMap);
  assert.equal(batch.source, 'text');
  assert.equal(batch.calls.length, 0);
  assert.equal(batch.malformed, 'Malformed tool_calls JSON');

  batch = loop.extractToolCallBatch({
    output_text: '[{"name":"lookup","arguments":{}}]'
  }, 'text', toolMap);
  assert.deepEqual(batch, { source: '', calls: [], malformed: '' });

  batch = loop.extractToolCallBatch({
    output_text: '{"tool_call":{"name":"lookup","arguments":{}}}'
  }, 'text', toolMap);
  assert.deepEqual(batch, { source: '', calls: [], malformed: '' });

  batch = loop.extractToolCallBatch({
    output_text: '{"tool_calls":"lookup"}'
  }, 'text', toolMap);
  assert.equal(batch.malformed, 'Malformed tool_calls JSON');
  assert.equal(batch.calls.length, 0);
});

test('parseJsonFromText does not scan embedded JSON', function() {
  assert.equal(loop.parseJsonFromText('prefix {"ok":true} suffix'), null);
  assert.deepEqual(loop.parseJsonFromText('<think>x</think>\n{"ok":true}'), { ok: true });
});

test('native mode never falls back to text tool_calls JSON and extracts structured shapes', function() {
  var toolMap = toolMapFor(['lookup']);
  var textJson = '{"tool_calls":[{"id":"text-call","name":"lookup","arguments":{}}]}';
  var batch;

  batch = loop.extractToolCallBatch({ output_text: textJson }, 'native', toolMap);
  assert.deepEqual(batch, { source: '', calls: [], malformed: '' });

  batch = loop.extractToolCallBatch({
    output: [{
      type: 'function_call',
      call_id: 'rs-1',
      name: 'lookup',
      arguments: '{"q":'
    }]
  }, 'native', toolMap);
  assert.equal(batch.source, 'native');
  assert.equal(batch.calls.length, 1);
  assert.equal(batch.calls[0].id, 'rs-1');
  assert.equal(batch.calls[0].arguments, '{"q":');

  batch = loop.extractToolCallBatch({
    choices: [{
      message: {
        tool_calls: [{
          id: 'chat-1',
          type: 'function',
          function: { name: 'lookup', arguments: '{}' }
        }]
      }
    }]
  }, 'native', toolMap);
  assert.equal(batch.source, 'native');
  assert.equal(batch.calls[0].name, 'lookup');
  assert.equal(batch.calls[0].call_id, 'chat-1');

  batch = loop.extractToolCallBatch({
    content: [{ type: 'tool_use', id: 'msg-1', name: 'lookup', input: { q: 2 } }]
  }, 'native', toolMap);
  assert.equal(batch.source, 'native');
  assert.equal(batch.calls[0].id, 'msg-1');
  assert.deepEqual(batch.calls[0].arguments, { q: 2 });
});

test('response failure reasons identify truncated, failed and nonfinal responses', function() {
  assert.equal(loop.responseFailureReason({ choices: [{ finish_reason: 'length' }] }), 'length');
  assert.equal(loop.responseFailureReason({ choices: [{ finish_reason: 'cancelled' }] }), 'cancelled');
  assert.equal(loop.responseFailureReason({
    status: 'incomplete',
    incomplete_details: { reason: 'max_output_tokens' }
  }), 'max_output_tokens');
  assert.equal(loop.responseFailureReason({ stop_reason: 'max_tokens' }), 'max_tokens');
  assert.equal(loop.responseFailureReason({ stop_reason: 'cancelled' }), 'cancelled');
  assert.equal(loop.responseFailureReason({ status: 'failed' }), 'failed');
  assert.equal(loop.responseFailureReason({ status: 'cancelled' }), 'cancelled');
  assert.equal(loop.responseFailureReason({ status: 'in_progress' }), 'in_progress');
  assert.equal(loop.responseFailureReason({ status: 'queued' }), 'queued');
  assert.equal(loop.responseFailureReason({ status: 'completed' }), '');
  assert.equal(loop.responseFailureReason({ choices: [{ finish_reason: 'tool_calls' }] }), '');
  assert.equal(loop.responseFailureReason({
    output: [{ type: 'function_call', name: 'lookup', arguments: '{}', call_id: 'c1' }]
  }), '');
});

test('tool arguments normalize canonically and reject malformed input', function() {
  var first = loop.normalizeToolArguments('{"b":2,"a":{"y":1,"x":0}}');
  var second = loop.normalizeToolArguments({ a: { x: 0, y: 1 }, b: 2 });

  assert.equal(first.error, undefined);
  assert.equal(first.canonical, second.canonical);
  assert.equal(loop.toolCallKey('mutate', first.canonical), loop.toolCallKey('mutate', second.canonical));
  assert.equal(loop.normalizeToolArguments('{bad').error, 'Malformed tool arguments JSON');
  assert.equal(loop.normalizeToolArguments('[1,2]').error, 'Tool arguments must be a JSON object');
  assert.equal(loop.normalizeToolArguments('2').error, 'Tool arguments must be a JSON object');
  assert.deepEqual(loop.normalizeToolArguments('').args, {});
  assert.deepEqual(loop.normalizeToolArguments(null).args, {});
});

test('read-only classification uses explicit metadata only', function() {
  var readServer = { readOnlyTools: ['search'], maxToolCalls: null };
  var mutateServer = { readOnlyTools: [], maxToolCalls: null };

  assert.equal(loop.isReadOnlyTool({
    kind: 'mcp', toolName: 'search', server: readServer
  }, { name: 'Server__search' }), true);
  assert.equal(loop.isReadOnlyTool({
    kind: 'mcp', toolName: 'save', server: mutateServer
  }, { name: 'Server__save' }), false);
  assert.equal(loop.isReadOnlyTool({
    kind: 'builtin', builtinName: 'web_fetch', executionClass: 'independent_read'
  }, { name: 'web_fetch' }), true);
  assert.equal(loop.isReadOnlyTool({
    kind: 'builtin', builtinName: 'pebble_plugin_weather_current_abc', readOnly: true
  }, { name: 'pebble_plugin_weather_current_abc' }), true);
  assert.equal(loop.isReadOnlyTool({
    kind: 'builtin', builtinName: 'pebble_plugin_action_ring_abc'
  }, { name: 'pebble_plugin_action_ring_abc' }), false);
  assert.equal(loop.isReadOnlyTool({
    kind: 'builtin', builtinName: 'pebble_plugin_action_get_ring_abc'
  }, { name: 'pebble_plugin_action_get_item_abc' }), false);
  assert.equal(loop.isReadOnlyTool({
    kind: 'builtin', name: 'pebble_plugin_action_get_list_abc'
  }, { name: 'pebble_plugin_action_get_list_abc' }), false);
  assert.equal(loop.isReadOnlyTool({ kind: 'builtin', readOnly: true }, { name: 'custom' }), true);
  assert.equal(loop.isReadOnlyTool({ kind: 'builtin', name: 'lookup' }, { name: 'lookup' }), false);
  assert.equal(loop.isReadOnlyTool({ kind: 'builtin', name: 'mutate' }, { name: 'mutate' }), false);
});

test('duplicate mutation in one batch is blocked without consuming the global call slot', function() {
  var toolMap = toolMapFor(['mutate', 'write']);
  var counts = {};
  var state = loop.createTurnState({ maxToolCalls: 2, mcpToolCallCounts: counts });
  var plan = loop.planToolCallsByBudget([
    call('mutate', { id: 'one' }, 'c1'),
    call('mutate', { id: 'one' }, 'c2'),
    call('write', { id: 'two' }, 'c3')
  ], toolMap, 2, counts, { state: state });

  assert.deepEqual(plan.toolCalls.map(function(item) { return item.name; }),
    ['mutate', 'write']);
  assert.match(plan.plan[1].result.error, /Duplicate mutation blocked/);
  assert.equal(plan.plan[0].index, 0);
  assert.equal(plan.plan[2].index, 2);
  assert.equal(plan.runnableCount, 2);
  assert.equal(plan.skippedCount, 1);
  assert.equal(state.dispatchedCalls, 2);
  assert.equal(state.attemptedCalls, 3);
  assert.equal(plan.noMoreTools, true);
});

test('duplicate mutation across rounds leaves a later valid call runnable', function() {
  var toolMap = toolMapFor(['mutate', 'write']);
  var counts = {};
  var state = loop.createTurnState({ maxToolCalls: 2, mcpToolCallCounts: counts });
  var first = loop.planToolCallsByBudget([
    call('mutate', { title: 'Event' }, 'c1')
  ], toolMap, 2, counts, { state: state });
  var second;

  assert.equal(first.toolCalls.length, 1);
  assert.equal(first.noMoreTools, false);
  assert.equal(state.dispatchedCalls, 1);
  second = loop.planToolCallsByBudget([
    call('mutate', { title: 'Event' }, 'c2'),
    call('write', { title: 'Second' }, 'c3')
  ], toolMap, 1, counts, { state: state });
  assert.deepEqual(second.toolCalls.map(function(item) { return item.name; }), ['write']);
  assert.match(second.plan[0].result.error, /Duplicate mutation blocked/);
  assert.equal(state.dispatchedCalls, 2);
  assert.equal(state.attemptedCalls, 3);
  assert.equal(second.noMoreTools, true);
});

test('canonical duplicate mutations with reordered arguments are blocked', function() {
  var toolMap = toolMapFor(['mutate']);
  var state = loop.createTurnState({ maxToolCalls: 2 });
  var plan = loop.planToolCallsByBudget([
    call('mutate', '{"a":1,"b":2}', 'c1'),
    call('mutate', '{"b":2,"a":1}', 'c2')
  ], toolMap, 2, {}, { state: state });

  assert.equal(plan.toolCalls.length, 1);
  assert.match(plan.plan[1].result.error, /Duplicate mutation blocked/);
});

test('repeated reads stay runnable while server limits do not spend global calls', function() {
  var readTool = {
    kind: 'mcp',
    toolName: 'search',
    server: { label: 'Read', readOnlyTools: ['search'], maxToolCalls: null },
    parameters: { type: 'object', properties: {} }
  };
  var limitedTool = {
    kind: 'mcp',
    toolName: 'save',
    server: { label: 'Write', limitKey: 'write', readOnlyTools: [], maxToolCalls: 1 },
    parameters: { type: 'object', properties: {} }
  };
  var otherTool = {
    kind: 'mcp',
    toolName: 'update',
    server: { label: 'Other', limitKey: 'other', readOnlyTools: [], maxToolCalls: 5 },
    parameters: { type: 'object', properties: {} }
  };
  var toolMap = {
    'Read__search': readTool,
    'Write__save': limitedTool,
    'Other__update': otherTool
  };
  var counts = {};
  var state = loop.createTurnState({ maxToolCalls: 2, mcpToolCallCounts: counts });
  var reads = loop.planToolCallsByBudget([
    call('Read__search', { q: 'x' }, 'r1'),
    call('Read__search', { q: 'x' }, 'r2')
  ], toolMap, 2, counts, { state: state });
  var writes;

  assert.equal(reads.toolCalls.length, 2);
  assert.equal(state.dispatchedCalls, 2);

  counts = {};
  state = loop.createTurnState({ maxToolCalls: 2, mcpToolCallCounts: counts });
  writes = loop.planToolCallsByBudget([
    call('Write__save', { id: 'a' }, 'w1'),
    call('Write__save', { id: 'b' }, 'w2'),
    call('Other__update', { id: 'c' }, 'w3')
  ], toolMap, 2, counts, { state: state });
  assert.deepEqual(writes.toolCalls.map(function(item) { return item.id; }), ['w1', 'w3']);
  assert.equal(writes.plan[1].result.error, 'MCP server tool call budget exhausted');
  assert.equal(counts.write, 1);
  assert.equal(counts.other, 1);
  assert.equal(state.dispatchedCalls, 2);
});

test('malformed, unknown and validation-failing calls produce model-visible errors without spending calls', function() {
  var validatedTool = {
    kind: 'builtin',
    name: 'validated',
    builtinName: 'validated',
    parameters: { type: 'object', properties: {} },
    validate: function(args) {
      return args.bad ? 'validated rejected request' : '';
    }
  };
  var toolMap = toolMapFor(['mutate']);
  var counts = {};
  var state = loop.createTurnState({ maxToolCalls: 1, mcpToolCallCounts: counts });
  var validatedCalls = [];
  var plan;

  toolMap.validated = {
    kind: 'builtin',
    name: 'validated',
    builtinName: 'validated',
    parameters: toolMap.mutate.parameters,
    validate: function(args) {
      validatedCalls.push(args);
      return validatedTool.validate(args);
    }
  };
  plan = loop.planToolCallsByBudget([
    call('mutate', '{bad', 'bad-json'),
    call('mutate', [], 'bad-shape'),
    call('missing', {}, 'missing-tool'),
    call('validated', { bad: true }, 'invalid-schema'),
    call('mutate', { id: 'ok' }, 'good')
  ], toolMap, 1, counts, { state: state });

  assert.equal(plan.plan[0].run, false);
  assert.equal(plan.plan[0].result.error, 'Malformed tool arguments JSON');
  assert.equal(plan.plan[1].result.error, 'Tool arguments must be a JSON object');
  assert.equal(plan.plan[2].result.error, 'Unknown or unavailable tool');
  assert.equal(plan.plan[3].result.error, 'validated rejected request');
  assert.deepEqual(plan.toolCalls.map(function(item) { return item.id; }), ['good']);
  assert.equal(plan.runnableCount, 1);
  assert.equal(plan.skippedCount, 4);
  assert.equal(plan.noMoreTools, true);
  assert.equal(state.dispatchedCalls, 1);
  assert.equal(validatedCalls.length, 1);
});

test('repeated failures are blocked while successful reads remain repeatable', function() {
  var readTool = {
    kind: 'mcp',
    toolName: 'search',
    server: { label: 'Read', readOnlyTools: ['search'], maxToolCalls: null },
    parameters: { type: 'object', properties: {} }
  };
  var toolMap = { 'Read__search': readTool };
  var state = loop.createTurnState({ maxToolCalls: 4 });
  var first = loop.planToolCallsByBudget([
    call('Read__search', { q: 'same' }, 'r1')
  ], toolMap, 4, {}, { state: state });
  var merged = loop.mergePlannedToolResults(first.plan, [
    { id: 'r1', call_id: 'r1', name: 'Read__search', error: 'temporary failure' }
  ], { state: state });
  var retry;
  var different;

  assert.equal(merged[0].error, 'temporary failure');
  assert.match(state.failedCalls['Read__search\n{"q":"same"}'], /temporary failure/);
  retry = loop.planToolCallsByBudget([
    call('Read__search', { q: 'same' }, 'r2')
  ], toolMap, 3, {}, { state: state });
  assert.equal(retry.toolCalls.length, 0);
  assert.match(retry.plan[0].result.error, /Repeated failed tool call blocked/);
  different = loop.planToolCallsByBudget([
    call('Read__search', { q: 'other' }, 'r3')
  ], toolMap, 3, {}, { state: state });
  assert.equal(different.toolCalls.length, 1);

  state = loop.createTurnState({ maxToolCalls: 4 });
  first = loop.planToolCallsByBudget([
    call('Read__search', { q: 'repeat' }, 'a1'),
    call('Read__search', { q: 'repeat' }, 'a2')
  ], toolMap, 4, {}, { state: state });
  assert.equal(first.toolCalls.length, 2);
});

test('truncated response blocks all calls and still allows recovery while attempts remain', function() {
  var toolMap = toolMapFor(['mutate']);
  var state = loop.createTurnState({ maxToolCalls: 2 });
  var plan = loop.planToolCallsByBudget([
    call('mutate', { id: 'one' }, 'c1')
  ], toolMap, 2, {}, {
    state: state,
    blockedReason: 'Tool call blocked: response was truncated or failed (length)'
  });

  assert.equal(plan.toolCalls.length, 0);
  assert.match(plan.plan[0].result.error, /truncated or failed \(length\)/);
  assert.equal(state.dispatchedCalls, 0);
  assert.equal(state.attemptedCalls, 1);
  assert.equal(plan.noMoreTools, false);
});

test('attempt ceiling is bounded independently from the global call budget', function() {
  var toolMap = toolMapFor([{
    name: 'read',
    kind: 'builtin',
    builtinName: 'read',
    readOnly: true,
    parameters: { type: 'object', properties: {} }
  }]);
  var counts = {};
  var state = loop.createTurnState({ maxToolCalls: 1, mcpToolCallCounts: counts });
  var calls = [];
  var plan;
  var i;

  assert.equal(loop.toolAttemptLimit(1), 9);
  assert.equal(loop.toolAttemptLimit(16), 24);
  for (i = 0; i < 12; i += 1) {
    calls.push(call('read', { n: i }, 'call-' + i));
  }
  plan = loop.planToolCallsByBudget(calls, toolMap, 1, counts, { state: state });
  assert.equal(plan.plan.length, 12, 'every original call receives a paired result');
  assert.deepEqual(plan.toolCalls.map(function(item) { return item.id; }), ['call-0']);
  assert.equal(plan.plan[8].result.error, 'Tool call budget exhausted');
  assert.equal(plan.plan[9].result.error, 'Tool call attempt limit reached');
  assert.equal(state.attemptedCalls, 9);
  assert.equal(plan.noMoreTools, true);
});

test('nonfinal tool call statuses are blocked, including extracted output items', function() {
  var toolMap = toolMapFor(['mutate']);
  var state = loop.createTurnState({ maxToolCalls: 4 });
  var first = call('mutate', { n: 1 }, 'c1');
  var second = call('mutate', { n: 2 }, 'c2');
  var third = call('mutate', { n: 3 }, 'c3');
  var final = call('mutate', { n: 4 }, 'c4');
  var plan;
  var nativeCalls;

  first.status = 'incomplete';
  second.status = 'cancelled';
  third.status = 'in_progress';
  final.status = 'completed';
  plan = loop.planToolCallsByBudget([first, second, third, final], toolMap, 4, {}, {
    state: state
  });
  assert.deepEqual(plan.toolCalls.map(function(item) { return item.id; }), ['c4']);
  assert.match(plan.plan[0].result.error, /call status was incomplete/);
  assert.match(plan.plan[1].result.error, /call status was cancelled/);
  assert.match(plan.plan[2].result.error, /call status was in_progress/);
  assert.equal(plan.skippedCount, 3);

  nativeCalls = loop.extractNativeToolCalls({
    status: 'completed',
    output: [{
      type: 'function_call',
      call_id: 'item-incomplete',
      name: 'mutate',
      arguments: '{"n":',
      status: 'incomplete'
    }]
  });
  assert.equal(nativeCalls.length, 1);
  assert.equal(nativeCalls[0].status, 'incomplete');
  plan = loop.planToolCallsByBudget(nativeCalls, toolMap, 4, {}, {
    state: loop.createTurnState({ maxToolCalls: 4 })
  });
  assert.equal(plan.toolCalls.length, 0);
  assert.match(plan.plan[0].result.error, /call status was incomplete/);
});

test('merge normalizes call-result pairing and records failed outcomes', function() {
  var toolMap = toolMapFor(['mutate', 'read']);
  var state = loop.createTurnState({ maxToolCalls: 2 });
  var plan = loop.planToolCallsByBudget([
    call('mutate', { id: 'one' }, 'call-one'),
    call('read', { q: 'x' }, 'call-two')
  ], toolMap, 2, {}, { state: state });
  var results = loop.mergePlannedToolResults(plan.plan, [
    { id: 'wrong-id', call_id: 'wrong-id', name: 'wrong-name', result: 'ok' }
  ], { state: state });

  assert.equal(results.length, 2);
  assert.equal(results[0].id, 'call-one');
  assert.equal(results[0].call_id, 'call-one');
  assert.equal(results[0].name, 'mutate');
  assert.equal(results[0].result, 'ok');
  assert.equal(results[1].id, 'call-two');
  assert.equal(results[1].call_id, 'call-two');
  assert.equal(results[1].name, 'read');
  assert.equal(results[1].error, 'Tool call did not return a result');
  assert.equal(state.failedCalls['read\n{"q":"x"}'], 'Tool call did not return a result');
});

test('normalizeCallResultPairing pairs by index for mismatched ids', function() {
  var paired = loop.normalizeCallResultPairing([
    call('one', {}, 'id-one'),
    call('two', {}, 'id-two')
  ], [
    { id: 'id-two', call_id: 'id-two', result: 'first-result' },
    { id: 'id-one', call_id: 'id-one', error: 'second-error' }
  ]);

  assert.equal(paired[0].id, 'id-one');
  assert.equal(paired[0].result, 'first-result');
  assert.equal(paired[1].id, 'id-two');
  assert.equal(paired[1].error, 'second-error');
});

test('replay helpers keep assistant tool calls and tool results paired', function() {
  var conversation = [];
  var results = [
    { id: 'c1', call_id: 'c1', name: 'mutate', error: 'Duplicate mutation blocked' },
    { id: 'c2', call_id: 'c2', name: 'mutate', result: 'ignored' }
  ];
  var nativeJson = {
    output: [
      { type: 'function_call', call_id: 'c1', name: 'mutate', arguments: '{}' },
      { type: 'function_call', call_id: 'c2', name: 'mutate', arguments: '{}' }
    ]
  };

  loop.appendTextToolResults(conversation, 'raw', results, true, 1, {
    formatResults: function(items) { return items; }
  });
  assert.equal(conversation[0].role, 'assistant');
  assert.equal(conversation[1].role, 'user');
  assert.match(conversation[1].content, /Duplicate mutation blocked/);
  assert.match(conversation[1].content, /Tool call budget exhausted/);

  conversation = [];
  loop.appendNativeToolResults(conversation, { ApiMode: 'responses' }, nativeJson,
    [call('mutate', {}, 'c1'), call('mutate', {}, 'c2')], results, true, 1, {
      formatResult: function(result) {
        return JSON.stringify(result.error ? { error: result.error } : { result: result.result });
      }
    });
  assert.equal(conversation[0].type, 'function_call');
  assert.equal(conversation[1].type, 'function_call');
  assert.equal(conversation[2].type, 'function_call_output');
  assert.equal(conversation[2].call_id, 'c1');
  assert.match(conversation[2].output, /Duplicate mutation blocked/);
  assert.equal(conversation[3].call_id, 'c2');
  assert.match(conversation[4].content, /Tool call budget exhausted/);

  conversation = [];
  loop.appendNativeToolResults(conversation, { ApiMode: 'chat-completions' }, {
    choices: [{
      message: {
        content: 'Calling',
        tool_calls: [{
          id: 'c1',
          type: 'function',
          function: { name: 'mutate', arguments: '{}' }
        }]
      }
    }]
  }, [call('mutate', {}, 'c1')], [results[0]], false, 0, {
    formatResult: function(result) { return JSON.stringify({ error: result.error }); }
  });
  assert.equal(conversation[0].role, 'assistant');
  assert.equal(conversation[1].role, 'tool');
  assert.equal(conversation[1].tool_call_id, 'c1');

  conversation = [];
  loop.appendNativeToolResults(conversation, { ApiMode: 'messages' }, {
    content: [
      { type: 'thinking', thinking: 'reason', signature: 'sig' },
      { type: 'tool_use', id: 'c1', name: 'mutate', input: {} }
    ]
  }, [call('mutate', {}, 'c1')], [results[0]], false, 0, {
    formatResult: function(result) { return JSON.stringify({ error: result.error }); }
  });
  assert.deepEqual(conversation[0].content[0], {
    type: 'thinking', thinking: 'reason', signature: 'sig'
  });
  assert.equal(conversation[1].content[0].type, 'tool_result');
  assert.equal(conversation[1].content[0].tool_use_id, 'c1');
});
