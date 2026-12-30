module.exports = {
  name: 'provider_choice',
  template: '<div class="component provider-choice"><span class="provider-choice-label">{{{label}}}</span>' +
    '<label class="provider-choice-field"><span>Provider</span><select data-provider-select aria-label="Provider"></select></label>' +
    '<label class="provider-choice-field" data-model-select-row><span data-model-select-label>Model</span><select data-model-select aria-label="Saved model"></select></label>' +
    '<label class="provider-choice-field"><span>Custom model</span><input type="text" data-model-input placeholder="Model ID" autocapitalize="none" spellcheck="false"></label>' +
    '<div class="provider-choice-description">{{{description}}}</div><div class="provider-choice-status" data-provider-choice-status role="status"></div>' +
    '<input data-manipulator-target type="hidden" /></div>',
  style: '.component.provider-choice{padding:.9rem 1rem}.provider-choice .provider-choice-label{display:block;margin-bottom:.5rem;color:#f2f5f8;font-size:.94rem;font-weight:600}.provider-choice .provider-choice-field{display:block;margin:.5rem 0}.provider-choice .provider-choice-field span{display:block;margin-bottom:.25rem;color:#aeb9c7;font-size:.8rem}.provider-choice select,.provider-choice input{box-sizing:border-box;width:100%;min-height:44px;padding:.55rem .65rem;background:#0f1822;border:1px solid #405064;border-radius:.4rem;color:#f5f7fa;font:inherit}.provider-choice select:focus,.provider-choice input:focus{border-color:#f0a94b;box-shadow:0 0 0 2px rgba(240,169,75,.25);outline:0}.provider-choice .provider-choice-description{margin-top:.5rem;color:#aeb9c7;font-size:.8rem;line-height:1.4}.provider-choice .provider-choice-status{min-height:1.05rem;margin-top:.35rem;color:#e6a9af;font-size:.78rem;line-height:1.4}',
  defaults: {
    label: 'Provider',
    description: 'Choose a saved provider and model.',
    providersKey: 'ProvidersJson',
    modelKey: 'Model',
    allowNone: false
  },
  manipulator: {
    get: function() { return this.currentProviderId || ''; },
    set: function(value) {
      this.setProvider(value);
      return this.trigger('change');
    }
  },
  initialize: function(unused, clay) {
    var item = this;
    var root = item.$element[0];
    var providerSelect = root.querySelector('[data-provider-select]');
    var modelSelect = root.querySelector('[data-model-select]');
    var modelSelectRow = root.querySelector('[data-model-select-row]');
    var modelInput = root.querySelector('[data-model-input]');
    var status = root.querySelector('[data-provider-choice-status]');
    var providersKey = (item.config && item.config.providersKey) || 'ProvidersJson';
    var modelKey = (item.config && item.config.modelKey) || 'Model';
    var allowNone = !!(item.config && item.config.allowNone === true);
    var providersItem = null;
    var modelItem = null;
    var bound = false;

    function trim(value) {
      return String(value === undefined || value === null ? '' : value).replace(/^\s+|\s+$/g, '');
    }

    function setStatus(message) {
      status.textContent = message || '';
    }

    function readProviders() {
      var raw;
      var i;
      if (!providersItem || typeof providersItem.get !== 'function') { return []; }
      raw = providersItem.get();
      if (typeof raw === 'string') {
        try { raw = JSON.parse(raw || '[]'); } catch (e) { return []; }
      }
      if (!Array.isArray(raw)) { return []; }
      for (i = 0; i < raw.length; i += 1) {
        if (!raw[i] || typeof raw[i] !== 'object') { raw[i] = {}; }
      }
      return raw;
    }

    function findProvider(list, id) {
      var i;
      for (i = 0; i < list.length; i += 1) {
        if (String(list[i].id || '') === String(id || '')) { return list[i]; }
      }
      return null;
    }

    function providerModels(provider) {
      if (!provider || !Array.isArray(provider.models)) { return []; }
      return provider.models.map(trim).filter(function(model) { return !!model; });
    }

    function setTarget(value) {
      if (item.$manipulatorTarget && typeof item.$manipulatorTarget.set === 'function') {
        item.$manipulatorTarget.set('value', value || '');
      }
    }

    function readModel() {
      if (modelItem && typeof modelItem.get === 'function') {
        return trim(modelItem.get());
      }
      return item.currentModel || '';
    }

    function writeModel(value, updateDom) {
      var next = trim(value);
      item.currentModel = next;
      if (modelItem && typeof modelItem.set === 'function' && trim(modelItem.get()) !== next) {
        modelItem.set(next);
      }
      if (updateDom !== false) {
        modelInput.value = next;
      }
    }

    function populateProviderSelect(list, selectedId) {
      var doc = root.ownerDocument;
      var option;
      var i;
      providerSelect.innerHTML = '';
      if (allowNone) {
        option = doc.createElement('option');
        option.value = '';
        option.textContent = 'None';
        providerSelect.appendChild(option);
      }
      for (i = 0; i < list.length; i += 1) {
        option = doc.createElement('option');
        option.value = String(list[i].id || '');
        option.textContent = trim(list[i].name) || ('Provider ' + (i + 1));
        providerSelect.appendChild(option);
      }
      providerSelect.value = selectedId || '';
    }

    function populateModels(models, current) {
      var doc = root.ownerDocument;
      var option;
      var i;
      modelSelect.innerHTML = '';
      option = doc.createElement('option');
      option.value = '';
      option.textContent = models.length ? 'Custom model...' : 'No saved models';
      modelSelect.appendChild(option);
      for (i = 0; i < models.length; i += 1) {
        option = doc.createElement('option');
        option.value = models[i];
        option.textContent = models[i];
        modelSelect.appendChild(option);
      }
      modelSelect.disabled = !models.length;
      modelSelect.value = models.indexOf(current) !== -1 ? current : '';
      modelSelectRow.style.display = models.length ? 'block' : 'none';
    }

    function render(resetModel) {
      var list = readProviders();
      var selected = item.currentProviderId || '';
      var selectionMissing = !findProvider(list, selected);
      var provider;
      var models;
      var current;

      if (selectionMissing) {
        if (allowNone) {
          selected = '';
        } else if (list.length) {
          selected = String(list[0].id || '');
        } else {
          selected = '';
        }
      }
      item.currentProviderId = selected;
      setTarget(selected);
      populateProviderSelect(list, selected);
      provider = findProvider(list, selected);
      models = providerModels(provider);
      current = readModel();
      if ((resetModel || selectionMissing) && provider && selected) {
        writeModel(models.length ? models[0] : '');
        current = readModel();
      }
      if (provider) {
        populateModels(models, current);
        modelInput.value = current;
        providerSelect.disabled = false;
        modelSelect.disabled = !models.length;
        modelInput.disabled = false;
        setStatus(list.length ? '' : 'Add a provider above first.');
      } else {
        populateModels([], '');
        modelInput.value = current;
        modelInput.disabled = allowNone ? false : !list.length;
        providerSelect.disabled = !list.length && !allowNone;
        setStatus(list.length ? '' : 'Add a provider above first.');
      }
    }

    function refreshItems() {
      if (!clay || typeof clay.getItemByMessageKey !== 'function') { return; }
      try {
        providersItem = clay.getItemByMessageKey(providersKey);
        modelItem = clay.getItemByMessageKey(modelKey);
      } catch (e) {
        providersItem = null;
        modelItem = null;
        return;
      }
      if (!bound && providersItem && typeof providersItem.on === 'function') {
        bound = true;
        providersItem.on('change', function() { render(false); });
      }
    }

    item.currentProviderId = '';
    item.currentModel = '';

    item.setProvider = function(value) {
      item.currentProviderId = trim(value);
      setTarget(item.currentProviderId);
      if (providersItem) { render(false); }
    };

    providerSelect.addEventListener('change', function() {
      var previous = item.currentProviderId;
      var next = providerSelect.value || '';
      item.currentProviderId = next;
      setTarget(next);
      if (next !== previous) {
        render(true);
      } else {
        render(false);
      }
      item.trigger('change');
    });

    modelSelect.addEventListener('change', function() {
      if (modelSelect.value) {
        writeModel(modelSelect.value);
      }
      item.trigger('change');
    });

    modelInput.addEventListener('input', function() {
      var value = trim(modelInput.value);
      writeModel(value, false);
      modelSelect.value = Array.prototype.some.call(modelSelect.options, function(option) {
        return option.value === value;
      }) ? value : '';
      item.trigger('change');
    });

    if (clay && clay.on && clay.EVENTS) {
      clay.on(clay.EVENTS.AFTER_BUILD, function() {
        refreshItems();
        render(false);
      });
    }
    if (item.config && !clay) {
      refreshItems();
      render(false);
    }
  }
};
