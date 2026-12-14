'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var JSDOM = require('jsdom').JSDOM;
var component = require('../../src/pkjs/model_selector_component');
var clayConfig = require('../../src/pkjs/config');
var FakeXHR = require('./helpers/fake_xhr');

function createConfigItem(value) {
  var listeners = [];

  return {
    get: function() { return value; },
    set: function(nextValue) { value = nextValue; },
    on: function(name, listener) {
      if (name === 'change') {
        listeners.push(listener);
      }
    },
    setValue: function(nextValue) {
      value = nextValue;
      listeners.forEach(function(listener) { listener(); });
    }
  };
}

function createItem(options) {
  var dom = new JSDOM('<!doctype html><html><body>' + component.template + '<div class="component-submit"><button type="button">Submit</button></div></body></html>');
  var root = dom.window.document.querySelector('.component-model-selector');
  var target = root.querySelector('[data-manipulator-target]');
  var events = [];
  var afterBuild = [];
  var endpoint = createConfigItem(options && options.endpoint);
  var apiKey = createConfigItem(options && options.apiKey);
  var reloadModels = createConfigItem('');
  var configItems = { Endpoint: endpoint, ApiKey: apiKey, ConfigAction: reloadModels };
  var submitCount = 0;
  var clay = {
    EVENTS: { AFTER_BUILD: 'AFTER_BUILD' },
    on: function(name, listener) {
      if (name === 'AFTER_BUILD') {
        afterBuild.push(listener);
      }
    },
    getItemByMessageKey: function(key) { return configItems[key]; }
  };
  var item = {
    config: {
      modelsEncoded: options && options.modelsEncoded || '',
      modelsStatus: options && options.modelsStatus || ''
    },
    $element: [root],
    $manipulatorTarget: {
      set: function(name, value) {
        if (name === 'value') {
          target.value = value;
        }
      }
    },
    trigger: function(name) {
      events.push(name);
      return item;
    }
  };

  FakeXHR.reset();
  dom.window.XMLHttpRequest = FakeXHR;
  Object.assign(item, component.manipulator);
  component.initialize.call(item, null, clay);
  afterBuild.forEach(function(listener) { listener(); });
  dom.window.document.querySelector('.component-submit button').addEventListener('click', function() {
    submitCount += 1;
  });
  item.events = events;
  item.window = dom.window;
  item.root = root;
  item.target = target;
  item.endpoint = endpoint;
  item.apiKey = apiKey;
  item.reloadModelsItem = reloadModels;
  item.submitCount = function() { return submitCount; };
  return item;
}

function setValue(item, value) {
  return component.manipulator.set.call(item, value);
}

function click(item, selector) {
  item.root.querySelector(selector).dispatchEvent(new item.window.Event('click', { bubbles: true }));
}

test('manual input remains the serialized model value', function() {
  var item = createItem();
  var customInput = item.root.querySelector('[data-model-custom]');

  setValue(item, ' saved-model ');
  assert.equal(component.manipulator.get.call(item), 'saved-model');
  assert.equal(item.target.value, 'saved-model');
  assert.equal(customInput.value, 'saved-model');

  customInput.value = 'custom-model';
  customInput.dispatchEvent(new item.window.Event('input', { bubbles: true }));
  assert.equal(component.manipulator.get.call(item), 'custom-model');
  assert.equal(item.target.value, 'custom-model');
  assert.ok(item.events.filter(function(name) { return name === 'change'; }).length >= 2);
});

test('renders phone-side preloaded models', function() {
  var item = createItem({
    modelsEncoded: encodeURIComponent(JSON.stringify(['model-a', 'model-b'])),
    modelsStatus: 'Preloaded on phone.'
  });
  var select = item.root.querySelector('[data-model-select]');

  setValue(item, 'model-b');

  assert.deepEqual(Array.from(select.options).map(function(option) { return option.value; }), ['', 'model-a', 'model-b']);
  assert.equal(select.value, 'model-b');
  assert.equal(select.disabled, false);
  assert.equal(item.root.querySelector('[data-model-custom-row]').style.display, 'none');
  assert.equal(item.root.querySelector('[data-model-status]').textContent, 'Preloaded on phone.');
});

test('selecting a preloaded model updates the serialized value', function() {
  var item = createItem({
    modelsEncoded: encodeURIComponent(JSON.stringify(['model-a', 'model-b']))
  });
  var select = item.root.querySelector('[data-model-select]');

  setValue(item, 'model-b');
  select.value = 'model-a';
  select.dispatchEvent(new item.window.Event('change', { bubbles: true }));
  assert.equal(component.manipulator.get.call(item), 'model-a');
  assert.equal(item.target.value, 'model-a');
});

test('keeps saved custom model when preloaded list does not contain it', function() {
  var item = createItem({
    modelsEncoded: encodeURIComponent(JSON.stringify(['listed-model']))
  });
  var select = item.root.querySelector('[data-model-select]');

  setValue(item, 'provider-custom');

  assert.equal(select.value, '');
  assert.equal(item.root.querySelector('[data-model-custom-row]').style.display, 'block');
  assert.equal(item.root.querySelector('[data-model-custom]').value, 'provider-custom');
  assert.equal(component.manipulator.get.call(item), 'provider-custom');
});

test('refresh uses the edited endpoint and never submits the settings form', function() {
  var item = createItem({
    endpoint: 'https://old.example/v1/responses',
    apiKey: 'test-secret',
    modelsEncoded: encodeURIComponent(JSON.stringify(['old-model']))
  });
  var select = item.root.querySelector('[data-model-select]');

  setValue(item, 'old-model');
  item.endpoint.setValue('https://opencode.ai/zen/go/v1');
  assert.equal(select.disabled, true);
  assert.equal(item.root.querySelector('[data-model-custom]').value, 'old-model');
  click(item, '[data-model-load]');
  assert.equal(item.reloadModelsItem.get(), '');
  assert.equal(item.submitCount(), 0);
  assert.equal(item.root.querySelector('[data-model-load]').disabled, true);
  var xhr = FakeXHR.last();
  assert.equal(xhr.url, 'https://opencode.ai/zen/go/v1/models');
  assert.deepEqual(xhr.headers, { Authorization: 'Bearer test-secret' });
  xhr.respond(200, { data: [{ id: 'test' }, { id: 'embed', type: 'embedding' }, { id: 'test' }] });
  assert.equal(select.disabled, false);
  assert.deepEqual(Array.from(select.options, o => o.value), ['', 'test']);
  assert.equal(item.currentModel, 'old-model');
  assert.equal(item.submitCount(), 0);
});

test('credential changes abort stale requests and errors preserve the last good list', function() {
  var item = createItem({ endpoint: 'https://example.test/v1', apiKey: 'first' });
  click(item, '[data-model-load]');
  var stale = FakeXHR.last();
  item.apiKey.setValue('second');
  assert.ok(stale.aborted);
  click(item, '[data-model-load]');
  FakeXHR.last().respond(200, { data: ['current'] });
  stale.respond(200, { data: ['stale'] });
  click(item, '[data-model-load]');
  FakeXHR.last().respond(401, 'private response');
  assert.match(item.root.querySelector('[data-model-status]').textContent, /401.*Previous list kept/);
  assert.equal(item.root.querySelector('[data-model-select]').options[1].value, 'current');
  assert.equal(item.root.querySelector('[data-model-load]').disabled, false);
  click(item, '[data-model-load]');
  FakeXHR.last().networkError();
  assert.equal(item.submitCount(), 0);
  click(item, '[data-model-phone]');
  assert.equal(item.reloadModelsItem.get(), 'reload_models');
  assert.equal(item.submitCount(), 1);
});

test('manual entry remains available without a model list', function() {
  var item = createItem();
  var customInput = item.root.querySelector('[data-model-custom]');
  var select = item.root.querySelector('[data-model-select]');

  assert.equal(select.disabled, true);
  assert.equal(customInput.parentNode.style.display, 'block');
  assert.match(component.defaults.description, /custom model/i);
  assert.doesNotMatch(JSON.stringify(clayConfig), /Save & Refresh Models/);
  customInput.value = 'manual-provider-model';
  customInput.dispatchEvent(new item.window.Event('input', { bubbles: true }));
  assert.equal(component.manipulator.get.call(item), 'manual-provider-model');
});
