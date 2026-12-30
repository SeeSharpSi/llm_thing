var codec = require('./audio_codec');
var common = require('./settings');
var watch = require('./watch');
var model = require('./model');
var parseHeaders = require('./provider_headers');
var opencodeSession = require('./opencode_session');
var active;
var streamOwner;

function transcribeUrl(endpoint) {
  var url = common.trim(endpoint).replace(/[?#].*$/, '').replace(/\/+$/, '');
  var parts = /^(https?:\/\/[^\/?#\s]+)(\/.*)$/i.exec(url);
  var path;
  if (!parts) { return ''; }
  path = parts[2];
  if (/\/audio\/transcriptions$/i.test(path)) { return parts[1] + path; }
  if (/\/v[0-9]+$/i.test(path)) { return parts[1] + path + '/audio/transcriptions'; }
  if (/\/(responses|chat\/completions|messages)$/i.test(path)) {
    return parts[1] + path.replace(/\/(responses|chat\/completions|messages)$/i, '/audio/transcriptions');
  }
  return '';
}

function transcriptFromResponse(responseText) {
  var response;
  if (typeof responseText !== 'string') { return ''; }
  try {
    response = JSON.parse(responseText);
  } catch (e) {
    return responseText;
  }
  if (!response || typeof response !== 'object' || Array.isArray(response)) { return ''; }
  if (Object.prototype.hasOwnProperty.call(response, 'error') &&
      response.error !== null && response.error !== undefined &&
      response.error !== false && response.error !== '') {
    return '';
  }
  if (typeof response.text === 'string' && response.text) { return response.text; }
  if (typeof response.transcript === 'string' && response.transcript) { return response.transcript; }
  return '';
}

function transcribe(id, provider, wav, callback) {
  var url = transcribeUrl(provider.endpoint);
  var headers = parseHeaders(provider.headersJson, provider.endpoint);
  var wavBytes = codec.decode(wav);
  var done = false;
  var boundary, prefix, suffix, body, request, i, text;

  function finish(result) {
    if (done) { return; }
    done = true;
    callback(typeof result === 'string' ? common.trim(result) : '');
  }

  if (!url || headers.error || !wavBytes || typeof XMLHttpRequest === 'undefined') {
    finish('');
    return;
  }
  boundary = '----LLMThing' + Date.now() + Math.floor(Math.random() * 1000000);
  prefix = '--' + boundary + '\r\nContent-Disposition: form-data; name="model"\r\n\r\n' +
    common.trim(provider.model) + '\r\n' +
    '--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="speech.wav"\r\n' +
    'Content-Type: audio/wav\r\n\r\n';
  suffix = '\r\n--' + boundary + '--\r\n';
  body = new Uint8Array(prefix.length + wavBytes.length + suffix.length);
  for (i = 0; i < prefix.length; i += 1) { body[i] = prefix.charCodeAt(i) & 255; }
  body.set(wavBytes, prefix.length);
  for (i = 0; i < suffix.length; i += 1) {
    body[prefix.length + wavBytes.length + i] = suffix.charCodeAt(i) & 255;
  }
  try {
    request = new XMLHttpRequest();
    request.open('POST', url, true);
    request.timeout = provider.timeout || common.DEFAULT_REQUEST_TIMEOUT_MS;
    request.setRequestHeader('Content-Type', 'multipart/form-data; boundary=' + boundary);
    if (common.trim(provider.apiKey)) {
      request.setRequestHeader('Authorization', 'Bearer ' + common.trim(provider.apiKey));
    }
    opencodeSession.applySessionHeader(request, url);
    headers.rows.forEach(function(row) { request.setRequestHeader(row.name, row.value); });
    if (!watch.trackXhr(id, request)) { return; }
    request.onload = function() {
      watch.untrackXhr(id, request);
      if (!watch.isCurrentRequest(id)) { finish(''); return; }
      if (request.status < 200 || request.status >= 300) { finish(''); return; }
      text = transcriptFromResponse(request.responseText);
      finish(common.truncate(text, common.MAX_CHAT_HISTORY_MESSAGE_CHARS));
    };
    request.onerror = request.ontimeout = request.onabort = function() {
      watch.untrackXhr(id, request);
      finish('');
    };
    request.send(body);
  } catch (e) {
    finish('');
  }
}

function recordingMode(settings) {
  if (!settings) { return ''; }
  if (settings.AudioMode) { return 'audio'; }
  if (settings.CustomTranscription) { return 'transcription'; }
  return '';
}

function recordingProvider(settings, mode) {
  if (mode === 'audio') {
    return {
      endpoint: settings.AudioEndpoint,
      apiKey: settings.AudioApiKey,
      headersJson: settings.AudioHeadersJson,
      model: settings.AudioModel,
      timeout: settings.RequestTimeoutMs
    };
  }
  return {
    endpoint: settings.TranscriptionEndpoint,
    apiKey: settings.TranscriptionApiKey,
    headersJson: settings.TranscriptionHeadersJson,
    model: settings.TranscriptionModel,
    timeout: settings.RequestTimeoutMs
  };
}

function sameRecordingSettings(mode, left, right) {
  var a;
  var b;
  if (!left || !right || left.AudioMode !== right.AudioMode ||
      left.CustomTranscription !== right.CustomTranscription) {
    return false;
  }
  if (mode === 'transcription' &&
      (common.trim(left.MainProviderId) !== common.trim(right.MainProviderId) ||
       common.trim(left.Endpoint) !== common.trim(right.Endpoint))) {
    return false;
  }
  a = recordingProvider(left, mode);
  b = recordingProvider(right, mode);
  return a.endpoint === b.endpoint && a.model === b.model &&
    a.apiKey === b.apiKey && a.headersJson === b.headersJson;
}

function configuredProvider(settings, mode) {
  var provider = recordingProvider(settings, mode);
  if (!/^https?:\/\/[^\s/?#]+/i.test(common.trim(provider.endpoint)) ||
      !common.trim(provider.model)) {
    return null;
  }
  return provider;
}

function cancel(id) {
  if (!active || (id !== undefined && id !== active.id)) { return; }
  clearTimeout(active.timer);
  active.chunks = [];
  if (streamOwner === active) { streamOwner = null; }
  active = null;
}

function fail(message) {
  if (!active) { return; }
  var id = active.id;
  cancel();
  if (watch.isCurrentRequest(id)) {
    watch.sendError(id, message, function() { watch.finishRequestLifecycle(id); });
  }
}

function deadline(session, ms) {
  clearTimeout(session.timer);
  session.timer = setTimeout(function() {
    if (active === session) { fail('Recording timed out. Try again.'); }
  }, ms);
}

function begin(id) {
  if (active && active.id === id) { return; }
  cancel();
  watch.beginRequestLifecycle(id);
  var settings = common.loadSettings();
  var mode = recordingMode(settings);
  var session = { id: id, settings: settings, mode: mode, chunks: [], size: 0 };
  active = session;
  if (!mode) {
    fail('Recording is not enabled in settings.');
    return;
  }
  if (!configuredProvider(settings, mode)) {
    fail(mode === 'audio' ? 'Set the Direct Audio endpoint and model on your phone.' :
      'Set the Custom Transcription provider and model on your phone.');
    return;
  }
  deadline(session, 15000);
  watch.sendMessage({ RequestId: id, AudioReady: 1 }, null, function() {
    if (active === session) { fail('Could not start microphone.'); }
  });
}

function start(event) {
  streamOwner = active;
  if (!active) { return; }
  var rate = Number(event.sampleRate);
  if (active.rate || event.format !== 'pcm16le' || !(rate >= 8000 && rate <= 48000) || rate % 1) {
    fail('Unsupported microphone stream.');
    return;
  }
  active.rate = rate;
  deadline(active, 35000);
}

function data(event) {
  if (!active || active !== streamOwner || !active.rate || active.stopped) { return; }
  var bytes = typeof event.data === 'string' ? codec.decode(event.data) : new Uint8Array(event.data);
  if (!bytes || bytes.length % 2 || active.size + bytes.length > active.rate * 60 ||
      active.chunks.length >= 1500) {
    fail('Invalid recording or longer than 30 seconds.');
    return;
  }
  active.chunks.push(bytes);
  active.size += bytes.length;
}

// The microphone and AppMessage channels can finish in either order. An
// interruption, disconnect or BACK never constitutes permission to upload.
function finish() {
  var session = active;
  if (!session.submitted || !session.stopped) { deadline(session, 5000); return; }
  if (!session.size) { fail('No audio received.'); return; }
  var settings = session.settings;
  var mode = session.mode;
  var current = common.loadSettings();
  if (!watch.isCurrentRequest(session.id)) { cancel(); return; }
  if (!sameRecordingSettings(mode, settings, current)) {
    fail('Recording settings changed. Record again.');
    return;
  }
  var wav = codec.wav(session.chunks, session.size, session.rate);
  var id = session.id;
  cancel();
  watch.progressSet(id, 'Transcribing', '');
  transcribe(id, recordingProvider(settings, mode), wav, function(transcript) {
    if (!watch.isCurrentRequest(id)) { return; }
    if (!sameRecordingSettings(mode, settings, common.loadSettings())) {
      watch.sendError(id, 'Recording settings changed. Record again.', function() {
        watch.finishRequestLifecycle(id);
      });
      return;
    }
    if (mode === 'audio') {
      model.requestCompletion(id, transcript || '[Voice message]', wav);
    } else if (!transcript) {
      watch.sendError(id, 'Transcription failed. Check the transcription provider and model.', function() {
        watch.finishRequestLifecycle(id);
      });
    } else {
      model.requestCompletion(id, transcript);
    }
  });
}

function stop() {
  var session = streamOwner;
  streamOwner = null;
  if (!active || session !== active) { return; }
  active.stopped = true;
  finish();
}

function submit(id) {
  if (!active || id !== active.id || active.submitted) { return; }
  active.submitted = true;
  finish();
}

module.exports = { begin: begin, start: start, data: data, stop: stop, submit: submit, cancel: cancel };
