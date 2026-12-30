'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var toolResults = require('../../src/pkjs/tool_results');

function repeated(value, count) {
  return new Array(count + 1).join(value);
}

function hasLoneSurrogate(text) {
  var i;
  var code;
  var next;
  for (i = 0; i < text.length; i += 1) {
    code = text.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF) {
      next = text.charCodeAt(i + 1);
      if (!(next >= 0xDC00 && next <= 0xDFFF)) { return true; }
      i += 1;
    } else if (code >= 0xDC00 && code <= 0xDFFF) {
      return true;
    }
  }
  return false;
}

function serializedOutputTotal(results) {
  var total = 0;
  var i;
  for (i = 0; i < results.length; i += 1) {
    total += toolResults.formatToolResultOutput(results[i]).length;
  }
  return total;
}

test('plain output caps at the serialized per-result wrapper budget including escapes', function() {
  var result = { result: repeated('"', 4000) };
  var output;
  var parsed;

  toolResults.capToolResults([result], 12000, { includeCapNotice: false });
  output = toolResults.formatToolResultOutput(result);
  parsed = JSON.parse(output);
  assert.ok(output.length <= 6000, 'serialized wrapper fits per-result limit');
  assert.match(parsed.result, /\.\.\. \[truncated\]$/);
  assert.equal(output, JSON.stringify({ result: parsed.result }));

  output = toolResults.formatToolResultOutput({ result: repeated('\n', 3000) });
  parsed = JSON.parse(output);
  assert.ok(output.length <= 6000, 'direct format also bounds escaped plain output');
  assert.match(parsed.result, /\.\.\. \[truncated\]$/);
});

test('exact uninhibited plain result fills the serialized wrapper limit', function() {
  var result = { result: repeated('x', 7000) };
  var output;
  toolResults.capToolResults([result], 12000, { includeCapNotice: false });
  output = toolResults.formatToolResultOutput(result);
  assert.equal(output.length, 6000);
  assert.equal(JSON.parse(output).result.length, 5987);
  assert.match(JSON.parse(output).result, /\.\.\. \[truncated\]$/);
});

test('errors count serialized escaping and fall back to bounded omission', function() {
  var result = { error: repeated('\n', 3000) };
  var output;

  toolResults.capToolResults([result], 12000, { includeCapNotice: true });
  output = toolResults.formatToolResultOutput(result);
  assert.ok(output.length <= 6000);
  assert.equal(JSON.parse(output).error, toolResults.TOOL_ERROR_OMISSION);

  output = toolResults.formatToolResultOutput({ error: '"' + repeated('\\', 2999) });
  assert.ok(output.length <= 6000);
  assert.equal(JSON.parse(output).error, toolResults.TOOL_ERROR_OMISSION);
});

test('shared budget counts wrappers, escapes, errors, array overhead and cap notice', function() {
  var results = [
    { id: 'c1', call_id: 'c1', name: 'lookup', result: repeated('"', 4000) },
    { id: 'c2', call_id: 'c2', name: 'lookup', result: repeated('x', 7000) },
    { id: 'c3', call_id: 'c3', name: 'lookup', error: repeated('\n', 2000) }
  ];
  var remaining;
  var outputs = '';
  var body;
  var i;

  remaining = toolResults.capToolResults(results, 12000, { includeCapNotice: true });
  for (i = 0; i < results.length; i += 1) {
    outputs += toolResults.formatToolResultOutput(results[i]);
  }
  assert.ok(serializedOutputTotal(results) + toolResults.TOOL_CAP_NOTICE.length <= 12000);
  assert.ok(outputs.length <= 12000);
  assert.ok(remaining >= 0);

  body = JSON.stringify(toolResults.sanitizeToolResults(results));
  assert.ok(body.length + 1 + toolResults.TOOL_CAP_NOTICE.length <= 12000,
    'text-mode serialized array plus notice fits the shared budget');
});

test('structured results remain valid JSON and oversized structured content becomes omission', function() {
  var result = {
    id: 's1',
    call_id: 's1',
    name: 'lookup',
    result: JSON.stringify({ data: repeated('x', 7000) }),
    _structuredResult: true
  };
  var output;
  var parsed;

  toolResults.capToolResults([result], 12000, { includeCapNotice: false });
  output = toolResults.formatToolResultOutput(result);
  parsed = JSON.parse(output);
  assert.ok(output.length <= 6000);
  assert.match(parsed.result.error, /per-result limit exceeded/);
  assert.equal(JSON.parse(JSON.stringify(parsed)).result.error, parsed.result.error);
});

test('structured null helper result stays visible and parseable', function() {
  var result = { id: 'n1', call_id: 'n1', name: 'lookup', result: 'null', _structuredResult: true };
  var output;
  toolResults.capToolResults([result], 12000, { includeCapNotice: false });
  output = toolResults.formatToolResultOutput(result);
  assert.deepEqual(JSON.parse(output), { result: null });
});

test('trusted mixed MCP envelope keeps readable text and structured content within budget', function() {
  var result = {
    id: 'm1',
    call_id: 'm1',
    name: 'mcp__tool',
    result: JSON.stringify({
      mcpResult: true,
      text: repeated('T', 7000),
      structuredContent: { data: repeated('d', 200) }
    }),
    _structuredResult: true,
    _mcpResultEnvelope: true
  };
  var output;
  var parsed;

  toolResults.capToolResults([result], 12000, { includeCapNotice: false });
  output = toolResults.formatToolResultOutput(result);
  parsed = JSON.parse(output);
  assert.ok(output.length <= 6000);
  assert.equal(parsed.result.mcpResult, true);
  assert.equal(parsed.result.textTruncated, true);
  assert.equal(parsed.result.structuredContent.data.length, 200);
  assert.ok(parsed.result.text.length > 0);
});

test('trusted mixed MCP envelope omits oversized structure while preserving short text', function() {
  var result = {
    id: 'm2',
    call_id: 'm2',
    name: 'mcp__tool',
    result: JSON.stringify({
      mcpResult: true,
      text: 'Readable text survives.',
      structuredContent: { data: repeated('z', 7000) }
    }),
    _structuredResult: true,
    _mcpResultEnvelope: true
  };
  var output;
  var parsed;

  toolResults.capToolResults([result], 12000, { includeCapNotice: true });
  output = toolResults.formatToolResultOutput(result);
  parsed = JSON.parse(output);
  assert.ok(output.length <= 6000);
  assert.equal(parsed.result.text, 'Readable text survives.');
  assert.match(parsed.result.structuredContent.error, /omitted/);
  assert.equal(parsed.result.structuredContentOmitted, true);
});

test('future-slot reservation and final cap notice share one serialized budget', function() {
  var first = [{ id: 'a', call_id: 'a', name: 'lookup', result: repeated('a', 7000) }];
  var second = [{ id: 'b', call_id: 'b', name: 'lookup', error: repeated('b', 7000) }];
  var remaining;
  var total;

  remaining = toolResults.capToolResults(first, 12000, { futureSlots: 1, includeCapNotice: false });
  remaining = toolResults.capToolResults(second, remaining, { futureSlots: 0, includeCapNotice: true });
  total = serializedOutputTotal(first) + serializedOutputTotal(second) + toolResults.TOOL_CAP_NOTICE.length;
  assert.ok(total <= 12000);
  assert.ok(remaining >= 0);
  assert.match(JSON.parse(toolResults.formatToolResultOutput(second[0])).error, /omitted|Omitted/);
});

test('sanitized helper results preserve metadata and notice text', function() {
  var sanitized = toolResults.sanitizeToolResults([
    { id: 'id-1', call_id: 'call-1', name: 'lookup', result: 'plain' },
    { id: 'id-2', call_id: 'call-2', name: 'lookup', error: 'bad' }
  ]);
  assert.deepEqual(sanitized, [
    { id: 'id-1', call_id: 'call-1', name: 'lookup', result: 'plain' },
    { id: 'id-2', call_id: 'call-2', name: 'lookup', error: 'bad' }
  ]);
  assert.equal(toolResults.buildToolCapNotice(), toolResults.TOOL_CAP_NOTICE);
  assert.match(toolResults.buildToolCapNotice(), /FINAL ANSWER ONLY/);
});

test('emoji-heavy plain truncation terminates and keeps valid JSON boundaries', { timeout: 2000 }, function() {
  var text = 'a' + repeated('\ud83d\ude00', 3000);
  var result = { result: text };
  var output;
  var parsed;

  toolResults.capToolResults([result], 12000, { includeCapNotice: false });
  output = toolResults.formatToolResultOutput(result);
  parsed = JSON.parse(output);
  assert.ok(output.length <= 6000);
  assert.match(parsed.result, /\.\.\. \[truncated\]$/);
  assert.equal(hasLoneSurrogate(parsed.result), false);
});

test('emoji-heavy MCP envelope truncation terminates and preserves readable text', { timeout: 2000 }, function() {
  var text = 'a' + repeated('\ud83d\ude00', 4000);
  var result = {
    id: 'emoji-mcp',
    call_id: 'emoji-call',
    name: 'mcp__tool',
    result: JSON.stringify({
      mcpResult: true,
      text: text,
      structuredContent: { ok: true }
    }),
    _structuredResult: true,
    _mcpResultEnvelope: true
  };
  var output;
  var parsed;

  toolResults.capToolResults([result], 12000, { includeCapNotice: false });
  output = toolResults.formatToolResultOutput(result);
  parsed = JSON.parse(output);
  assert.ok(output.length <= 6000);
  assert.equal(parsed.result.mcpResult, true);
  assert.equal(parsed.result.structuredContent.ok, true);
  assert.equal(parsed.result.textTruncated, true);
  assert.ok(parsed.result.text.length > 0);
  assert.equal(hasLoneSurrogate(parsed.result.text), false);
});

test('many long metadata IDs are capped in text mode without changing native IDs', { timeout: 2000 }, function() {
  var results = [];
  var i;
  var remaining;
  var sanitized;
  var body;
  var total;
  var originalId;
  var originalCallId;
  var originalName;

  for (i = 0; i < 80; i += 1) {
    results.push({
      id: 'id-' + i + '-' + repeated('i', 400),
      call_id: 'call-' + i + '-' + repeated('c', 400),
      name: 'name-' + i + '-' + repeated('n', 400),
      result: repeated('r', 7000)
    });
  }
  originalId = results[0].id;
  originalCallId = results[0].call_id;
  originalName = results[0].name;

  remaining = toolResults.capToolResults(results, 12000, { includeCapNotice: true });
  assert.ok(remaining >= 0);
  assert.equal(results[0].id, originalId);
  assert.equal(results[0].call_id, originalCallId);
  assert.equal(results[0].name, originalName);
  assert.equal(JSON.parse(JSON.stringify(results[0])).id, originalId);

  sanitized = toolResults.sanitizeToolResults(results);
  body = JSON.stringify(sanitized);
  assert.ok(body.length <= 12000);
  assert.ok(body.length + 1 + toolResults.TOOL_CAP_NOTICE.length <= 12000);
  assert.ok(sanitized[0].id.length < originalId.length);
  total = serializedOutputTotal(results) + toolResults.TOOL_CAP_NOTICE.length;
  assert.ok(total <= 12000);

  var directResults = [];
  for (i = 0; i < 80; i += 1) {
    directResults.push({
      id: 'direct-' + i + '-' + repeated('d', 400),
      call_id: 'direct-call-' + i + '-' + repeated('c', 400),
      name: 'direct-name-' + i + '-' + repeated('n', 400),
      result: 'ok'
    });
  }
  originalId = directResults[0].id;
  sanitized = toolResults.sanitizeToolResults(directResults);
  assert.ok(JSON.stringify(sanitized).length <= 12000);
  assert.equal(directResults[0].id, originalId);
});
