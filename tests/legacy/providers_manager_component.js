var discovery = require('../../src/pkjs/model_discovery');
var parseHeaders = require('../../src/pkjs/provider_headers');

module.exports = {
  name: 'providers_manager',
  template: '<div class="component providers-manager"><details><summary>Providers</summary>' +
    '<p class="providers-help">Enter an endpoint and API key, then refresh models or enter model IDs separated by commas. Save once to use them for chat and audio.</p>' +
    '<div data-providers-list></div><button type="button" data-provider-add>Add provider</button>' +
    '<p role="status" data-provider-status></p></details><input data-manipulator-target type="hidden" /></div>',
  style: '.component.providers-manager{padding:.9rem 1rem}.providers-manager summary{cursor:pointer;font-weight:700}.providers-manager .providers-help{margin:.4rem 0 .8rem;color:#aeb9c7;font-size:.82rem;line-height:1.45}.providers-manager .provider-card{margin:.8rem 0;padding:.75rem;border:1px solid #405064;border-radius:.5rem;background:#101b27}.providers-manager .provider-card-head{display:flex;align-items:center;justify-content:space-between;gap:.5rem;margin-bottom:.5rem}.providers-manager label{display:block;margin:.55rem 0 .2rem;color:#dce3ec;font-size:.82rem}.providers-manager input{box-sizing:border-box;width:100%;min-height:40px;padding:.45rem .55rem;background:#0f1822;border:1px solid #405064;border-radius:.4rem;color:#f5f7fa;font:inherit}.providers-manager input:focus{border-color:#f0a94b;box-shadow:0 0 0 2px rgba(240,169,75,.25);outline:0}.providers-manager button{min-height:38px;margin:.4rem 0;padding:.4rem .7rem;border-radius:.4rem;border:1px solid #52657b;background:#263648;color:#f5f7fa;font:inherit}.providers-manager [data-provider-add]{background:#f0a94b;border-color:#f0a94b;color:#17202a;font-weight:700}.providers-manager .provider-header-row{display:flex;gap:.4rem;align-items:center;margin:.35rem 0}.providers-manager .provider-header-row input{min-width:0;flex:1 1 0}.providers-manager .provider-header-row button{flex:0 0 auto;margin:0}.providers-manager .provider-refresh-row{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap}.providers-manager .provider-refresh-row button{margin:.35rem 0}.providers-manager .provider-status{color:#aeb9c7;font-size:.78rem;line-height:1.4}.providers-manager .provider-status.error{color:#e6a9af}',
  manipulator: {
    parseHeaders: parseHeaders,
    deriveModelsUrl: discovery.deriveModelsUrl,
    normalizeModels: discovery.normalizeModels,
    get: function() { return this.collect(); },
    set: function(value) { this.renderProviders(this.parseProviders(value)); return this.trigger('change'); }
  },
  initialize: function(unused, clay) {
    var item = this;
    var root = item.$element[0];
    var list = root.querySelector('[data-providers-list]');
    var addButton = root.querySelector('[data-provider-add]');
    var status = root.querySelector('[data-provider-status]');
    var counter = 0;

    function trim(value) {
      return String(value === undefined || value === null ? '' : value).replace(/^\s+|\s+$/g, '');
    }

    function escapeAttr(value) {
      return String(value || '').replace(/[&<>"]/g, function(ch) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch];
      });
    }

    function originOf(endpoint) {
      var match = /^https?:\/\/[^/?#@\s\\]+(?=[/?#]|$)/i.exec(trim(endpoint));
      return match ? match[0].toLowerCase() : '';
    }

    function newId() {
      counter += 1;
      return 'p' + Date.now().toString(36) + counter.toString(36);
    }

    function parseModels(value) {
      var parts = String(value || '').split(/[,\n]/);
      var seen = {};
      var result = [];
      var i;
      var model;
      for (i = 0; i < parts.length; i += 1) {
        model = trim(parts[i]);
        if (!model || seen[model]) { continue; }
        seen[model] = true;
        result.push(model);
      }
      return result;
    }

    function readCard(card) {
      var headers = [];
      Array.prototype.forEach.call(card.querySelectorAll('[data-header-row]'), function(row) {
        var name = trim(row.querySelector('[data-header-name]').value);
        var value = trim(row.querySelector('[data-header-value]').value);
        if (name || value) { headers.push({ name: name, value: value }); }
      });
      return {
        id: card.getAttribute('data-provider') || newId(),
        name: trim(card.querySelector('[data-provider-name]').value),
        endpoint: trim(card.querySelector('[data-provider-endpoint]').value),
        apiKey: trim(card.querySelector('[data-provider-key]').value),
        headers: headers,
        models: parseModels(card.querySelector('[data-provider-models]').value)
      };
    }

    function setStatus(card, message, isError) {
      var target = card.querySelector('[data-provider-status]');
      target.textContent = message || '';
      target.className = 'provider-status' + (isError ? ' error' : '');
    }

    function addHeaderRow(card, name, value) {
      var row = root.ownerDocument.createElement('div');
      row.className = 'provider-header-row';
      row.setAttribute('data-header-row', '');
      row.innerHTML = '<input data-header-name placeholder="Header name" aria-label="Header name" autocapitalize="none" spellcheck="false" maxlength="96">' +
        '<input data-header-value type="password" placeholder="Value" aria-label="Header value" autocomplete="off" maxlength="4096">' +
        '<button type="button" data-header-remove>Remove</button>';
      row.querySelector('[data-header-name]').value = name || '';
      row.querySelector('[data-header-value]').value = value || '';
      row.querySelector('[data-header-remove]').addEventListener('click', function() {
        var headers = card.querySelector('[data-provider-headers]');
        if (headers) { headers.removeChild(row); }
        changed();
      });
      card.querySelector('[data-provider-headers]').appendChild(row);
    }

    function changed() {
      if (item.trigger) { item.trigger('change'); }
    }

    function setPhoneFallback(card, visible) {
      var button = card.querySelector('[data-provider-phone]');
      if (button) { button.style.display = visible ? 'inline-block' : 'none'; }
    }

    function refreshModels(card) {
      var provider = readCard(card);
      var url = item.deriveModelsUrl(provider.endpoint);
      var parsed;
      var request;
      setPhoneFallback(card, false);
      if (!url) {
        setStatus(card, 'Enter a base URL ending in /v1 or a full API endpoint.', true);
        return;
      }
      parsed = item.parseHeaders(JSON.stringify({ origin: originOf(provider.endpoint), rows: provider.headers }), provider.endpoint);
      if (parsed.error) {
        setStatus(card, parsed.error, true);
        return;
      }
      if (card._activeRequest) {
        try { card._activeRequest.abort(); } catch (e) {}
        card._activeRequest = null;
      }
      try {
        request = new root.ownerDocument.defaultView.XMLHttpRequest();
        card._activeRequest = request;
        request.open('GET', url, true);
        request.timeout = 15000;
        if (provider.apiKey) { request.setRequestHeader('Authorization', 'Bearer ' + provider.apiKey); }
        parsed.rows.forEach(function(row) { request.setRequestHeader(row.name, row.value); });
        setStatus(card, 'Fetching models...', false);
        request.onload = function() {
          var models;
          if (card._activeRequest !== request) { return; }
          card._activeRequest = null;
          if (request.status < 200 || request.status >= 300) {
            setStatus(card, 'HTTP ' + request.status + (request.status === 401 || request.status === 403 ?
              ': check API key and headers.' : ': check endpoint.'), true);
            setPhoneFallback(card, true);
            return;
          }
          try { models = item.normalizeModels(JSON.parse(request.responseText).data); }
          catch (e) {
            setStatus(card, 'Expected a JSON model list.', true);
            setPhoneFallback(card, true);
            return;
          }
          if (!models.length) {
            setStatus(card, 'No models found. Enter model IDs manually.', true);
            setPhoneFallback(card, true);
            return;
          }
          card.querySelector('[data-provider-models]').value = models.join(', ');
          setStatus(card, models.length + (models.length === 1 ? ' model loaded.' : ' models loaded.'), false);
          changed();
        };
        request.onerror = function() {
          if (card._activeRequest !== request) { return; }
          card._activeRequest = null;
          setStatus(card, 'Cannot reach provider from settings. Try Refresh via phone.', true);
          setPhoneFallback(card, true);
        };
        request.ontimeout = function() {
          if (card._activeRequest !== request) { return; }
          card._activeRequest = null;
          setStatus(card, 'Model request timed out. Try Refresh via phone.', true);
          setPhoneFallback(card, true);
        };
        request.onabort = function() {
          if (card._activeRequest === request) { card._activeRequest = null; }
        };
        request.send();
      } catch (e) {
        card._activeRequest = null;
        setStatus(card, 'Cannot start model refresh. Try Refresh via phone.', true);
        setPhoneFallback(card, true);
      }
    }

    function addProvider(provider, focus) {
      var card = root.ownerDocument.createElement('div');
      var id = (provider && provider.id) || newId();
      provider = provider || {};
      card.className = 'provider-card';
      card.setAttribute('data-provider', id);
      card.innerHTML = '<div class="provider-card-head"><strong data-provider-title></strong><button type="button" data-provider-remove>Remove</button></div>' +
        '<label>Name<input data-provider-name maxlength="80" placeholder="Provider name"></label>' +
        '<label>Endpoint URL<input data-provider-endpoint type="url" autocapitalize="none" spellcheck="false" placeholder="https://example.com/v1"></label>' +
        '<label>API Key<input data-provider-key type="password" autocomplete="off" placeholder="sk-..."></label>' +
        '<details class="provider-headers-block"><summary>Extra Request Headers</summary><div data-provider-headers></div>' +
        '<button type="button" data-provider-add-header>Add header</button></details>' +
        '<label>Models<input data-provider-models type="text" autocapitalize="none" spellcheck="false" placeholder="Comma-separated model IDs"></label>' +
        '<div class="provider-refresh-row"><button type="button" data-provider-refresh>Refresh Models</button><button type="button" data-provider-phone style="display:none">Refresh via phone (closes settings)</button><span class="provider-status" data-provider-status></span></div>';
      card.querySelector('[data-provider-title]').textContent = provider.name || ('Provider ' + (list.children.length + 1));
      card.querySelector('[data-provider-name]').value = provider.name || ('Provider ' + (list.children.length + 1));
      card.querySelector('[data-provider-endpoint]').value = provider.endpoint || '';
      card.querySelector('[data-provider-key]').value = provider.apiKey || '';
      card.querySelector('[data-provider-models]').value = Array.isArray(provider.models) ? provider.models.join(', ') : '';
      (provider.headers || []).forEach(function(row) {
        addHeaderRow(card, row.name, row.value);
      });
      card.querySelector('[data-provider-name]').addEventListener('input', function() {
        card.querySelector('[data-provider-title]').textContent = trim(card.querySelector('[data-provider-name]').value) || 'Provider';
        changed();
      });
      ['[data-provider-endpoint]', '[data-provider-key]', '[data-provider-models]'].forEach(function(selector) {
        card.querySelector(selector).addEventListener('input', changed);
      });
      card.querySelector('[data-provider-add-header]').addEventListener('click', function() {
        addHeaderRow(card, '', '');
        changed();
      });
      card.querySelector('[data-provider-headers]').addEventListener('input', changed);
      card.querySelector('[data-provider-remove]').addEventListener('click', function() {
        if (card._activeRequest) { try { card._activeRequest.abort(); } catch (e) {} }
        list.removeChild(card);
        changed();
      });
      card.querySelector('[data-provider-refresh]').addEventListener('click', function() {
        refreshModels(card);
      });
      card.querySelector('[data-provider-phone]').addEventListener('click', function() {
        var action = clay && typeof clay.getItemByMessageKey === 'function' ?
          clay.getItemByMessageKey('ConfigAction') : null;
        var submit = root.ownerDocument.querySelector('.component-submit button');
        if (!action || typeof action.set !== 'function' || !submit) {
          setStatus(card, 'Refresh via phone is unavailable.', true);
          return;
        }
        action.set('refresh_provider:' + id);
        submit.click();
      });
      list.appendChild(card);
      if (focus) {
        card.querySelector('[data-provider-name]').focus();
      }
    }

    item.parseProviders = function(value) {
      var raw = value;
      if (Array.isArray(raw)) { return raw; }
      try { raw = JSON.parse(raw || '[]'); } catch (e) { return []; }
      return Array.isArray(raw) ? raw : [];
    };

    item.collect = function() {
      var providers = [];
      Array.prototype.forEach.call(list.children, function(card) {
        providers.push(readCard(card));
      });
      return JSON.stringify(providers).replace(/</g, '\\u003c').replace(/\$/g, '\\u0024');
    };

    item.renderProviders = function(providers) {
      list.textContent = '';
      (providers || []).forEach(function(provider) { addProvider(provider, false); });
    };

    addButton.addEventListener('click', function() {
      var count = list.children.length;
      addProvider({ id: newId(), name: 'Provider ' + (count + 1), endpoint: '', apiKey: '', headers: [], models: [] }, true);
      changed();
    });
  }
};
