'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var FakeXMLHttpRequest = require('./helpers/fake_xhr');
var FakeLocalStorage = require('./helpers/fake_local_storage');
var installFakeTimers = require('./helpers/fake_timers');
var opencodeSession = require('../../src/pkjs/opencode_session');
var checks = require('../../src/pkjs/config_checks');

var mcpCounter = 0;

test.beforeEach(function() {
  FakeXMLHttpRequest.reset();
  opencodeSession.resetForTests();
  global.XMLHttpRequest = FakeXMLHttpRequest;
  global.localStorage = new FakeLocalStorage();
});

test.afterEach(function() {
  delete global.XMLHttpRequest;
  delete global.localStorage;
  opencodeSession.resetForTests();
});

function copy(value) {
  return JSON.parse(JSON.stringify(value));
}

function mcpUrl(name) {
  mcpCounter += 1;
  return 'https://' + name + '-' + mcpCounter + '.example.test/mcp';
}

function respondMcp(request, result, status) {
  var body = JSON.parse(request.body || '{}');
  request.respond(status || 200, {
    jsonrpc: '2.0',
    id: body.id,
    result: result || {}
  });
}

test('models and testProvider discover models from a raw provider draft without mutating it', function() {
  ['models', 'testProvider'].forEach(function(type, index) {
    var provider = {
      id: 'provider-' + index,
      name: 'Draft',
      endpoint: 'https://models.test/v1/chat/completions',
      apiKey: 'draft-secret',
      headers: [
        { name: 'X-Access', value: 'yes' },
        { name: 'CF-Access-Client-Id', value: 'id' }
      ],
      models: ['old-model']
    };
    var original = copy(provider);
    var result;
    var request;

    FakeXMLHttpRequest.reset();
    checks.run({ type: type, provider: provider }, function(value) {
      result = value;
    });
    request = FakeXMLHttpRequest.last();
    assert.equal(request.method, 'GET');
    assert.equal(request.url, 'https://models.test/v1/models');
    assert.equal(request.headers.Authorization, 'Bearer draft-secret');
    assert.equal(request.headers['X-Access'], 'yes');
    assert.equal(request.headers['CF-Access-Client-Id'], 'id');
    assert.equal(request.timeout, 15000);
    assert.equal(result, undefined);

    request.respond(200, { data: [{ id: 'model-b' }, { id: 'model-a' }] });
    assert.deepEqual(result, {
      ok: true,
      models: ['model-a', 'model-b'],
      message: '2 models loaded.'
    });
    assert.deepEqual(provider, original);
  });
});

test('models results are capped at the providers module limit', function() {
  var data = [];
  var i;
  var captured;
  for (i = 0; i < 230; i += 1) {
    data.push({ id: 'model-' + ('000' + i).slice(-3) });
  }
  checks.run({
    type: 'models',
    provider: { endpoint: 'https://models.test/v1', apiKey: 'secret', headers: [] }
  }, function(value) { captured = value; });
  FakeXMLHttpRequest.last().respond(200, { data: data });
  assert.equal(captured.ok, true);
  assert.equal(captured.models.length, 200);
  assert.equal(captured.models[0], 'model-000');
  assert.equal(captured.models[199], 'model-199');
  assert.equal(captured.message, '200 models loaded.');
});

test('models errors stay generic and reject unsafe provider headers before network', function() {
  var captured;
  var count = FakeXMLHttpRequest.instances.length;

  checks.run({
    type: 'testProvider',
    provider: {
      endpoint: 'https://models.test/v1/responses',
      apiKey: 'provider-secret',
      headers: [{ name: 'Authorization', value: 'Bearer leaked' }]
    }
  }, function(value) { captured = value; });
  assert.equal(FakeXMLHttpRequest.instances.length, count);
  assert.equal(captured.ok, false);
  assert.match(captured.error, /reserved request header/);
  assert.doesNotMatch(JSON.stringify(captured), /provider-secret|leaked/);

  captured = null;
  checks.run({
    type: 'testProvider',
    provider: {
      endpoint: 'https://models.test/v1/responses',
      apiKey: 'provider-secret'
    }
  }, function(value) { captured = value; });
  FakeXMLHttpRequest.last().respond(401, { error: { message: 'provider-secret echoed' } });
  assert.equal(captured.ok, false);
  assert.equal(captured.error, 'Could not load models (HTTP 401). Manual entry remains available.');
  assert.doesNotMatch(JSON.stringify(captured), /provider-secret|echoed/);

  captured = null;
  count = FakeXMLHttpRequest.instances.length;
  checks.run({
    type: 'models',
    provider: { endpoint: 'ftp://models.test/v1', apiKey: 'secret', headers: [] }
  }, function(value) { captured = value; });
  assert.equal(FakeXMLHttpRequest.instances.length, count);
  assert.equal(captured.ok, false);
  assert.match(captured.error, /valid HTTP or HTTPS endpoint/);

  captured = null;
  checks.run({ type: 'models', provider: { endpoint: '', apiKey: 'x' } }, function(value) { captured = value; });
  assert.equal(captured.ok, false);
  assert.match(captured.error, /Enter an endpoint/);
});

test('voices use llama.cpp props routing with encoded model and safe provider headers', function() {
  var provider = {
    endpoint: 'https://llama.example.test/proxy/v1/chat/completions',
    apiKey: 'llama-secret',
    headers: [{ name: 'X-Gateway', value: 'token' }]
  };
  var original = copy(provider);
  var captured;

  checks.run({
    type: 'voices',
    model: 'LFM3 Audio/model',
    provider: provider
  }, function(value) { captured = value; });
  var request = FakeXMLHttpRequest.last();

  assert.equal(request.method, 'GET');
  assert.equal(request.url, 'https://llama.example.test/proxy/props?model=LFM3%20Audio%2Fmodel');
  assert.equal(request.headers.Authorization, 'Bearer llama-secret');
  assert.equal(request.headers['X-Gateway'], 'token');
  assert.equal(request.timeout, 15000);
  request.respond(200, { voices: ['female', 'male', 'female', '', 42] });

  assert.deepEqual(captured, {
    ok: true,
    voices: ['female', 'male'],
    message: '2 voices loaded.'
  });
  assert.deepEqual(provider, original);
});

test('voices route llama-swap base endpoints through /props model query', function() {
  var captured;

  checks.run({
    type: 'voices',
    model: 'tts-model',
    provider: { endpoint: 'http://127.0.0.1:8081/v1', apiKey: '', headers: [] }
  }, function(value) { captured = value; });
  var request = FakeXMLHttpRequest.last();

  assert.equal(request.url, 'http://127.0.0.1:8081/props?model=tts-model');
  assert.equal(request.headers.Authorization, undefined);
  request.respond(200, { voices: ['giovanni'] });
  assert.deepEqual(captured, {
    ok: true,
    voices: ['giovanni'],
    message: '1 voice loaded.'
  });
});

test('voices reject unsafe headers and report unsupported providers without inventing voices', function() {
  var captured;
  var count = FakeXMLHttpRequest.instances.length;

  checks.run({
    type: 'voices',
    model: 'm',
    provider: {
      endpoint: 'https://llama.example.test/v1',
      apiKey: 'secret',
      headers: [{ name: 'Content-Type', value: 'text/plain' }]
    }
  }, function(value) { captured = value; });
  assert.equal(FakeXMLHttpRequest.instances.length, count);
  assert.equal(captured.ok, false);
  assert.equal(captured.error, 'Duplicate or reserved request header in row 1.');

  captured = null;
  checks.run({
    type: 'voices',
    model: 'm',
    provider: { endpoint: 'https://api.example.test/v1/audio/speech', apiKey: 'secret', headers: [] }
  }, function(value) { captured = value; });
  FakeXMLHttpRequest.last().respond(404, { error: 'secret body' });
  assert.equal(captured.ok, false);
  assert.match(captured.error, /not supported/);
  assert.doesNotMatch(JSON.stringify(captured), /secret/);

  captured = null;
  checks.run({
    type: 'voices',
    model: 'm',
    provider: { endpoint: 'https://api.example.test/v1', apiKey: 'secret', headers: [] }
  }, function(value) { captured = value; });
  FakeXMLHttpRequest.last().respond(200, { model_path: 'model.gguf' });
  assert.equal(captured.ok, false);
  assert.match(captured.error, /does not report supported voices/);
  assert.equal('voices' in captured, false);

  captured = null;
  checks.run({
    type: 'voices',
    model: 'm',
    provider: { endpoint: 'https://api.example.test/v1', apiKey: 'secret', headers: [] }
  }, function(value) { captured = value; });
  FakeXMLHttpRequest.last().respond(401, { error: 'secret echoed' });
  assert.equal(captured.ok, false);
  assert.match(captured.error, /HTTP 401/);
  assert.doesNotMatch(JSON.stringify(captured), /secret|echoed/);

  captured = null;
  checks.run({
    type: 'voices',
    model: 'm',
    provider: { endpoint: 'https://api.example.test/v1', apiKey: 'secret', headers: [] }
  }, function(value) { captured = value; });
  FakeXMLHttpRequest.last().networkError();
  assert.equal(captured.ok, false);
  assert.match(captured.error, /Could not reach provider/);
});

test('voices time out cleanly', function() {
  var captured;
  checks.run({
    type: 'voices',
    model: 'm',
    provider: { endpoint: 'https://api.example.test/v1', apiKey: '', headers: [] }
  }, function(value) { captured = value; });
  FakeXMLHttpRequest.last().timeOut();
  assert.equal(captured.ok, false);
  assert.match(captured.error, /timed out/);
});

test('testMcp runs initialize and tools/list, filters allowlist, and preserves raw draft', function() {
  var url = mcpUrl('tools');
  var serverDraft = {
    enabled: false,
    label: 'Docs Server',
    url: url,
    description: 'Lookup docs',
    allowedTools: 'search, related',
    readOnlyTools: 'search',
    maxToolCalls: '0',
    authorization: 'mcp-secret',
    headers: [{ name: 'X-MCP', value: 'yes' }]
  };
  var original = copy(serverDraft);
  var captured;

  checks.run({ type: 'testMcp', server: serverDraft }, function(value) { captured = value; });
  assert.equal(FakeXMLHttpRequest.instances.length, 1);
  var init = FakeXMLHttpRequest.instances[0];
  assert.equal(init.method, 'POST');
  assert.equal(init.url, url);
  assert.equal(init.headers.Authorization, 'Bearer mcp-secret');
  assert.equal(init.headers['X-MCP'], 'yes');
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.equal(init.headers.Accept, 'application/json, text/event-stream');
  assert.equal(init.headers['MCP-Protocol-Version'], '2025-06-18');
  assert.equal(JSON.parse(init.body).method, 'initialize');
  assert.equal(init.timeout, 30000);

  respondMcp(init, { protocolVersion: '2025-06-18', capabilities: { tools: {} } });
  assert.equal(FakeXMLHttpRequest.instances.length, 2);
  var notified = FakeXMLHttpRequest.instances[1];
  var notifiedBody = JSON.parse(notified.body);
  assert.equal(notifiedBody.method, 'notifications/initialized');
  assert.equal(notifiedBody.id, undefined);
  notified.respond(202, '');

  assert.equal(FakeXMLHttpRequest.instances.length, 3);
  var list = FakeXMLHttpRequest.instances[2];
  assert.equal(JSON.parse(list.body).method, 'tools/list');
  respondMcp(list, {
    tools: [
      { name: 'search', inputSchema: { type: 'object', properties: {} } },
      { name: 'write', inputSchema: { type: 'object', properties: {} } },
      { name: 'related', inputSchema: { type: 'object', properties: {} } }
    ]
  });

  assert.deepEqual(captured, {
    ok: true,
    tools: ['search', 'related'],
    message: '2 tools available.'
  });
  assert.deepEqual(serverDraft, original);
  assert.ok(FakeXMLHttpRequest.instances.every(function(request) {
    var method = JSON.parse(request.body || '{}').method;
    return method !== 'tools/call';
  }));
});

test('testMcp enforces HTTPS and returns generic errors without MCP response secrets', function() {
  var captured;
  var count = FakeXMLHttpRequest.instances.length;

  checks.run({
    type: 'testMcp',
    server: { label: 'Remote', url: 'http://remote.example.test/mcp' }
  }, function(value) { captured = value; });
  assert.equal(FakeXMLHttpRequest.instances.length, count);
  assert.equal(captured.ok, false);
  assert.match(captured.error, /must use HTTPS/);

  captured = null;
  var url = mcpUrl('private');
  checks.run({
    type: 'testMcp',
    server: {
      label: 'Private',
      url: url,
      authorization: 'server-secret',
      headers: [{ name: 'X-Key', value: 'header-secret' }]
    }
  }, function(value) { captured = value; });
  FakeXMLHttpRequest.last().respond(401, 'server-secret header-secret invalid token');
  assert.equal(captured.ok, false);
  assert.equal(captured.error, 'MCP server rejected credentials (HTTP 401).');
  assert.doesNotMatch(JSON.stringify(captured), /server-secret|header-secret|invalid token/);

  captured = null;
  checks.run({
    type: 'testMcp',
    server: { label: 'Network', url: mcpUrl('network') }
  }, function(value) { captured = value; });
  FakeXMLHttpRequest.last().networkError();
  assert.equal(captured.ok, false);
  assert.equal(captured.error, 'Could not reach MCP server.');
});

test('testMcp allows localhost HTTP and cleans reserved custom headers', function() {
  var captured;
  var url = 'http://127.0.0.1:9999/mcp';
  checks.run({
    type: 'testMcp',
    server: {
      label: 'Local',
      url: url,
      headers: [
        { name: 'Content-Type', value: 'text/plain' },
        { name: 'X-Good', value: 'ok' },
        { name: 'X-Bad\nName', value: 'no' }
      ]
    }
  }, function(value) { captured = value; });
  var init = FakeXMLHttpRequest.last();
  assert.equal(init.url, url);
  assert.equal(init.headers['X-Good'], 'ok');
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.equal(init.headers['X-Bad\nName'], undefined);

  respondMcp(init, { protocolVersion: '2025-06-18', capabilities: { tools: {} } });
  FakeXMLHttpRequest.last().respond(202, '');
  respondMcp(FakeXMLHttpRequest.last(), { tools: [] });
  assert.deepEqual(captured, {
    ok: true,
    tools: [],
    message: 'MCP server connected. No tools available.'
  });
});

test('testMcp total deadline spans pages and aborts remaining requests', function() {
  var timers = installFakeTimers();
  var captured;
  try {
    checks.run({
      type: 'testMcp',
      server: { label: 'Paged', url: mcpUrl('paged') }
    }, function(value) { captured = value; });
    var overall = timers.timers.filter(function(timer) { return timer.delay === 20000; })[0];
    assert.ok(overall);

    respondMcp(FakeXMLHttpRequest.instances[0], {
      protocolVersion: '2025-06-18',
      capabilities: { tools: {} }
    });
    FakeXMLHttpRequest.instances[1].respond(202, '');
    respondMcp(FakeXMLHttpRequest.instances[2], {
      tools: [{ name: 'first', inputSchema: { type: 'object', properties: {} } }],
      nextCursor: 'page-2'
    });

    assert.equal(FakeXMLHttpRequest.instances.length, 4);
    var pending = FakeXMLHttpRequest.instances[3];
    assert.equal(pending.aborted, false);
    assert.equal(overall.cleared, false);

    timers.run(overall.id);
    assert.deepEqual(captured, {
      ok: false,
      error: 'MCP server timed out.'
    });
    assert.equal(pending.aborted, true);
    assert.ok(timers.timers.filter(function(timer) {
      return timer.delay === 30000 && !timer.cleared;
    }).length === 0);
  } finally {
    timers.restore();
  }
});
