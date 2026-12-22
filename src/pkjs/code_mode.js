// One worker per completion. Only the host owns tool handlers and credentials.
function create(definitions, isCurrent) {
  var worker;
  var timer;
  var ready;
  var finish;
  var busy = false;
  var deferred;
  var first;
  var attempts;
  var session = { start: start, close: close, execute: execute };
  var catalog = definitions.map(function(tool) {
    return { name: tool.name, description: tool.description, parameters: tool.parameters };
  });

  function close() {
    clearTimeout(timer);
    if (worker) { worker.terminate(); }
    worker = null;
  }

  function fail() {
    close();
    if (!isCurrent()) { return; }
    if (ready) {
      notifyReady(false);
    } else if (finish) {
      complete({ error: 'Code Mode stopped. Check earlier actions before retrying.' });
    }
  }

  function notifyReady(ok) {
    var callback = ready;
    ready = null;
    clearTimeout(timer);
    if (!ok) { close(); }
    callback(ok);
  }

  function send(data) {
    clearTimeout(timer);
    timer = setTimeout(fail, 5000);
    try { worker.postMessage(data); } catch (e) { fail(); }
  }

  function start(callback) {
    var url;
    ready = callback;
    try {
      if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
        fail();
        return;
      }
      url = URL.createObjectURL(new Blob([require('./code_worker.json').source], { type: 'text/javascript' }));
      worker = new Worker(url);
    } catch (e) {
      fail();
      return;
    } finally {
      if (url) { URL.revokeObjectURL(url); }
    }
    worker.onerror = worker.onmessageerror = fail;
    worker.onmessage = receive;
    send({ type: 'init', catalog: catalog });
  }

  function execute(args, requestId, callback) {
    if (!worker || !session.dispatch) { callback('Code Mode unavailable'); return; }
    if (typeof args.code !== 'string' || !args.code.trim() || args.code.length > 4000) {
      callback('Expected 1-4000 characters of code');
      return;
    }
    first = true;
    attempts = 0;
    finish = callback;
    send({ type: 'run', code: args.code });
  }

  function complete(data) {
    var callback = finish;
    clearTimeout(timer);
    if (busy) {
      // An unawaited mutation may already be in flight. Never race the next round.
      deferred = { error: 'Script ended before its tool finished. Check actions before retrying.' };
      close();
      return;
    }
    finish = null;
    callback(data.error, data.result);
  }

  function receive(event) {
    var data = event.data;
    var included = first;
    if (!worker || !isCurrent()) { close(); return; }
    if (ready && data.type === 'ready') { notifyReady(data.ok); return; }
    if (!finish) { fail(); return; }
    if (data.type === 'done') { complete(data); return; }
    if (data.type !== 'call' || busy || ++attempts > 16) { fail(); return; }
    first = false;
    busy = true;
    // The existing host tool and watch approval timeouts apply during this wait.
    clearTimeout(timer);
    session.dispatch(data.name, data.input, included, function(result) {
      var value = result.result;
      busy = false;
      if (!isCurrent()) { close(); return; }
      if (deferred) { complete(deferred); return; }
      if (!worker) { return; }
      if (typeof value === 'string' && value.length > 6000) {
        result = { error: 'Tool output exceeds 6000 characters. Request a smaller page.' };
        value = null;
      } else if (typeof value === 'string') {
        try { value = JSON.parse(value); } catch (e) { /* Plain text. */ }
      }
      send({ type: 'reply', error: result.error, value: value });
    });
  }

  session.definition = {
    name: 'execute',
    description: 'Run confined JavaScript on the phone. Return a value. Use return search("term", 0) for schemas (5 per page, offset optional). ' +
      'Await tools["exact_name"]({}) one at a time. Results are parsed JSON or text. No direct network, imports or timers. ' +
      'Each script costs at least one call; every tool call counts. Enabled names: ' +
      catalog.map(function(item) {
        return item.name + '(' + Object.keys((item.parameters || {}).properties || {}).join(',') + ')';
      }).join(', '),
    parameters: {
      type: 'object', properties: { code: { type: 'string', maxLength: 4000 } },
      required: ['code'], additionalProperties: false
    }
  };
  return session;
}

module.exports = { create: create };
