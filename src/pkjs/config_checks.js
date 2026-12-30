var modelDiscovery = require('./model_discovery');
var parseHeaders = require('./provider_headers');
var opencodeSession = require('./opencode_session');
var providers = require('./providers');
var tools = require('./tools');

var VOICE_TIMEOUT_MS = 15000;
var MAX_MODELS = 200;
var MAX_VOICES = 200;
var MAX_VOICE_CHARS = 128;
var MAX_TOOLS = 64;
var MCP_CHECK_TIMEOUT_MS = 20000;

function trim(value) {
  return String(value === undefined || value === null ? '' : value).replace(/^\s+|\s+$/g, '');
}

function isObject(value) {
  return !!value && typeof value === 'object' && Object.prototype.toString.call(value) !== '[object Array]';
}

function discoverModels(message, reply) {
  var draft = isObject(message.provider) ? message.provider : null;
  var endpoint;
  var apiKey;
  var settings;

  if (!draft) {
    reply({ ok: false, error: 'Provider details are missing.' });
    return;
  }
  endpoint = trim(draft.endpoint);
  apiKey = trim(draft.apiKey);
  if (!endpoint) {
    reply({ ok: false, error: 'Enter an endpoint URL.' });
    return;
  }
  if (!providers.originOf(endpoint)) {
    reply({ ok: false, error: 'Enter a valid HTTP or HTTPS endpoint URL.' });
    return;
  }
  settings = {
    Endpoint: endpoint,
    ApiKey: apiKey,
    ProviderHeadersJson: providers.headerRecord({ endpoint: endpoint, headers: draft.headers })
  };
  try {
    modelDiscovery.discover(settings, function(result) {
      var models;
      if (!result || !Array.isArray(result.models) || !result.models.length) {
        reply({ ok: false, error: trim(result && result.status) || 'Could not load models.' });
        return;
      }
      models = result.models.slice(0, MAX_MODELS);
      var response = {
        ok: true,
        models: models,
        message: models.length + (models.length === 1 ? ' model loaded.' : ' models loaded.')
      };
      if (result.metadata && typeof result.metadata === 'object' && Object.keys(result.metadata).length) {
        response.metadata = {};
        models.forEach(function(model) {
          if (Object.prototype.hasOwnProperty.call(result.metadata, model)) {
            Object.defineProperty(response.metadata, model, {
              value: result.metadata[model], enumerable: true, configurable: true, writable: true
            });
          }
        });
      }
      reply(response);
    });
  } catch (e) {
    reply({ ok: false, error: 'Could not load models.' });
  }
}

function derivePropsUrl(endpoint) {
  var url = trim(endpoint).replace(/[?#].*$/, '').replace(/\/+$/, '');
  var parts = /^(https?:\/\/[^\/?#\s]+)(\/.*)?$/i.exec(url);
  var path;

  if (!parts) {
    return '';
  }
  path = parts[2] || '';
  path = path.replace(/\/(responses|chat\/completions|messages|models|audio\/speech|audio\/voices)$/i, '');
  path = path.replace(/\/v[0-9]+$/i, '');
  path = path.replace(/\/+$/, '');
  return parts[1] + path + '/props';
}

function normalizeVoices(value) {
  var voices = [];
  var seen = {};
  var i;
  var entry;
  var name;

  if (!Array.isArray(value)) {
    return voices;
  }
  for (i = 0; i < value.length && voices.length < MAX_VOICES; i += 1) {
    entry = value[i];
    if (isObject(entry)) {
      if (typeof entry.name === 'string') {
        entry = entry.name;
      } else if (typeof entry.id === 'string') {
        entry = entry.id;
      } else {
        continue;
      }
    }
    if (typeof entry !== 'string') {
      continue;
    }
    name = trim(entry);
    if (!name || name.length > MAX_VOICE_CHARS || seen['voice:' + name]) {
      continue;
    }
    seen['voice:' + name] = true;
    voices.push(name);
  }
  return voices;
}

function discoverVoices(message, reply) {
  var draft = isObject(message.provider) ? message.provider : null;
  var endpoint;
  var apiKey;
  var model = trim(message.model);
  var propsUrl;
  var headers;
  var request;
  var finished = false;

  function finish(result) {
    if (finished) {
      return;
    }
    finished = true;
    reply(result);
  }

  if (!draft) {
    finish({ ok: false, error: 'Provider details are missing.' });
    return;
  }
  endpoint = trim(draft.endpoint);
  apiKey = trim(draft.apiKey);
  if (!endpoint) {
    finish({ ok: false, error: 'Enter an endpoint URL.' });
    return;
  }
  if (!providers.originOf(endpoint)) {
    finish({ ok: false, error: 'Enter a valid HTTP or HTTPS endpoint URL.' });
    return;
  }
  propsUrl = derivePropsUrl(endpoint);
  if (!propsUrl) {
    finish({ ok: false, error: 'Enter a valid HTTP or HTTPS endpoint URL.' });
    return;
  }
  headers = parseHeaders(providers.headerRecord({ endpoint: endpoint, headers: draft.headers }), endpoint);
  if (headers.error) {
    finish({ ok: false, error: headers.error });
    return;
  }
  if (model) {
    propsUrl += '?model=' + encodeURIComponent(model);
  }

  try {
    request = new XMLHttpRequest();
    request.open('GET', propsUrl, true);
    request.timeout = VOICE_TIMEOUT_MS;
    if (apiKey) {
      request.setRequestHeader('Authorization', 'Bearer ' + apiKey);
    }
    headers.rows.forEach(function(row) {
      request.setRequestHeader(row.name, row.value);
    });
    opencodeSession.applySessionHeader(request, propsUrl);
  } catch (e) {
    finish({ ok: false, error: 'Could not start voice discovery.' });
    return;
  }

  request.onload = function() {
    var response;
    var parsed;
    var voices;

    if (request.status < 200 || request.status >= 300) {
      if (request.status === 401 || request.status === 403) {
        finish({ ok: false, error: 'Provider rejected credentials (HTTP ' + request.status + ').' });
      } else if (request.status === 404 || request.status === 405 || request.status === 501) {
        finish({ ok: false, error: 'Voice discovery is not supported by this provider. Enter a voice ID manually.' });
      } else {
        finish({ ok: false, error: 'Could not load voices (HTTP ' + request.status + ').' });
      }
      return;
    }
    try {
      response = JSON.parse(request.responseText || '');
    } catch (e) {
      finish({ ok: false, error: 'Provider returned an invalid voice list.' });
      return;
    }
    if (!response || typeof response !== 'object' || !Array.isArray(response.voices)) {
      finish({ ok: false, error: 'This provider does not report supported voices. Enter a voice ID manually.' });
      return;
    }
    voices = normalizeVoices(response.voices);
    if (!voices.length) {
      finish({ ok: false, error: 'No voices reported by provider. Enter a voice ID manually.' });
      return;
    }
    finish({
      ok: true,
      voices: voices,
      message: voices.length + (voices.length === 1 ? ' voice loaded.' : ' voices loaded.')
    });
  };
  request.onerror = function() {
    finish({ ok: false, error: 'Could not reach provider.' });
  };
  request.ontimeout = function() {
    finish({ ok: false, error: 'Voice discovery timed out.' });
  };
  request.onabort = function() {
    finish({ ok: false, error: 'Voice discovery canceled.' });
  };
  try {
    request.send();
  } catch (e) {
    finish({ ok: false, error: 'Could not send voice discovery request.' });
  }
}

function mcpErrorMessage(error) {
  var text = String(error || '');
  var match = /^MCP HTTP (\d{3})/.exec(text);

  if (match) {
    if (match[1] === '401' || match[1] === '403') {
      return 'MCP server rejected credentials (HTTP ' + match[1] + ').';
    }
    if (match[1] === '404') {
      return 'MCP endpoint not found (HTTP 404).';
    }
    return 'MCP server returned HTTP ' + match[1] + '.';
  }
  if (text === 'MCP request timed out') {
    return 'MCP server timed out.';
  }
  if (text === 'MCP network error') {
    return 'Could not reach MCP server.';
  }
  if (text === 'Bad MCP JSON response' || text === 'No matching MCP response') {
    return 'MCP server returned an invalid response.';
  }
  if (text.indexOf('MCP incompatible protocolVersion') === 0) {
    return 'MCP server protocol version is not supported.';
  }
  return 'Could not connect to MCP server.';
}

function isAllowedMcpTool(server, name) {
  var allowed = server.allowedTools || [];
  var i;
  if (!allowed.length) {
    return true;
  }
  for (i = 0; i < allowed.length; i += 1) {
    if (allowed[i] === name) {
      return true;
    }
  }
  return false;
}

function normalizeToolNames(serverTools, server) {
  var names = [];
  var seen = {};
  var i;
  var name;

  if (!Array.isArray(serverTools)) {
    return names;
  }
  for (i = 0; i < serverTools.length && names.length < MAX_TOOLS; i += 1) {
    name = serverTools[i] && typeof serverTools[i].name === 'string' ? serverTools[i].name : '';
    if (!name || seen['tool:' + name] || !isAllowedMcpTool(server, name)) {
      continue;
    }
    seen['tool:' + name] = true;
    names.push(name);
  }
  return names;
}

function testMcp(message, reply) {
  var draft = isObject(message.server) ? message.server : null;
  var label;
  var url;
  var headers;
  var allowedTools;
  var tempServer;
  var tempSettings;
  var servers;
  var server;
  var context;
  var deadlineTimer = null;
  var finished = false;

  if (!draft) {
    reply({ ok: false, error: 'MCP server details are missing.' });
    return;
  }
  url = trim(draft.url);
  if (!url) {
    reply({ ok: false, error: 'Enter an MCP server URL.' });
    return;
  }
  if (!tools.isValidMcpUrl(url)) {
    reply({ ok: false, error: 'MCP URL must use HTTPS. HTTP is allowed only for localhost.' });
    return;
  }
  label = trim(draft.label) || 'MCP Server';
  allowedTools = draft.allowedTools;
  if (Array.isArray(allowedTools)) {
    allowedTools = allowedTools.join(',');
  }
  headers = draft.headers;
  if (!Array.isArray(headers)) {
    headers = [];
  }
  tempServer = {
    enabled: true,
    label: label,
    url: url,
    description: trim(draft.description),
    allowedTools: trim(allowedTools),
    readOnlyTools: trim(draft.readOnlyTools),
    maxToolCalls: '',
    authorization: trim(draft.authorization),
    headers: headers
  };
  tempSettings = {
    McpServersJson: JSON.stringify([tempServer]),
    MaxToolCalls: 1,
    PerformanceDiagnostics: false
  };

  try {
    servers = tools.parseMcpServers(tempSettings);
  } catch (e) {
    reply({ ok: false, error: 'Invalid MCP server settings.' });
    return;
  }
  if (!servers.length) {
    reply({ ok: false, error: 'Invalid MCP server settings.' });
    return;
  }
  server = servers[0];
  context = { background: true, active: true, requests: [] };

  function abortRequests() {
    var requests = context.requests.slice();
    var i;
    for (i = 0; i < requests.length; i += 1) {
      try {
        requests[i].abort();
      } catch (e) {}
    }
  }

  function finishMcp(error, serverTools) {
    var names;
    if (finished) {
      return;
    }
    finished = true;
    if (deadlineTimer !== null) {
      try {
        clearTimeout(deadlineTimer);
      } catch (e) {}
      deadlineTimer = null;
    }
    context.active = false;
    if (error) {
      abortRequests();
      reply({ ok: false, error: mcpErrorMessage(error) });
      return;
    }
    names = normalizeToolNames(serverTools, server);
    if (!names.length) {
      reply({ ok: true, tools: [], message: 'MCP server connected. No tools available.' });
      return;
    }
    reply({
      ok: true,
      tools: names,
      message: names.length + (names.length === 1 ? ' tool available.' : ' tools available.')
    });
  }

  function timeoutMcp() {
    deadlineTimer = null;
    context.active = false;
    abortRequests();
    finished = true;
    reply({ ok: false, error: 'MCP server timed out.' });
  }

  deadlineTimer = setTimeout(timeoutMcp, MCP_CHECK_TIMEOUT_MS);
  try {
    tools.initializeMcpServer(server, context, function(error, initResult) {
      if (error) {
        finishMcp(error, null);
        return;
      }
      if (initResult && initResult.noTools) {
        finishMcp(null, []);
        return;
      }
      tools.listAllMcpTools(server, context, function(listError, serverTools) {
        finishMcp(listError, serverTools);
      });
    });
  } catch (e) {
    finishMcp('MCP discovery failed');
  }
}

function run(message, callback) {
  var done = false;

  function reply(result) {
    if (done) {
      return;
    }
    done = true;
    if (typeof callback === 'function') {
      callback(result);
    }
  }

  try {
    message = message && typeof message === 'object' ? message : {};
    if (message.type === 'models' || message.type === 'testProvider') {
      discoverModels(message, reply);
      return;
    }
    if (message.type === 'voices') {
      discoverVoices(message, reply);
      return;
    }
    if (message.type === 'testMcp') {
      testMcp(message, reply);
      return;
    }
    reply({ ok: false, error: 'Unknown settings check.' });
  } catch (e) {
    reply({ ok: false, error: 'Settings check failed.' });
  }
}

module.exports = {
  run: run,
  derivePropsUrl: derivePropsUrl
};
