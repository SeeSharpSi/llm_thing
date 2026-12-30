'use strict';

var fs = require('node:fs');
var path = require('node:path');
var vm = require('node:vm');
var createFakePebble = require('../../js/helpers/fake_pebble');
var FakeLocalStorage = require('../../js/helpers/fake_local_storage');
var FakeXMLHttpRequest = require('../../js/helpers/fake_xhr');

var root = path.resolve(__dirname, '../../..');
var cachedSource;

function bundleSource() {
  if (!cachedSource) {
    cachedSource = fs.readFileSync(path.join(root, 'build/pebble-js-app.js'), 'utf8');
  }
  return cachedSource;
}

function createHarness(storageValues, options) {
  options = options || {};
  var pebble = createFakePebble({ manualSends: !!options.manualSends });
  var localStorage = new FakeLocalStorage(storageValues);
  var timers = options.timers;
  var sandbox = {
    Pebble: pebble,
    localStorage: localStorage,
    XMLHttpRequest: FakeXMLHttpRequest,
    navigator: {},
    console: { log: function() {}, error: function() {}, warn: function() {} },
    setTimeout: timers ? timers.setTimeout : setTimeout,
    clearTimeout: timers ? timers.clearTimeout : clearTimeout,
    Date: Date,
    Math: Math,
    JSON: JSON,
    encodeURIComponent: encodeURIComponent,
    decodeURIComponent: decodeURIComponent
  };

  FakeXMLHttpRequest.reset();
  vm.runInNewContext(bundleSource(), sandbox, { filename: 'build/pebble-js-app.js' });
  return { pebble: pebble, localStorage: localStorage, timers: timers };
}

function settingsHarness(updates, options) {
  var settings = Object.assign({
    Endpoint: 'https://offline.invalid/v1/responses',
    ApiKey: 'fixture-key',
    Model: 'fixture-model',
    ApiMode: 'responses',
    MaxToolCalls: 0
  }, updates || {});
  var harness = createHarness({
    llm_thing_settings: JSON.stringify(settings)
  }, options);
  harness.settings = settings;
  return harness;
}

function configRequest(pebble, data) {
  var replies = [];
  pebble.emit('configmessage', {
    data: JSON.parse(JSON.stringify(data)),
    respond: function(reply) { replies.push(JSON.parse(JSON.stringify(reply))); }
  });
  if (replies.length !== 1) {
    throw new Error('Expected one config reply for ' + data.type + ', got ' + replies.length);
  }
  return replies[0];
}

function saveSettings(pebble, updates) {
  var loaded = configRequest(pebble, { type: 'load' });
  if (!loaded.ok) {
    throw new Error('Settings load failed');
  }
  return configRequest(pebble, {
    type: 'save',
    settings: Object.assign({}, loaded.settings, updates)
  });
}

function sendText(pebble, requestId, text) {
  pebble.emit('appmessage', {
    payload: { RequestId: requestId, RequestText: text }
  });
}

function flushManualSends(pebble) {
  var max = 2000;
  var count = 0;
  while (pebble.pendingSendCount()) {
    if (count >= max) {
      throw new Error('AppMessage queue did not drain');
    }
    pebble.flushNextSend();
    count += 1;
  }
}

function responseChunks(pebble, requestId) {
  return pebble.messages.filter(function(message) {
    return message.ResponseChunk !== undefined &&
      Number(message.RequestId) === Number(requestId);
  });
}

function responseText(pebble, requestId) {
  return responseChunks(pebble, requestId).map(function(message) {
    return message.ResponseChunk;
  }).join('');
}

function responseErrors(pebble, requestId) {
  return pebble.messages.filter(function(message) {
    return message.ResponseError !== undefined &&
      (requestId === undefined || Number(message.RequestId) === Number(requestId));
  });
}

module.exports = {
  createHarness: createHarness,
  settingsHarness: settingsHarness,
  configRequest: configRequest,
  saveSettings: saveSettings,
  sendText: sendText,
  flushManualSends: flushManualSends,
  responseChunks: responseChunks,
  responseText: responseText,
  responseErrors: responseErrors
};
