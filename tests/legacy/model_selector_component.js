var settingsTheme = require('./settings_theme');
var discovery = require('../../src/pkjs/model_discovery');

module.exports = {
  name: 'model_selector',
  template: '<div class="component component-model-selector"><span class="model-selector-label">{{{label}}}</span><div class="model-selector-controls"><button type="button" data-model-load>Refresh Models</button><select aria-label="Available models" data-model-select disabled><option value="">Load models to choose</option></select></div><label class="model-selector-custom" data-model-custom-row><span>Custom model</span><input type="text" data-model-custom placeholder="{{placeholder}}" /></label><div role="status" aria-live="polite" class="model-selector-status" data-model-status>{{{description}}}</div><button type="button" data-model-phone style="display:none">Save &amp; load via phone (closes settings)</button><input data-manipulator-target type="hidden" /></div>',
  style: settingsTheme + '.component-model-selector{padding:.9rem 1rem}.component-model-selector .model-selector-label{display:block;margin-bottom:.5rem;color:#f2f5f8;font-size:.94rem}.component-model-selector .model-selector-controls{display:flex;align-items:stretch;gap:.5rem}.component-model-selector button{flex:0 0 auto;min-width:8.25rem;min-height:44px;margin:0;padding:.55rem .75rem;background:#263648;border:1px solid #52657b;border-radius:.4rem;color:#f5f7fa;font:inherit;font-weight:600;text-transform:none}.component-model-selector button:disabled{opacity:.55}.component-model-selector select,.component-model-selector input{box-sizing:border-box;width:100%;min-height:44px;padding:.55rem .65rem;background:#0f1822;border:1px solid #405064;border-radius:.4rem;color:#f5f7fa;font:inherit}.component-model-selector select{min-width:0;flex:1 1 auto}.component-model-selector select:focus,.component-model-selector input:focus,.component-model-selector button:focus{border-color:#f0a94b;box-shadow:0 0 0 2px rgba(240,169,75,.25);outline:0}.component-model-selector input::-webkit-input-placeholder{color:#8492a2}.component-model-selector input::placeholder{color:#8492a2;opacity:1}.component-model-selector .model-selector-custom{display:block;margin-top:.65rem;padding:0}.component-model-selector .model-selector-custom span{display:block;margin-bottom:.3rem;color:#aeb9c7;font-size:.8rem}.component-model-selector .model-selector-status{min-height:1.05rem;margin-top:.5rem;color:#aeb9c7;font-size:.78rem;line-height:1.4}@media(max-width:34rem){.component-model-selector .model-selector-controls{display:block}.component-model-selector .model-selector-controls button{width:100%;margin-bottom:.5rem}.component-model-selector .model-selector-controls select{display:block;width:100%}}',
  defaults: {
    label: 'Model',
    placeholder: 'gpt-4.1-mini',
    description: 'Refresh models to choose from a list or enter a custom model.',
    modelsEncoded: '',
    modelsStatus: ''
  },
  manipulator: {
    parseHeaders: require('../../src/pkjs/provider_headers'),
    deriveModelsUrl: discovery.deriveModelsUrl,
    normalizeModels: discovery.normalizeModels,
    get: function() {
      return this.currentModel || '';
    },
    set: function(value) {
      this.setModel(value);
      return this.trigger('change');
    },
    hide: function() {
      this.$element.set('+hide');
      return this.trigger('hide');
    },
    show: function() {
      this.$element.set('-hide');
      return this.trigger('show');
    }
  },
  initialize: function(unused, clay) {
    var item = this;
    var root = item.$element[0];
    var loadButton = root.querySelector('[data-model-load]');
    var select = root.querySelector('[data-model-select]');
    var customRow = root.querySelector('[data-model-custom-row]');
    var customInput = root.querySelector('[data-model-custom]');
    var status = root.querySelector('[data-model-status]');
    var phoneButton = root.querySelector('[data-model-phone]');
    var active = null;
    var listField;

    function trim(value) {
      return String(value === undefined || value === null ? '' : value).replace(/^\s+|\s+$/g, '');
    }

    function setStatus(message) {
      status.textContent = message;
    }

    function clearSelect() {
      var option;

      while (select.firstChild) {
        select.removeChild(select.firstChild);
      }
      option = root.ownerDocument.createElement('option');
      option.value = '';
      option.textContent = 'Load models to choose';
      select.appendChild(option);
      select.disabled = true;
      select.value = '';
      customRow.style.display = 'block';
    }

    item.currentModel = '';

    item.setModel = function(value, forceCustom) {
      var found = false;
      var i;

      item.currentModel = trim(value);
      item.$manipulatorTarget.set('value', item.currentModel);
      if (!select.disabled && !forceCustom) {
        for (i = 1; i < select.options.length; i += 1) {
          if (select.options[i].value === item.currentModel) {
            found = true;
            break;
          }
        }
      }
      select.value = found ? item.currentModel : '';
      customRow.style.display = found ? 'none' : 'block';
      if (!found) {
        customInput.value = item.currentModel;
      }
    };

    item.renderModels = function(models) {
      var selectedFound = false;
      var option;
      var i;

      while (select.firstChild) {
        select.removeChild(select.firstChild);
      }
      option = root.ownerDocument.createElement('option');
      option.value = '';
      option.textContent = 'Custom model...';
      select.appendChild(option);

      for (i = 0; i < models.length; i += 1) {
        option = root.ownerDocument.createElement('option');
        option.value = models[i];
        option.textContent = models[i];
        select.appendChild(option);
        if (models[i] === item.currentModel) {
          selectedFound = true;
        }
      }

      select.disabled = false;
      item.setModel(item.currentModel, !selectedFound);
      setStatus(models.length + (models.length === 1 ? ' model loaded.' : ' models loaded.'));
    };

    item.invalidateModels = function(message) {
      var previous = active;
      active = null;
      if (previous) { previous.abort(); }
      if (listField) { listField.set(''); }
      phoneButton.style.display = 'none';
      loadButton.disabled = false;
      loadButton.textContent = 'Refresh Models';
      clearSelect();
      item.setModel(item.currentModel, true);
      if (message) {
        setStatus(message);
      }
    };

    item.reloadModels = function() {
      var endpoint = clay.getItemByMessageKey('Endpoint');
      var key = clay.getItemByMessageKey('ApiKey');
      var url = item.deriveModelsUrl(endpoint.get());
      var credential = trim(key.get());
      var field = clay.getItemByMessageKey('ProviderHeadersJson');
      var raw = field && field.get();
      var headers = item.parseHeaders(raw, endpoint.get());
      var request = null;
      if (active) { return; }
      if (headers.error) { setStatus(headers.error); return; }
      if (!url || (!credential && !headers.rows.length)) {
        setStatus(!url ? 'Enter a base URL ending in /v1 or a full API endpoint.' : 'Enter an API key first.');
        return;
      }
      function finish(message, fallback) {
        if (active !== request) { return false; }
        active = null;
        loadButton.disabled = false;
        loadButton.textContent = 'Refresh Models';
        phoneButton.style.display = fallback ? 'block' : 'none';
        if (message) { setStatus(message + (select.disabled ? '' : ' Previous list kept.')); }
        return true;
      }
      phoneButton.style.display = 'none';
      loadButton.disabled = true;
      loadButton.textContent = 'Loading...';
      setStatus('Fetching available models...');
      try {
        request = new root.ownerDocument.defaultView.XMLHttpRequest();
        active = request;
        request.open('GET', url, true);
        request.timeout = 15000;
        if (credential) { request.setRequestHeader('Authorization', 'Bearer ' + credential); }
        headers.rows.forEach(function(row) { request.setRequestHeader(row.name, row.value); });
        request.onload = function() {
          var models;
          if (active !== request) { return; }
          if (url !== item.deriveModelsUrl(endpoint.get()) || credential !== trim(key.get()) ||
              (field && raw !== field.get())) {
            item.invalidateModels('Endpoint or key changed. Refresh models again.');
            return;
          }
          if (request.status < 200 || request.status >= 300) {
            finish('HTTP ' + request.status + (request.status === 401 || request.status === 403 ?
              ': Check the API key and account access.' : ': Check the endpoint and try again.'));
            return;
          }
          try { models = item.normalizeModels(JSON.parse(request.responseText).data); }
          catch (e) { finish('Expected a JSON model list. Check the endpoint.', headers.rows.length > 0); return; }
          if (!models.length) { finish('No chat models found. Enter a custom model.'); return; }
          finish();
          item.renderModels(models);
          if (listField) { listField.set(encodeURIComponent(JSON.stringify(models))); }
          if (!select.value) { setStatus(models.length + ' available. Choose a model or keep the custom entry.'); }
        };
        request.onerror = function() { finish('Cannot reach the provider from settings. Check the URL or load via phone and reopen settings.', true); };
        request.ontimeout = function() { finish('Model request timed out. Try again.', true); };
        request.onabort = function() { finish('Refresh canceled.'); };
        request.send();
      } catch (e) {
        finish('Cannot start refresh. Check the URL and API key.', true);
      }
    };

    phoneButton.addEventListener('click', function() {
      var submit = root.ownerDocument.querySelector('.component-submit button');
      if (submit) {
        clay.getItemByMessageKey('ConfigAction').set('reload_models');
        submit.click();
      }
    });
    loadButton.addEventListener('click', function() {
      item.reloadModels();
    });
    select.addEventListener('change', function() {
      if (select.value) {
        item.setModel(select.value);
        customRow.style.display = 'none';
        setStatus('Selected ' + item.currentModel + '. Tap Save Settings to apply.');
      } else {
        customRow.style.display = 'block';
        item.setModel(customInput.value, true);
        setStatus('Enter a model ID, then tap Save Settings.');
      }
      item.trigger('change');
    });
    customInput.addEventListener('input', function() {
      if (select.disabled || !select.value) {
        item.setModel(customInput.value, true);
        item.trigger('change');
      }
    });

    if (clay && clay.on && clay.EVENTS) {
      clay.on(clay.EVENTS.AFTER_BUILD, function() {
        var endpointItem = clay.getItemByMessageKey('Endpoint');
        var apiKeyItem = clay.getItemByMessageKey('ApiKey');
        var headersItem = clay.getItemByMessageKey('ProviderHeadersJson');
        var invalidate = function() {
          item.invalidateModels('Endpoint or API key changed. Refresh models for this account.');
        };
        listField = clay.getItemByMessageKey('ModelListJson');
        if (listField) { listField.hide(); listField.set(''); }

        if (endpointItem && endpointItem.on) {
          endpointItem.on('change', invalidate);
        }
        if (apiKeyItem && apiKeyItem.on) {
          apiKeyItem.on('change', invalidate);
        }
        if (headersItem && headersItem.on) { headersItem.on('change', invalidate); }
      });
    }

    try {
      var initialModels = JSON.parse(decodeURIComponent(item.config.modelsEncoded || ''));
      if (Array.isArray(initialModels) && initialModels.length) {
        item.renderModels(initialModels);
      }
    } catch (e) {
      clearSelect();
    }
    if (item.config.modelsStatus) {
      setStatus(item.config.modelsStatus);
    }
  }
};
