module.exports = {
  name: 'model_choice',
  template: '<div class="component model-choice"><span class="model-choice-label">{{{label}}}</span>' +
    '<select data-model-choice aria-label="Model"></select>' +
    '<div class="model-choice-description">{{{description}}}</div>' +
    '<div class="model-choice-status" data-model-choice-status role="status"></div>' +
    '<input data-manipulator-target type="hidden" /></div>',
  style: '.component.model-choice{padding:.9rem 1rem}.model-choice .model-choice-label{display:block;margin-bottom:.5rem;color:#f2f5f8;font-size:.94rem;font-weight:600}.model-choice select{box-sizing:border-box;width:100%;min-height:44px;padding:.55rem .65rem;background:#0f1822;border:1px solid #405064;border-radius:.4rem;color:#f5f7fa;font:inherit}.model-choice select:focus{border-color:#f0a94b;box-shadow:0 0 0 2px rgba(240,169,75,.25);outline:0}.model-choice .model-choice-description{margin-top:.5rem;color:#aeb9c7;font-size:.8rem;line-height:1.4}.model-choice .model-choice-status{min-height:1.05rem;margin-top:.35rem;color:#e6a9af;font-size:.78rem;line-height:1.4}',
  defaults: {
    label: 'Model',
    description: 'Choose a model from any saved provider.',
    providersKey: 'ProvidersJson',
    modelKey: 'Model'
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
    var select = root.querySelector('[data-model-choice]');
    var status = root.querySelector('[data-model-choice-status]');
    var providersKey = (item.config && item.config.providersKey) || 'ProvidersJson';
    var modelKey = (item.config && item.config.modelKey) || 'Model';
    var providersItem = null;
    var modelItem = null;
    var bound = false;
    var entries = [];

    function trim(value) {
      return String(value === undefined || value === null ? '' : value).replace(/^\s+|\s+$/g, '');
    }

    function setStatus(message) {
      status.textContent = message || '';
    }

    function setTarget(value) {
      if (item.$manipulatorTarget && typeof item.$manipulatorTarget.set === 'function') {
        item.$manipulatorTarget.set('value', value || '');
      }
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

    function readModel() {
      if (modelItem && typeof modelItem.get === 'function') {
        return trim(modelItem.get());
      }
      return item.currentModel || '';
    }

    function writeSelection(providerId, model, updateModelItem) {
      item.currentProviderId = trim(providerId);
      item.currentModel = trim(model);
      setTarget(item.currentProviderId);
      if (updateModelItem !== false && modelItem && typeof modelItem.set === 'function' &&
          trim(modelItem.get()) !== item.currentModel) {
        modelItem.set(item.currentModel);
      }
    }

    function encodeValue(providerId, model) {
      return JSON.stringify([providerId, model]);
    }

    function decodeValue(value) {
      try {
        var parsed = JSON.parse(value);
        if (Array.isArray(parsed) && parsed.length === 2) {
          return { providerId: String(parsed[0]), model: String(parsed[1]) };
        }
      } catch (e) {}
      return null;
    }

    function findOption(providerId, model) {
      var i;
      var value;
      var decoded;
      for (i = 0; i < select.options.length; i += 1) {
        value = select.options[i].value;
        decoded = decodeValue(value);
        if (decoded && decoded.providerId === providerId && decoded.model === model) {
          return select.options[i];
        }
      }
      return null;
    }

    function render() {
      var list = readProviders();
      var doc = root.ownerDocument;
      var selectedProvider = item.currentProviderId || '';
      var selectedModel = readModel();
      var found = false;
      var hasEntries = false;
      var i, j, provider, models, group, option;

      entries = [];
      select.innerHTML = '';
      for (i = 0; i < list.length; i += 1) {
        provider = list[i];
        models = Array.isArray(provider.models) ? provider.models.map(trim).filter(function(model) { return !!model; }) : [];
        if (!models.length) { continue; }
        hasEntries = true;
        group = doc.createElement('optgroup');
        group.label = trim(provider.name) || ('Provider ' + (i + 1));
        for (j = 0; j < models.length; j += 1) {
          option = doc.createElement('option');
          option.value = encodeValue(String(provider.id || ''), models[j]);
          option.textContent = models[j];
          group.appendChild(option);
          entries.push({ providerId: String(provider.id || ''), model: models[j] });
          if (entries[entries.length - 1].providerId === selectedProvider && models[j] === selectedModel) {
            found = true;
          }
        }
        select.appendChild(group);
      }

      if (!hasEntries) {
        option = doc.createElement('option');
        option.value = '';
        option.textContent = 'No saved models';
        select.appendChild(option);
        select.disabled = true;
        setStatus(list.length ? 'Add model IDs to a provider above.' : 'Add a provider above first.');
        if (selectedProvider || selectedModel) {
          writeSelection(selectedProvider, selectedModel, false);
        }
        return;
      }

      select.disabled = false;
      if (!found) {
        var first = entries[0];
        selectedProvider = first.providerId;
        selectedModel = first.model;
        writeSelection(selectedProvider, selectedModel, true);
      } else {
        writeSelection(selectedProvider, selectedModel, false);
      }
      option = findOption(selectedProvider, selectedModel);
      if (option) { option.selected = true; }
      setStatus('');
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
        providersItem.on('change', render);
      }
    }

    item.currentProviderId = '';
    item.currentModel = '';

    item.setProvider = function(value) {
      item.currentProviderId = trim(value);
      setTarget(item.currentProviderId);
      if (providersItem) { render(); }
    };

    select.addEventListener('change', function() {
      var selected = decodeValue(select.value);
      if (!selected) { return; }
      writeSelection(selected.providerId, selected.model, true);
      item.trigger('change');
    });

    if (clay && clay.on && clay.EVENTS) {
      clay.on(clay.EVENTS.AFTER_BUILD, function() {
        refreshItems();
        render();
      });
    }
  }
};
