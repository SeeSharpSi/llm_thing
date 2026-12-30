'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var path = require('node:path');
var common = require('../../src/pkjs/settings');
var FakeXMLHttpRequest = require('./helpers/fake_xhr');
var FakeLocalStorage = require('./helpers/fake_local_storage');
var load = require('./helpers/load_with_stubs');
var validation = require('../../src/pkjs/tool_validation');

var toolsPath = path.resolve(__dirname, '../../src/pkjs/tools');
var watchPath = path.resolve(__dirname, '../../src/pkjs/watch');
var timelineStorePath = path.resolve(__dirname, '../../src/pkjs/timeline_store');
var webFetchPath = path.resolve(__dirname, '../../src/pkjs/web_fetch');
var memoryStorePath = path.resolve(__dirname, '../../src/pkjs/memory_store');
var pluginActionsPath = path.resolve(__dirname, '../../src/pkjs/plugin_actions');

function createHarness() {
  FakeXMLHttpRequest.reset();
  global.XMLHttpRequest = FakeXMLHttpRequest;
  global.localStorage = new FakeLocalStorage();

  var watch = {
    progress: [],
    isCurrentRequest: function() { return true; },
    trackXhr: function(id, request) { return true; },
    untrackXhr: function() {},
    progressToolStart: function(id, name, detail) { watch.progress.push(['start', name, detail]); },
    progressDone: function(id, name, detail) { watch.progress.push(['done', name, detail]); },
    requestHealthInfo: function(query, id, callback) { callback(null, '{}'); }
  };
  var commonStub = {};
  Object.keys(common).forEach(function(key) { commonStub[key] = common[key]; });
  commonStub.logDebug = function() {};
  var pluginActions = load.loadWithStubs(pluginActionsPath, { './watch': watch });
  var tools = load.loadWithStubs(toolsPath, {
    './settings': commonStub,
    './watch': watch,
    './plugin_actions': pluginActions
  });
  return { tools: tools, watch: watch };
}

function discoverAll(harness, requestId) {
  var result;
  harness.tools.discoverPhoneTools({
    McpServersJson: '[]',
    PebbleMemoryToolEnabled: true,
    WebSearchEnabled: true,
    SleepToolEnabled: true,
    GeolocationToolEnabled: true,
    TimelineToolEnabled: true,
    HealthToolEnabled: true
  }, requestId, function(error, definitions, map) {
    result = { error: error, definitions: definitions, map: map };
  });
  assert.equal(result.error, null);
  return result;
}

function captureCalls(map, names, calls) {
  names.forEach(function(name) {
    map[name].call = function(args, requestId, callback) {
      calls[name] = args;
      callback(null, '{}');
    };
  });
}

test.afterEach(function() {
  delete global.XMLHttpRequest;
  delete global.localStorage;
  load.clearModule(toolsPath);
  load.clearModule(watchPath);
  load.clearModule(timelineStorePath);
  load.clearModule(webFetchPath);
  load.clearModule(memoryStorePath);
  load.clearModule(pluginActionsPath);
});

test('validator remains strict without coercion metadata', function() {
  var schema = {
    type: 'object',
    additionalProperties: false,
    required: ['count'],
    properties: {
      count: { type: 'integer', minimum: 0, maximum: 10 },
      mode: { type: 'string', enum: ['a', 'b'] },
      nested: {
        type: 'object',
        additionalProperties: false,
        properties: { flag: { type: 'boolean' } }
      }
    }
  };

  assert.equal(validation.validateToolArgs({ count: 5, mode: 'a', nested: { flag: true } }, schema), '');
  assert.equal(validation.validateToolArgs({ count: '5' }, schema), 'count must be an integer');
  assert.equal(validation.validateToolArgs({ count: 11 }, schema), 'count must be 10 or less');
  assert.equal(validation.validateToolArgs({ count: 1, extra: true }, schema), 'Unsupported tool argument: extra');
  assert.equal(validation.validateToolArgs({ count: 1, nested: { flag: 'true' } }, schema), 'nested.flag must be a boolean');
  assert.equal(validation.validateToolArgs({}, schema), 'Missing required tool argument: count');
});

test('required keys must be own properties and allow empty strings only for string schemas', function() {
  var schema = {
    type: 'object',
    additionalProperties: false,
    required: ['query'],
    properties: { query: { type: 'string' } }
  };
  var inheritedValue = Object.create({ query: 'inherited' });
  var inheritedEmpty = Object.create({ query: '' });

  assert.equal(validation.validateToolArgs({ query: '' }, schema), '');
  assert.equal(validation.validateToolArgs({ query: 'note' }, schema), '');
  assert.equal(validation.validateToolArgs({}, schema), 'Missing required tool argument: query');
  assert.equal(validation.validateToolArgs(inheritedValue, schema), 'Missing required tool argument: query');
  assert.equal(validation.validateToolArgs(inheritedEmpty, schema), 'Missing required tool argument: query');
  assert.equal(validation.validateToolArgs(Object.create({ query: 'ignored' }), {
    type: 'object',
    additionalProperties: false,
    properties: { query: { type: 'string' } }
  }), '');

  var minLengthSchema = {
    type: 'object',
    additionalProperties: false,
    required: ['query'],
    properties: { query: { type: 'string', minLength: 1 } }
  };
  assert.equal(validation.validateToolArgs({ query: '' }, minLengthSchema), 'query must have length 1 or greater');
  assert.equal(validation.validateToolArgs({ query: 'x' }, minLengthSchema), '');

  var metricsSchema = {
    type: 'object',
    additionalProperties: false,
    required: ['metrics'],
    properties: { metrics: { type: 'array', minItems: 1, items: { type: 'string' } } }
  };
  assert.equal(validation.validateToolArgs({ metrics: '' }, metricsSchema), 'Missing required tool argument: metrics');
  assert.equal(validation.validateToolArgs({ metrics: [] }, metricsSchema), 'metrics must be nonempty');
  assert.equal(validation.validateToolArgs({ metrics: ['steps'] }, metricsSchema), '');
});

test('MCP empty string query validates and calls while missing query is rejected', function() {
  var harness = createHarness();
  var discovered;
  var results;
  var missing;
  var callBody;

  harness.tools.discoverPhoneTools({
    McpServersJson: JSON.stringify([{
      enabled: true,
      label: 'Docs',
      url: 'https://docs.example.test',
      readOnlyTools: 'search'
    }]),
    MaxToolCalls: 6
  }, 704, function(error, definitions, map) {
    discovered = { error: error, definitions: definitions, map: map };
  });
  FakeXMLHttpRequest.instances[0].respond(200, { result: { protocolVersion: '2025-06-18' } });
  FakeXMLHttpRequest.instances[1].respond(202, '');
  FakeXMLHttpRequest.instances[2].respond(200, {
    result: {
      tools: [{
        name: 'search',
        description: 'Search docs',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['query'],
          properties: { query: { type: 'string' } }
        }
      }]
    }
  });
  assert.equal(discovered.error, null);
  assert.equal(discovered.definitions.length, 1);
  var toolName = discovered.definitions[0].name;

  harness.tools.runToolCalls(704, [{
    id: 'empty-query',
    name: toolName,
    arguments: { query: '' }
  }], discovered.map, function(value) { results = value; });
  assert.equal(FakeXMLHttpRequest.instances.length, 4);
  callBody = JSON.parse(FakeXMLHttpRequest.instances[3].body);
  assert.deepEqual(callBody.params.arguments, { query: '' });
  FakeXMLHttpRequest.instances[3].respond(200, { result: { content: [{ type: 'text', text: 'ok' }] } });
  assert.equal(results[0].error, undefined);
  assert.equal(results[0].result, 'ok');

  harness.tools.runToolCalls(705, [{
    id: 'missing-query',
    name: toolName,
    arguments: {}
  }], discovered.map, function(value) { missing = value; });
  assert.equal(FakeXMLHttpRequest.instances.length, 4);
  assert.deepEqual(missing.map(function(item) { return item.error; }), ['Missing required tool argument: query']);
});

test('argument coercion allowlist covers only explicitly known read-only tools', function() {
  ['pebble_memory_search', 'web_fetch', 'pebble_get_location', 'pebble_timeline_list_pins', 'pebble_health_info'].forEach(function(name) {
    assert.equal(validation.allowsArgumentCoercion({ kind: 'builtin', builtinName: name }), true, name);
  });
  assert.equal(validation.allowsArgumentCoercion({
    kind: 'builtin', builtinName: 'pebble_plugin_status_current', readOnly: true
  }), true);
  assert.equal(validation.allowsArgumentCoercion({
    kind: 'mcp', toolName: 'lookup', server: { readOnlyTools: ['lookup'] }
  }), true);

  assert.equal(validation.allowsArgumentCoercion({ kind: 'builtin', builtinName: 'pebble_memory_save' }), false);
  assert.equal(validation.allowsArgumentCoercion({ kind: 'builtin', builtinName: 'pebble_memory_delete' }), false);
  assert.equal(validation.allowsArgumentCoercion({ kind: 'builtin', builtinName: 'pebble_timeline_create_pin' }), false);
  assert.equal(validation.allowsArgumentCoercion({ kind: 'builtin', builtinName: 'pebble_timeline_create_reminder' }), false);
  assert.equal(validation.allowsArgumentCoercion({ kind: 'builtin', builtinName: 'pebble_timeline_edit_pin' }), false);
  assert.equal(validation.allowsArgumentCoercion({ kind: 'builtin', builtinName: 'pebble_timeline_delete_pin' }), false);
  assert.equal(validation.allowsArgumentCoercion({ kind: 'builtin', builtinName: 'sleep' }), false);
  assert.equal(validation.allowsArgumentCoercion({ kind: 'builtin', builtinName: 'schema_test' }), false);
  assert.equal(validation.allowsArgumentCoercion({ kind: 'builtin', name: 'execute', builtinName: 'execute' }), false);
  assert.equal(validation.allowsArgumentCoercion({ kind: 'builtin', builtinName: 'unknown', readOnly: true }), false);
  assert.equal(validation.allowsArgumentCoercion({
    kind: 'builtin', builtinName: 'pebble_plugin_status_current', readOnly: false
  }), false);
  assert.equal(validation.allowsArgumentCoercion({
    kind: 'builtin', builtinName: 'web_fetch', validate: function() { return ''; }
  }), false);
  assert.equal(validation.allowsArgumentCoercion({
    kind: 'mcp', toolName: 'lookup', server: { readOnlyTools: ['other'] }
  }), false);
  assert.equal(validation.allowsArgumentCoercion({ kind: 'mcp', toolName: 'lookup', server: {} }), false);
  assert.equal(validation.allowsArgumentCoercion({ kind: 'plugin' }), false);
  assert.equal(validation.allowsArgumentCoercion(null), false);
});

test('coerceToolArgs converts safe numeric and boolean strings only when strings are not accepted', function() {
  var schema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      intValue: { type: 'integer' },
      numValue: { type: 'number' },
      boolTrue: { type: 'boolean' },
      boolFalse: { type: 'boolean' },
      unionValue: { type: ['string', 'integer'] },
      nullableInt: { type: ['integer', 'null'] },
      textValue: { type: 'string' }
    }
  };
  var result = validation.coerceToolArgs({
    intValue: ' 42 ',
    numValue: '-1.25',
    boolTrue: 'true',
    boolFalse: 'false',
    unionValue: '5',
    nullableInt: '7',
    textValue: '5'
  }, schema);

  assert.strictEqual(result.intValue, 42);
  assert.strictEqual(result.numValue, -1.25);
  assert.strictEqual(result.boolTrue, true);
  assert.strictEqual(result.boolFalse, false);
  assert.strictEqual(result.unionValue, '5');
  assert.strictEqual(result.nullableInt, 7);
  assert.strictEqual(result.textValue, '5');

  var ambiguousSchema = {
    type: 'object',
    properties: {
      a: { type: 'integer' }, b: { type: 'integer' }, c: { type: 'integer' },
      d: { type: 'integer' }, e: { type: 'integer' },
      f: { type: 'number' }, g: { type: 'number' }, h: { type: 'boolean' },
      i: { type: 'boolean' }, j: { type: 'boolean' }, k: { type: 'boolean' },
      empty: { type: 'integer' }
    }
  };
  var ambiguous = validation.coerceToolArgs({
    a: '05', b: '+5', c: '1.0', d: '1e2', e: '',
    f: '.5', g: '1.', h: 'TRUE', i: '1', j: 'yes', k: '0',
    empty: ''
  }, ambiguousSchema);
  assert.strictEqual(ambiguous.a, '05');
  assert.strictEqual(ambiguous.b, '+5');
  assert.strictEqual(ambiguous.c, '1.0');
  assert.strictEqual(ambiguous.d, '1e2');
  assert.strictEqual(ambiguous.e, '');
  assert.strictEqual(ambiguous.f, '.5');
  assert.strictEqual(ambiguous.g, '1.');
  assert.strictEqual(ambiguous.h, 'TRUE');
  assert.strictEqual(ambiguous.i, '1');
  assert.strictEqual(ambiguous.j, 'yes');
  assert.strictEqual(ambiguous.k, '0');
  assert.strictEqual(ambiguous.empty, '');
});

test('coerceToolArgs parses nested JSON containers and recurses without mutating input', function() {
  var schema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      metrics: { type: 'array', minItems: 1, items: { type: 'string', enum: ['steps', 'heart_rate'] } },
      filter: {
        type: 'object',
        additionalProperties: false,
        properties: {
          limit: { type: 'integer' },
          active: { type: 'boolean' },
          tags: { type: 'array', items: { type: 'string' } },
          nested: {
            type: 'object',
            additionalProperties: false,
            properties: { count: { type: 'number' } }
          }
        }
      },
      ids: { type: 'array', items: { type: 'integer' } },
      objectText: { type: 'object', additionalProperties: false, properties: { value: { type: 'string' } } },
      text: { type: 'string' }
    }
  };
  var input = {
    metrics: '["steps","heart_rate"]',
    filter: '{"limit":"5","active":"true","tags":"[\\"a\\",\\"b\\"]","nested":"{\\"count\\":\\"1.5\\"}"}',
    ids: '["1",2]',
    objectText: '{"value":"keep"}',
    text: '{"value":"keep string"}'
  };
  var originalSnapshot = JSON.stringify(input);
  var result = validation.coerceToolArgs(input, schema);

  assert.deepEqual(result.metrics, ['steps', 'heart_rate']);
  assert.deepEqual(result.filter, { limit: 5, active: true, tags: ['a', 'b'], nested: { count: 1.5 } });
  assert.deepEqual(result.ids, [1, 2]);
  assert.deepEqual(result.objectText, { value: 'keep' });
  assert.strictEqual(result.text, '{"value":"keep string"}');
  assert.equal(JSON.stringify(input), originalSnapshot);
  assert.equal(validation.validateToolArgs(result, schema), '');

  var unchanged = validation.coerceToolArgs({
    metrics: 'steps',
    filter: '[]',
    ids: '{bad',
    objectText: '{"__proto__":{"polluted":true}}',
    text: ''
  }, schema);
  assert.strictEqual(unchanged.metrics, 'steps');
  assert.strictEqual(unchanged.filter, '[]');
  assert.strictEqual(unchanged.ids, '{bad');
  assert.equal(Object.prototype.polluted, undefined);
  assert.strictEqual(unchanged.text, '');
});

test('read-only built-ins receive coerced arguments while mutations and unknown tools stay strict', function() {
  var harness = createHarness();
  var discovered = discoverAll(harness, 700);
  var calls = {};
  var strictCalls = 0;
  var results;
  var names = [
    'pebble_memory_search', 'web_fetch', 'sleep', 'pebble_get_location',
    'pebble_timeline_list_pins', 'pebble_health_info'
  ];

  captureCalls(discovered.map, names, calls);
  harness.tools.runToolCalls(700, [
    { id: 'memory', name: 'pebble_memory_search', arguments: { query: 'note', limit: '2' } },
    { id: 'web', name: 'web_fetch', arguments: { url: 'https://example.test', offset: '10', limit: '25' } },
    { id: 'geo', name: 'pebble_get_location', arguments: { enableHighAccuracy: 'true', timeoutMs: '5000', maximumAgeMs: '0' } },
    { id: 'list', name: 'pebble_timeline_list_pins', arguments: { limit: '2' } },
    { id: 'health', name: 'pebble_health_info', arguments: { metrics: '["steps","heart_rate"]', range: 'last_7d' } }
  ], discovered.map, function(value) { results = value; });

  assert.deepEqual(results.map(function(item) { return item.error; }), [undefined, undefined, undefined, undefined, undefined]);
  assert.equal(calls.pebble_memory_search.limit, 2);
  assert.equal(calls.web_fetch.offset, 10);
  assert.equal(calls.web_fetch.limit, 25);
  assert.strictEqual(calls.pebble_get_location.enableHighAccuracy, true);
  assert.strictEqual(calls.pebble_get_location.timeoutMs, 5000);
  assert.strictEqual(calls.pebble_get_location.maximumAgeMs, 0);
  assert.equal(calls.pebble_timeline_list_pins.limit, 2);
  assert.deepEqual(calls.pebble_health_info.metrics, ['steps', 'heart_rate']);

  names.concat([
    'pebble_memory_save', 'pebble_memory_delete', 'pebble_timeline_create_pin',
    'pebble_timeline_edit_pin', 'pebble_timeline_delete_pin'
  ]).forEach(function(name) {
    if (discovered.map[name]) {
      discovered.map[name].call = function(args, requestId, callback) {
        strictCalls += 1;
        callback(null, '{}');
      };
    }
  });
  harness.tools.runToolCalls(701, [
    { id: 'sleep-string', name: 'sleep', arguments: { milliseconds: '5' } },
    { id: 'save-number', name: 'pebble_memory_save', arguments: { text: 5 } },
    { id: 'delete-number', name: 'pebble_memory_delete', arguments: { id: 5 } },
    { id: 'create-string', name: 'pebble_timeline_create_pin', arguments: { title: 'Pin', time: '2030-01-01T00:00:00Z', remindMinutesBefore: '5' } },
    { id: 'edit-string', name: 'pebble_timeline_edit_pin', arguments: { id: 'x', durationMinutes: '5' } },
    { id: 'edit-empty', name: 'pebble_timeline_edit_pin', arguments: { id: 'x', durationMinutes: '' } },
    { id: 'delete-bool', name: 'pebble_timeline_delete_pin', arguments: { id: true } },
    { id: 'web-empty-offset', name: 'web_fetch', arguments: { url: 'https://example.test', offset: '' } },
    { id: 'geo-bad-bool', name: 'pebble_get_location', arguments: { enableHighAccuracy: 'yes' } },
    { id: 'health-empty', name: 'pebble_health_info', arguments: { metrics: '' } },
    { id: 'health-invalid', name: 'pebble_health_info', arguments: { metrics: '["steps",3]' } },
    { id: 'list-number-cursor', name: 'pebble_timeline_list_pins', arguments: { cursor: 7 } }
  ], discovered.map, function(value) { results = value; });

  assert.equal(strictCalls, 0);
  assert.deepEqual(results.map(function(item) { return item.error; }), [
    'milliseconds must be an integer',
    'text must be a string',
    'id must be a string',
    'remindMinutesBefore must be an integer',
    'durationMinutes must be an integer',
    'durationMinutes must be an integer',
    'id must be a string',
    'offset must be an integer',
    'enableHighAccuracy must be a boolean',
    'Missing required tool argument: metrics',
    'metrics[1] must be a string',
    'cursor must be a string'
  ]);
});

test('plugin source tools coerce declared arguments but other custom and MCP tools stay strict', function() {
  var harness = createHarness();
  var sourceCalls = [];
  var customCalls = 0;
  var results;
  var sourceMap = {
    source: {
      kind: 'builtin',
      name: 'source',
      builtinName: 'pebble_plugin_status_current',
      readOnly: true,
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: 16 },
          properties: { type: 'array', uniqueItems: true, items: { type: 'string' } }
        }
      },
      call: function(args, requestId, callback) {
        sourceCalls.push(args);
        callback(null, '{}');
      }
    },
    custom: {
      kind: 'builtin',
      name: 'custom',
      builtinName: 'custom_read',
      readOnly: true,
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          count: { type: 'integer' },
          flag: { type: 'boolean' },
          nested: { type: 'object', additionalProperties: false, properties: { id: { type: 'integer' } } }
        }
      },
      call: function(args, requestId, callback) {
        customCalls += 1;
        callback(null, '{}');
      }
    }
  };

  harness.tools.runToolCalls(702, [
    { id: 'source', name: 'source', arguments: { limit: '1', properties: '["value"]' } },
    { id: 'custom-int', name: 'custom', arguments: { count: '5' } },
    { id: 'custom-bool', name: 'custom', arguments: { flag: 'true' } },
    { id: 'custom-nested', name: 'custom', arguments: { nested: '{"id":"5"}' } }
  ], sourceMap, function(value) { results = value; });

  assert.equal(results[0].error, undefined);
  assert.deepEqual(sourceCalls, [{ limit: 1, properties: ['value'] }]);
  assert.deepEqual(results.slice(1).map(function(item) { return item.error; }), [
    'count must be an integer',
    'flag must be a boolean',
    'nested must be an object'
  ]);
  assert.equal(customCalls, 0);

  var mcpInfo = { kind: 'mcp', toolName: 'lookup', server: { readOnlyTools: ['lookup'] } };
  var mcpSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      filter: {
        type: 'object',
        additionalProperties: false,
        properties: { limit: { type: 'integer' }, active: { type: 'boolean' } }
      },
      ids: { type: 'array', items: { type: 'integer' } }
    }
  };
  assert.equal(validation.allowsArgumentCoercion(mcpInfo), true);
  var mcpArgs = validation.coerceToolArgs({ filter: '{"limit":"3","active":"true"}', ids: '["4"]' }, mcpSchema);
  assert.deepEqual(mcpArgs, { filter: { limit: 3, active: true }, ids: [4] });
  assert.equal(validation.validateToolArgs(mcpArgs, mcpSchema), '');
});

test('built-in Timeline schemas retain fields, safety instructions, and reduced wire size', function() {
  var harness = createHarness();
  var discovered;
  harness.tools.discoverPhoneTools({
    McpServersJson: '[]',
    TimelineToolEnabled: true
  }, 703, function(error, definitions, map) {
    discovered = { error: error, definitions: definitions, map: map };
  });
  assert.equal(discovered.error, null);
  var byName = {};
  discovered.definitions.forEach(function(definition) { byName[definition.name] = definition; });
  var expectedFields = {
    pebble_timeline_create_reminder: [
      'title', 'time', 'reminderTime', 'remindMinutesBefore', 'durationMinutes', 'body',
      'locationName', 'pinIcon', 'reminderIcon', 'createNotificationTitle', 'createNotificationBody'
    ],
    pebble_timeline_create_pin: [
      'time', 'durationMinutes', 'pinType', 'title', 'subtitle', 'body', 'locationName', 'icon',
      'reminderTime', 'remindMinutesBefore', 'reminderTitle', 'reminderIcon'
    ],
    pebble_timeline_delete_pin: ['id'],
    pebble_timeline_list_pins: ['limit', 'cursor'],
    pebble_timeline_edit_pin: [
      'id', 'title', 'time', 'durationMinutes', 'pinType', 'subtitle', 'body', 'locationName',
      'icon', 'pinIcon', 'reminderTime', 'remindMinutesBefore', 'clearReminder', 'reminderTitle',
      'reminderIcon', 'createNotificationTitle', 'createNotificationBody'
    ]
  };
  var names = Object.keys(expectedFields);
  var timelineDefinitions = names.map(function(name) {
    assert.equal(byName[name].parameters.additionalProperties, false, name);
    assert.deepEqual(Object.keys(byName[name].parameters.properties).sort(), expectedFields[name].slice().sort(), name);
    return byName[name];
  });
  var wire = timelineDefinitions.map(function(definition) {
    return {
      name: definition.name,
      type: 'function',
      function: { name: definition.name, description: definition.description, parameters: definition.parameters }
    };
  });
  assert.ok(JSON.stringify(timelineDefinitions).length <= 7000, 'Timeline definitions stay compact');
  assert.ok(JSON.stringify(wire).length <= 7400, 'Timeline wire payload stays compact');
  assert.match(byName.pebble_timeline_create_reminder.description, /scheduled reminder notification attached to the pin/i);
  assert.match(byName.pebble_timeline_create_reminder.description, /does not create an OS\/system alarm/i);
  assert.match(byName.pebble_timeline_create_pin.description, /generates a new id/);
  assert.match(byName.pebble_timeline_edit_pin.description, /Only supplied fields change/);
  assert.match(byName.pebble_timeline_edit_pin.description, /integer or enum fields/);
  assert.match(byName.pebble_timeline_edit_pin.description, /clearReminder:true/);
  assert.match(byName.pebble_timeline_list_pins.description, /nextCursor/);
  assert.match(byName.pebble_timeline_list_pins.description, /titleTruncated\/timeTruncated/);
  assert.match(byName.pebble_timeline_create_reminder.parameters.properties.createNotificationTitle.description, /legacy HTTP Timeline API only; ignored on local pins/);
  assert.match(byName.pebble_timeline_edit_pin.parameters.properties.createNotificationBody.description, /legacy HTTP Timeline API only; ignored on local pins/);
});
