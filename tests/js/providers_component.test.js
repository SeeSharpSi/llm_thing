'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var JSDOM = require('jsdom').JSDOM;
var FakeXHR = require('./helpers/fake_xhr');
var manager = require('../legacy/providers_manager_component');
var choice = require('../legacy/provider_choice_component');
var modelChoice = require('../legacy/model_choice_component');

function createField(initial) {
  var value = initial;
  var listeners = {};
  return {
    get: function() { return value; },
    set: function(next) {
      value = next;
      (listeners.change || []).forEach(function(listener) { listener(); });
    },
    on: function(name, listener) {
      listeners[name] = listeners[name] || [];
      listeners[name].push(listener);
    },
    trigger: function() {}
  };
}

function createManager(clay) {
  var dom = new JSDOM('<!doctype html><html><body>' + manager.template +
    '<div class="component-submit"><button type="button">Save</button></div></body></html>');
  var root = dom.window.document.querySelector('.component.providers-manager');
  var target = root.querySelector('[data-manipulator-target]');
  var events = [];
  var item = {
    config: {},
    $element: [root],
    $manipulatorTarget: { set: function(name, value) { if (name === 'value') { target.value = value; } } },
    trigger: function(name) { events.push(name); return item; }
  };
  Object.assign(item, manager.manipulator);
  Object.keys(item).forEach(function(key) {
    if (typeof item[key] === 'function') { item[key] = item[key].bind(item); }
  });
  dom.window.XMLHttpRequest = FakeXHR;
  FakeXHR.reset();
  manager.initialize.call(item, null, clay);
  return { item: item, root: root, events: events, dom: dom };
}

function createChoice(options) {
  var dom = new JSDOM('<!doctype html><html><body>' + choice.template + '</body></html>');
  var root = dom.window.document.querySelector('.component.provider-choice');
  var target = root.querySelector('[data-manipulator-target]');
  var config = Object.assign({
    providersKey: 'ProvidersJson',
    modelKey: 'Model',
    allowNone: false
  }, options && options.config);
  var providerField = createField(options && options.providers || '[]');
  var modelField = createField(options && options.model || '');
  var fields = {};
  fields[config.providersKey] = providerField;
  fields[config.modelKey] = modelField;
  var afterBuild = [];
  var clay = {
    EVENTS: { AFTER_BUILD: 'after-build' },
    on: function(name, listener) { if (name === 'after-build') { afterBuild.push(listener); } },
    getItemByMessageKey: function(key) { return fields[key] || null; }
  };
  var events = [];
  var item = {
    config: config,
    $element: [root],
    $manipulatorTarget: { set: function(name, value) { if (name === 'value') { target.value = value; } } },
    trigger: function(name) { events.push(name); return item; }
  };
  Object.assign(item, choice.manipulator);
  item.get = item.get.bind(item);
  item.set = item.set.bind(item);
  choice.initialize.call(item, null, clay);
  afterBuild.forEach(function(listener) { listener(); });
  return {
    item: item, root: root, events: events, dom: dom,
    providerField: providerField, modelField: modelField
  };
}

test('providers manager renders, edits, adds and removes saved providers', function() {
  var harness = createManager();
  var providers = [
    { id: 'p1', name: 'Main', endpoint: 'https://main.invalid/v1', apiKey: 'main-key',
      headers: [{ name: 'X-Test', value: 'one' }], models: ['text-model'] },
    { id: 'p2', name: 'Voice', endpoint: 'https://voice.invalid/v1', apiKey: 'voice-key',
      headers: [], models: ['lfm3-audio-2b'] }
  ];
  harness.item.set(JSON.stringify(providers));
  assert.equal(harness.root.querySelectorAll('.provider-card').length, 2);
  assert.deepEqual(JSON.parse(harness.item.get()), providers);

  var first = harness.root.querySelectorAll('.provider-card')[0];
  first.querySelector('[data-provider-name]').value = 'Renamed';
  first.querySelector('[data-provider-name]').dispatchEvent(new harness.dom.window.Event('input', { bubbles: true }));
  assert.equal(JSON.parse(harness.item.get())[0].name, 'Renamed');
  assert.ok(harness.events.indexOf('change') !== -1);

  harness.root.querySelector('[data-provider-add]').click();
  assert.equal(harness.root.querySelectorAll('.provider-card').length, 3);
  harness.root.querySelectorAll('.provider-card')[2].querySelector('[data-provider-remove]').click();
  assert.equal(harness.root.querySelectorAll('.provider-card').length, 2);
});

test('providers manager refreshes models with provider key and headers', function() {
  var harness = createManager();
  harness.item.set(JSON.stringify([{
    id: 'p1', name: 'Main', endpoint: 'https://main.invalid/v1', apiKey: 'main-key',
    headers: [{ name: 'X-Test', value: 'one' }], models: []
  }]));
  harness.root.querySelector('[data-provider-refresh]').click();
  var request = FakeXHR.last();
  assert.equal(request.url, 'https://main.invalid/v1/models');
  assert.equal(request.headers.Authorization, 'Bearer main-key');
  assert.equal(request.headers['X-Test'], 'one');
  request.respond(200, { data: [{ id: 'model-b' }, { id: 'model-a' }, { id: 'model-a' }] });
  assert.equal(harness.root.querySelector('[data-provider-models]').value, 'model-a, model-b');
  assert.match(harness.root.querySelector('[data-provider-status]').textContent, /2 models loaded/);
});

test('providers manager offers phone refresh after a WebView network failure', function() {
  var action = {
    value: '',
    get: function() { return action.value; },
    set: function(value) { action.value = value; }
  };
  var submits = 0;
  var harness = createManager({
    getItemByMessageKey: function(key) { return key === 'ConfigAction' ? action : null; }
  });
  harness.root.ownerDocument.querySelector('.component-submit button').addEventListener('click', function() {
    submits += 1;
  });
  harness.item.set(JSON.stringify([{
    id: 'p1', name: 'Main', endpoint: 'https://main.invalid/v1', apiKey: 'key', headers: [], models: []
  }]));
  var card = harness.root.querySelector('.provider-card');
  card.querySelector('[data-provider-refresh]').click();
  FakeXHR.last().networkError();
  var phoneButton = card.querySelector('[data-provider-phone]');
  assert.equal(phoneButton.style.display, 'inline-block');
  assert.match(card.querySelector('.provider-status').textContent, /Refresh via phone/);
  phoneButton.click();
  assert.equal(action.value, 'refresh_provider:p1');
  assert.equal(submits, 1);
});

test('provider choice selects saved provider and model and updates the model setting', function() {
  var providers = [
    { id: 'p1', name: 'Main', endpoint: 'https://main.invalid/v1', apiKey: 'k1', headers: [], models: ['model-a', 'model-b'] },
    { id: 'p2', name: 'Voice', endpoint: 'https://voice.invalid/v1', apiKey: 'k2', headers: [], models: ['lfm3-audio-2b'] }
  ];
  var harness = createChoice({ providers: JSON.stringify(providers), model: 'model-a' });
  harness.item.set('p1');
  var providerSelect = harness.root.querySelector('[data-provider-select]');
  var modelSelect = harness.root.querySelector('[data-model-select]');
  var modelInput = harness.root.querySelector('[data-model-input]');
  assert.deepEqual(Array.from(providerSelect.options).map(function(option) { return option.value; }), ['p1', 'p2']);
  assert.equal(providerSelect.value, 'p1');
  assert.deepEqual(Array.from(modelSelect.options).map(function(option) { return option.value; }), ['', 'model-a', 'model-b']);
  assert.equal(modelSelect.value, 'model-a');
  assert.equal(modelInput.value, 'model-a');

  providerSelect.value = 'p2';
  providerSelect.dispatchEvent(new harness.dom.window.Event('change', { bubbles: true }));
  assert.equal(harness.item.get(), 'p2');
  assert.equal(harness.modelField.get(), 'lfm3-audio-2b');
  assert.equal(modelSelect.value, 'lfm3-audio-2b');
  assert.equal(modelInput.value, 'lfm3-audio-2b');

  modelInput.value = 'custom-voice';
  modelInput.dispatchEvent(new harness.dom.window.Event('input', { bubbles: true }));
  assert.equal(harness.modelField.get(), 'custom-voice');
  assert.equal(modelSelect.value, '');
  assert.ok(harness.events.indexOf('change') !== -1);
});

test('model choice selects a model across providers and updates hidden provider and model', function() {
  var dom = new JSDOM('<!doctype html><html><body>' + modelChoice.template + '</body></html>');
  var root = dom.window.document.querySelector('.component.model-choice');
  var target = root.querySelector('[data-manipulator-target]');
  var providerField = createField(JSON.stringify([
    { id: 'p1', name: 'Main', endpoint: 'https://main.invalid/v1', apiKey: 'k1', headers: [], models: ['model-a'] },
    { id: 'p2', name: 'Voice', endpoint: 'https://voice.invalid/v1', apiKey: 'k2', headers: [], models: ['voice-model'] }
  ]));
  var modelField = createField('model-a');
  var fields = { ProvidersJson: providerField, Model: modelField };
  var afterBuild = [];
  var clay = {
    EVENTS: { AFTER_BUILD: 'after-build' },
    on: function(name, listener) { if (name === 'after-build') { afterBuild.push(listener); } },
    getItemByMessageKey: function(key) { return fields[key] || null; }
  };
  var events = [];
  var item = {
    config: { providersKey: 'ProvidersJson', modelKey: 'Model' },
    $element: [root],
    $manipulatorTarget: { set: function(name, value) { if (name === 'value') { target.value = value; } } },
    trigger: function(name) { events.push(name); return item; }
  };
  Object.assign(item, modelChoice.manipulator);
  item.get = item.get.bind(item);
  item.set = item.set.bind(item);
  modelChoice.initialize.call(item, null, clay);
  afterBuild.forEach(function(listener) { listener(); });

  item.set('p1');
  var select = root.querySelector('[data-model-choice]');
  var options = Array.from(select.options);
  assert.equal(options.length, 2);
  assert.equal(select.options[select.selectedIndex].textContent, 'model-a');
  assert.equal(modelField.get(), 'model-a');
  assert.equal(target.value, 'p1');

  var voiceOption = options.find(function(option) { return JSON.parse(option.value)[1] === 'voice-model'; });
  select.value = voiceOption.value;
  select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.equal(item.get(), 'p2');
  assert.equal(modelField.get(), 'voice-model');
  assert.equal(target.value, 'p2');
  assert.ok(events.indexOf('change') !== -1);

  providerField.set(JSON.stringify([
    { id: 'p1', name: 'Main', endpoint: 'https://main.invalid/v1', apiKey: 'k1', headers: [], models: ['new-model'] },
    { id: 'p2', name: 'Voice', endpoint: 'https://voice.invalid/v1', apiKey: 'k2', headers: [], models: ['voice-model'] }
  ]));
  assert.equal(item.get(), 'p2');
  assert.equal(modelField.get(), 'voice-model');

  providerField.set(JSON.stringify([
    { id: 'p1', name: 'Main', endpoint: 'https://main.invalid/v1', apiKey: 'k1', headers: [], models: ['new-model'] }
  ]));
  assert.equal(item.get(), 'p1');
  assert.equal(modelField.get(), 'new-model');
});

test('provider choice follows provider list edits and supports a none option', function() {
  var providers = [
    { id: 'p1', name: 'Main', endpoint: 'https://main.invalid/v1', apiKey: 'k1', headers: [], models: ['model-a'] }
  ];
  var harness = createChoice({ providers: JSON.stringify(providers), model: '', config: { allowNone: true } });
  var providerSelect = harness.root.querySelector('[data-provider-select]');
  var modelInput = harness.root.querySelector('[data-model-input]');
  assert.equal(providerSelect.options[0].value, '');
  assert.equal(providerSelect.value, '');
  assert.equal(harness.item.get(), '');
  assert.equal(harness.root.querySelector('[data-model-select-row]').style.display, 'none');

  providerSelect.value = 'p1';
  providerSelect.dispatchEvent(new harness.dom.window.Event('change', { bubbles: true }));
  assert.equal(harness.modelField.get(), 'model-a');
  assert.equal(modelInput.value, 'model-a');

  providers[0].models = ['model-a', 'model-c'];
  harness.providerField.set(JSON.stringify(providers));
  var modelSelect = harness.root.querySelector('[data-model-select]');
  assert.deepEqual(Array.from(modelSelect.options).map(function(option) { return option.value; }), ['', 'model-a', 'model-c']);
  assert.equal(modelSelect.value, 'model-a');
});
