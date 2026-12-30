module.exports = {
  name: 'provider_headers',
  template: '<div class="component provider-headers"><details><summary>Extra Request Headers (optional)</summary>' +
    '<p>Only sent to this provider. Values are masked and excluded from backups.</p>' +
    '<div data-rows></div><button type="button" data-add>Add header</button> ' +
    '<p role="status"></p><button type="button" data-reassign>Use headers with this endpoint</button>' +
    '</details><input data-manipulator-target type="hidden"></div>',
  style: '.provider-headers{padding:1rem}.provider-headers summary{cursor:pointer}.provider-headers input:not([type=hidden]){width:100%;box-sizing:border-box;margin:.25rem 0;padding:.5rem}.provider-headers button{margin:.35rem 0}.provider-headers [data-rows]>div{padding:.5rem 0;border-bottom:1px solid #536278}',
  manipulator: {
    parseHeaders: require('../../src/pkjs/provider_headers'),
    get: function() { return this.collect(); },
    set: function(value) { this.render(value); return this.trigger('change'); }
  },
  initialize: function(unused, clay) {
    var item = this;
    var root = item.$element[0];
    var rows = root.querySelector('[data-rows]');
    var reassign = root.querySelector('[data-reassign]');
    var origin = '';
    var endpoint;

    function url() { return endpoint ? endpoint.get() : ''; }
    function currentOrigin() { return item.parseHeaders('[]', url()).origin; }
    item.collect = function() {
      var headers = [];
      Array.prototype.forEach.call(rows.children, function(row) {
        var name = row.children[0].value.trim();
        var value = row.children[1].value;
        if (name || value) { headers.push({ name: name, value: value }); }
      });
      // Clay inserts saved settings into an inline script via String.replace.
      return headers.length ? JSON.stringify({ origin: origin, rows: headers })
        .replace(/</g, '\\u003c').replace(/\$/g, '\\u0024') : '[]';
    };
    function update() {
      var parsed = item.parseHeaders(item.collect(), url());
      root.querySelector('[role=status]').textContent = parsed.error || '';
      reassign.style.display = rows.children.length && origin !== currentOrigin() ? 'block' : 'none';
    }
    function changed() {
      update();
      item.trigger('change');
    }
    function add(name, value) {
      var row = root.ownerDocument.createElement('div');
      row.innerHTML = '<input placeholder="Header name" aria-label="Header name" autocapitalize="none" spellcheck="false" maxlength="96">' +
        '<input type="password" placeholder="Value" aria-label="Header value" autocomplete="off" maxlength="4096">' +
        '<button type="button">Remove</button>';
      row.children[0].value = name || '';
      row.children[1].value = value || '';
      row.children[2].addEventListener('click', function() { rows.removeChild(row); changed(); });
      rows.appendChild(row);
    }
    item.render = function(value) {
      var record;
      try { record = JSON.parse(value || '[]'); } catch (e) { record = []; }
      origin = record && record.origin || '';
      rows.textContent = '';
      if (record && Array.isArray(record.rows)) {
        record.rows.forEach(function(row) { add(row.name, row.value); });
      }
      update();
    };
    rows.addEventListener('input', changed);
    root.querySelector('[data-add]').addEventListener('click', function() {
      if (!rows.children.length) { origin = currentOrigin(); }
      add();
      changed();
    });
    reassign.addEventListener('click', function() { origin = currentOrigin(); changed(); });
    clay.on(clay.EVENTS.AFTER_BUILD, function() {
      endpoint = clay.getItemByMessageKey(item.config.endpointKey);
      endpoint.on('change', update);
      update();
    });
  }
};
