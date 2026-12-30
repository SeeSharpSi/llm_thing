'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var path = require('node:path');
var load = require('./helpers/load_with_stubs');

var routesPath = path.resolve(__dirname, '../../src/pkjs/provider_routes');

function loadRoutes(endpointCache) {
  var routes = require(routesPath);
  return routes.create(endpointCache || {
    getCalls: [],
    get: function(endpoint, model) {
      this.getCalls.push({ endpoint: endpoint, model: model });
      return '';
    }
  });
}

function protocols(plan) {
  return plan.candidates.map(function(candidate) { return candidate.protocol; });
}

function urls(plan) {
  return plan.candidates.map(function(candidate) { return candidate.settings.Endpoint; });
}

test('remembered alternate protocol rotates first and derives only other suffixes', function() {
  var cache = {
    getCalls: [],
    get: function(endpoint, model) {
      this.getCalls.push({ endpoint: endpoint, model: model });
      return 'messages';
    }
  };
  var routes = loadRoutes(cache);
  var settings = {
    Endpoint: 'https://api.example.test/v1/responses',
    Model: 'test-model'
  };
  var plan = routes.buildEndpointPlan(settings);

  assert.equal(plan.rotationActive, true);
  assert.equal(plan.originalEndpoint, settings.Endpoint);
  assert.deepEqual(protocols(plan), ['messages', 'responses', 'chat']);
  assert.deepEqual(urls(plan), [
    'https://api.example.test/v1/messages',
    'https://api.example.test/v1/responses',
    'https://api.example.test/v1/chat/completions'
  ]);
  assert.deepEqual(cache.getCalls, [
    { endpoint: settings.Endpoint, model: 'test-model' }
  ]);
  assert.equal(settings.Endpoint, 'https://api.example.test/v1/responses', 'settings not mutated');
});

test('remembered chat-completions name maps to chat and preserves query and hash tail', function() {
  var configured = 'https://api.example.test/v1/MESSAGES/?api_ver=2023#frag';
  var cache = {
    getCalls: [],
    get: function(endpoint, model) {
      this.getCalls.push({ endpoint: endpoint, model: model });
      return 'chat-completions';
    }
  };
  var routes = loadRoutes(cache);
  var plan = routes.buildEndpointPlan({ Endpoint: configured, Model: 'm' });

  assert.deepEqual(protocols(plan), ['chat', 'responses', 'messages']);
  assert.deepEqual(urls(plan), [
    'https://api.example.test/v1/chat/completions?api_ver=2023#frag',
    'https://api.example.test/v1/responses?api_ver=2023#frag',
    configured
  ]);
  assert.deepEqual(cache.getCalls, [{ endpoint: configured, model: 'm' }]);
});

test('unknown or invalid remembered cache name falls back to configured protocol first', function() {
  var routes = loadRoutes({
    get: function() { return 'nonsense'; }
  });
  var plan = routes.buildEndpointPlan({
    Endpoint: 'https://api.example.test/v1/messages',
    Model: 'm'
  });

  assert.deepEqual(protocols(plan), ['messages', 'responses', 'chat']);
  assert.equal(urls(plan)[0], 'https://api.example.test/v1/messages');
});

test('pinned protocol keeps single configured candidate and skips cache', function() {
  var cache = {
    getCalls: [],
    get: function(endpoint, model) {
      this.getCalls.push({ endpoint: endpoint, model: model });
      return 'messages';
    }
  };
  var routes = loadRoutes(cache);
  var settings = {
    Endpoint: 'https://api.example.test/v1/responses',
    Model: 'm',
    _pinnedProtocol: true
  };
  var plan = routes.buildEndpointPlan(settings);

  assert.equal(plan.rotationActive, false);
  assert.deepEqual(protocols(plan), ['responses']);
  assert.deepEqual(urls(plan), ['https://api.example.test/v1/responses']);
  assert.deepEqual(cache.getCalls, []);
});

test('pinned protocol combines with explicit ApiMode without rewriting endpoint', function() {
  var routes = loadRoutes();
  var plan = routes.buildEndpointPlan({
    Endpoint: 'https://api.example.test/v1/chat/completions?x=1',
    Model: 'm',
    ApiMode: 'messages',
    _pinnedProtocol: true
  });

  assert.equal(plan.rotationActive, false);
  assert.deepEqual(protocols(plan), ['messages']);
  assert.deepEqual(urls(plan), ['https://api.example.test/v1/chat/completions?x=1']);
});

test('explicit ApiMode and custom endpoints keep single-endpoint plans without cache lookup', function() {
  var getCalls = [];
  var routes = loadRoutes({
    get: function(endpoint, model) {
      getCalls.push({ endpoint: endpoint, model: model });
      return 'messages';
    }
  });

  var explicit = routes.buildEndpointPlan({
    Endpoint: 'https://api.example.test/v1/chat/completions',
    Model: 'm',
    ApiMode: 'responses'
  });
  assert.equal(explicit.rotationActive, false);
  assert.deepEqual(protocols(explicit), ['responses']);
  assert.deepEqual(urls(explicit), ['https://api.example.test/v1/chat/completions']);

  var custom = routes.buildEndpointPlan({
    Endpoint: 'https://relay.internal.test/v1/generate?key=1',
    Model: 'm'
  });
  assert.equal(custom.rotationActive, false);
  assert.deepEqual(protocols(custom), ['responses']);
  assert.deepEqual(urls(custom), ['https://relay.internal.test/v1/generate?key=1']);

  var bare = routes.buildEndpointPlan({
    Endpoint: 'https://responses-proxy.internal.test',
    Model: 'm'
  });
  assert.equal(bare.rotationActive, false);
  assert.deepEqual(protocols(bare), ['responses']);
  assert.deepEqual(urls(bare), ['https://responses-proxy.internal.test']);

  assert.deepEqual(getCalls, []);
});

test('endpoint suffix recognition respects versioned path and ignores query and hash text', function() {
  var routes = loadRoutes();

  assert.equal(routes.endpointProtocol({ Endpoint: 'https://api.example.test/v1/messages' }), 'messages');
  assert.equal(routes.endpointProtocol({ Endpoint: 'https://api.example.test/v2/chat/completions?model=x' }), 'chat');
  assert.equal(routes.endpointProtocol({ Endpoint: 'https://api.example.test/v1/messages/?next=/chat/completions#x' }), 'messages');
  assert.equal(routes.endpointProtocol({ Endpoint: 'https://api.example.test/v1/responses?next=/messages' }), 'responses');
  assert.equal(routes.endpointProtocol({ Endpoint: 'https://api.example.test/v1/messages/extra' }), 'responses');
  assert.equal(routes.endpointProtocol({ Endpoint: 'https://api.example.test/v1/chat/completions#/messages' }), 'chat');
  assert.equal(routes.endpointProtocol({ Endpoint: 'https://api.example.test/v1/MESSAGES/' }), 'messages');
  assert.equal(routes.endpointProtocol({ Endpoint: 'https://api.example.test/v3/custom', ApiMode: 'chat-completions' }), 'chat');
});

test('configured endpoint analysis roots versioned path and keeps query/hash tail', function() {
  var routes = loadRoutes();
  var info = routes.analyzeConfiguredEndpoint(
    'HTTPS://API.Example.test/openai/v2/MESSAGES/?api_ver=2023#frag'
  );

  assert.deepEqual(info, {
    protocol: 'messages',
    root: 'HTTPS://API.Example.test/openai/v2',
    tail: '?api_ver=2023#frag'
  });
  assert.equal(routes.analyzeConfiguredEndpoint('https://api.example.test/v1/generate'), null);
  assert.equal(routes.analyzeConfiguredEndpoint('not a url'), null);
});

test('endpoint predicates and cache protocol name helpers stay consistent', function() {
  var routes = loadRoutes();

  assert.equal(routes.isChatEndpoint({ Endpoint: 'https://api.example.test/v1/chat/completions' }), true);
  assert.equal(routes.isMessagesEndpoint({ Endpoint: 'https://api.example.test/v1/messages' }), true);
  assert.equal(routes.isOpenAiResponsesEndpoint({ Endpoint: 'https://api.openai.com/v1/responses' }), true);
  assert.equal(routes.isOpenAiResponsesEndpoint({ Endpoint: 'https://api.openai.com/v1/chat/completions' }), false);
  assert.equal(routes.isOpenAiResponsesEndpoint({ Endpoint: 'https://proxy.example.test/v1/responses' }), false);

  assert.equal(routes.internalProtocolFromCacheName('chat-completions'), 'chat');
  assert.equal(routes.internalProtocolFromCacheName('messages'), 'messages');
  assert.equal(routes.internalProtocolFromCacheName('bogus'), '');
  assert.equal(routes.cacheProtocolNameFromInternal('chat'), 'chat-completions');
  assert.equal(routes.cacheProtocolNameFromInternal('responses'), 'responses');
  assert.equal(routes.isExplicitApiMode({ ApiMode: 'auto' }), false);
  assert.equal(routes.isExplicitApiMode({ ApiMode: 'messages' }), true);
  assert.deepEqual(routes.shallowCopySettings({ A: 1 }), { A: 1 });
  assert.equal(routes.shallowCopySettings(null).A, undefined);
});

test('loadWithStubs can isolate provider_routes without external module state', function() {
  var modulePath = require.resolve(routesPath);
  load.clearModule(routesPath);
  var fresh = load.loadWithStubs(routesPath, {});
  assert.equal(fresh.create().endpointProtocol({ Endpoint: 'https://x.test/v1/messages' }), 'messages');
  delete require.cache[modulePath];
});
