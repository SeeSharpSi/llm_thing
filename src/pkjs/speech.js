var common = require('./settings');
var defaultWatch = require('./watch');
var audioCodec = require('./audio_codec');
var parseHeaders = require('./provider_headers');
var opencodeSession = require('./opencode_session');

var DEFAULT_SPEECH_TIMEOUT_MS = 30000;
var MAX_SPEECH_TIMEOUT_MS = 30000;
var s_active_handles = [];

// llama-server exposes speech at /v1/audio/speech rather than inline chat audio.
function deriveSpeechUrl(endpoint) {
  var url = common.trim(endpoint).replace(/[?#].*$/, '').replace(/\/+$/, '');
  var parts = /^(https?:\/\/[^\/?#\s]+)(\/.*)$/i.exec(url);
  var path;
  if (!parts) { return ''; }
  path = parts[2];
  if (/\/audio\/speech$/i.test(path)) { return parts[1] + path; }
  if (/\/v[0-9]+$/i.test(path)) { return parts[1] + path + '/audio/speech'; }
  if (/\/(responses|chat\/completions|messages)$/i.test(path)) {
    return parts[1] + path.replace(/\/(responses|chat\/completions|messages)$/i, '/audio/speech');
  }
  return '';
}

function audioSpeechProvider(settings) {
  return {
    endpoint: settings.AudioEndpoint || settings.Endpoint,
    apiKey: settings.ApiKey,
    headersJson: settings.ProviderHeadersJson,
    model: settings.Model,
    timeout: settings.RequestTimeoutMs,
    voice: settings.AudioVoice
  };
}

function customTtsProvider(settings) {
  return {
    endpoint: settings.TtsEndpoint,
    apiKey: settings.TtsApiKey,
    headersJson: settings.TtsHeadersJson,
    model: settings.TtsModel,
    timeout: settings.RequestTimeoutMs,
    voice: settings.AudioVoice
  };
}

function boundedTimeout(value) {
  var timeout = Number(value);
  if (!isFinite(timeout) || timeout <= 0) {
    return DEFAULT_SPEECH_TIMEOUT_MS;
  }
  timeout = Math.floor(timeout);
  if (timeout < 1) { timeout = 1; }
  return timeout > MAX_SPEECH_TIMEOUT_MS ? MAX_SPEECH_TIMEOUT_MS : timeout;
}

function requestSpeechAudio(context, provider, text, callback, options) {
  var requestId = context && context.requestId;
  var watch = options && options.watch ? options.watch : defaultWatch;
  var isCurrent = options && typeof options.isCurrent === 'function' ? options.isCurrent : function() {
    return !!context && watch.isCurrentRequest(requestId);
  };
  var callbackFn = typeof callback === 'function' ? callback : function() {};
  var endpoint = provider && provider.endpoint || '';
  var url = deriveSpeechUrl(endpoint);
  var headers = parseHeaders(provider && provider.headersJson, endpoint);
  var spoken = common.trim(text);
  var voice = common.trim(provider && provider.voice);
  var model = common.trim(provider && provider.model);
  var payload = { model: model, input: spoken, response_format: 'wav' };
  var timeoutMs = boundedTimeout(provider && provider.timeout);
  var request = null;
  var timer = null;
  var done = false;
  var registered = false;
  var handle = {
    cancel: function() {
      finish(null, false, true);
    },
    reattach: function() {
      if (done || !request) { return false; }
      watch.untrackXhr(requestId, request);
      return watch.trackXhr(requestId, request);
    },
    isSettled: function() {
      return done;
    }
  };

  function unregisterHandle() {
    var index;
    if (!registered) { return; }
    registered = false;
    index = s_active_handles.indexOf(handle);
    if (index !== -1) { s_active_handles.splice(index, 1); }
  }

  function clearTimer() {
    if (timer !== null) {
      if (typeof clearTimeout === 'function') {
        clearTimeout(timer);
      }
      timer = null;
    }
  }

  function finish(bytes, notify, abort) {
    var notifyCurrent = false;
    var notifyCallback;
    if (done) { return; }
    done = true;
    clearTimer();
    if (request) {
      watch.untrackXhr(requestId, request);
      request.onload = null;
      request.onerror = null;
      request.ontimeout = null;
      request.onabort = null;
      if (abort) {
        try { request.abort(); } catch (e) {}
      }
      request = null;
    }
    unregisterHandle();
    notifyCurrent = notify && isCurrent();
    notifyCallback = callbackFn;
    callbackFn = null;
    context = null;
    provider = null;
    headers = null;
    spoken = null;
    voice = null;
    model = null;
    endpoint = null;
    url = null;
    payload = null;
    watch = null;
    isCurrent = function() { return false; };
    if (notifyCurrent && notifyCallback) {
      notifyCallback(bytes || null);
    }
  }

  if (!url || !spoken || !model || !headers || headers.error ||
      typeof XMLHttpRequest === 'undefined') {
    finish(null, true, false);
    return handle;
  }
  if (voice) { payload.voice = voice; }
  try {
    request = new XMLHttpRequest();
    request.open('POST', url, true);
    request.responseType = 'arraybuffer';
    request.timeout = timeoutMs;
    request.setRequestHeader('Content-Type', 'application/json');
    if (common.trim(provider.apiKey)) {
      request.setRequestHeader('Authorization', 'Bearer ' + common.trim(provider.apiKey));
    }
    opencodeSession.applySessionHeader(request, url);
    headers.rows.forEach(function(row) { request.setRequestHeader(row.name, row.value); });
    if (!watch.trackXhr(requestId, request)) {
      request = null;
      done = true;
      return handle;
    }
    s_active_handles.push(handle);
    registered = true;
    request.onload = function() {
      if (done) { return; }
      if (!isCurrent()) {
        finish(null, false, false);
        return;
      }
      if (request.status < 200 || request.status >= 300) {
        common.logDebug('speech request status=' + request.status);
        finish(null, true, false);
        return;
      }
      try {
        var bytes = request.response;
        if (!bytes && typeof request.responseText === 'string' && request.responseText) {
          finish(audioCodec.speech({ data: request.responseText, format: 'wav' }), true, false);
          return;
        }
        finish(bytes ? audioCodec.speech({ bytes: bytes }) : null, true, false);
      } catch (e) {
        common.logDebug('speech audio decode failed');
        finish(null, true, false);
      }
    };
    request.onerror = function() {
      finish(null, true, false);
    };
    request.ontimeout = function() {
      finish(null, true, false);
    };
    request.onabort = function() {
      finish(null, true, false);
    };
    if (typeof setTimeout === 'function') {
      timer = setTimeout(function() {
        timer = null;
        common.logDebug('speech request timeout');
        finish(null, true, true);
      }, timeoutMs);
      if (timer && typeof timer.unref === 'function') { timer.unref(); }
    }
    request.send(JSON.stringify(payload));
  } catch (e) {
    common.logDebug('speech request failed');
    finish(null, true, false);
  }
  return handle;
}

function cancelActive() {
  var handles = s_active_handles.slice();
  var i;
  for (i = 0; i < handles.length; i += 1) {
    handles[i].cancel();
  }
}

function activeCount() {
  return s_active_handles.length;
}

module.exports = {
  DEFAULT_SPEECH_TIMEOUT_MS: DEFAULT_SPEECH_TIMEOUT_MS,
  MAX_SPEECH_TIMEOUT_MS: MAX_SPEECH_TIMEOUT_MS,
  deriveSpeechUrl: deriveSpeechUrl,
  audioSpeechProvider: audioSpeechProvider,
  customTtsProvider: customTtsProvider,
  boundedTimeout: boundedTimeout,
  requestSpeechAudio: requestSpeechAudio,
  cancelActive: cancelActive,
  activeCount: activeCount
};
