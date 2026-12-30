var CANDIDATE_PROTOCOL_ORDER = ['responses', 'chat', 'messages'];
var CANONICAL_SUFFIX_BY_PROTOCOL = {
  responses: '/responses',
  chat: '/chat/completions',
  messages: '/messages'
};
var CACHE_PROTOCOL_NAMES = { 'responses': true, 'chat-completions': true, 'messages': true };

function endpointProtocol(settings) {
  var path;
  var suffix;

  if (settings && settings.ApiMode === 'chat-completions') {
    return 'chat';
  }
  if (settings && settings.ApiMode === 'responses') {
    return 'responses';
  }
  if (settings && settings.ApiMode === 'messages') {
    return 'messages';
  }

  path = String((settings && settings.Endpoint) || '').toLowerCase();
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(path)) {
    path = path.replace(/^[a-z][a-z0-9+.-]*:\/\/[^\/]*/, '');
  }
  path = path.split('#')[0].split('?')[0];
  while (path.length > 1 && path.charAt(path.length - 1) === '/') {
    path = path.substring(0, path.length - 1);
  }

  suffix = '/chat/completions';
  if (path.length >= suffix.length && path.substring(path.length - suffix.length) === suffix) {
    return 'chat';
  }
  suffix = '/messages';
  if (path.length >= suffix.length && path.substring(path.length - suffix.length) === suffix) {
    return 'messages';
  }

  return 'responses';
}

function internalProtocolFromCacheName(name) {
  if (!CACHE_PROTOCOL_NAMES[name]) {
    return '';
  }
  return name === 'chat-completions' ? 'chat' : name;
}

function cacheProtocolNameFromInternal(protocol) {
  return protocol === 'chat' ? 'chat-completions' : protocol;
}

function isExplicitApiMode(settings) {
  var mode = String((settings && settings.ApiMode) || '');
  return mode === 'responses' || mode === 'chat-completions' || mode === 'messages';
}

function analyzeConfiguredEndpoint(endpoint) {
  var raw = String(endpoint === undefined || endpoint === null ? '' : endpoint);
  var queryIndex = raw.indexOf('?');
  var hashIndex = raw.indexOf('#');
  var cutIndex;
  var main;
  var tail;
  var schemeMatch;
  var rest;
  var slashIndex;
  var authority;
  var path;
  var trailingSlashes;
  var trimmedPath;
  var loweredPath;
  var suffixes = [
    ['responses', '/responses'],
    ['chat', '/chat/completions'],
    ['messages', '/messages']
  ];
  var i;
  var entry;
  var offset;

  if (queryIndex === -1 && hashIndex === -1) {
    main = raw;
    tail = '';
  } else {
    if (queryIndex === -1) {
      cutIndex = hashIndex;
    } else if (hashIndex === -1) {
      cutIndex = queryIndex;
    } else {
      cutIndex = queryIndex < hashIndex ? queryIndex : hashIndex;
    }
    main = raw.substring(0, cutIndex);
    tail = raw.substring(cutIndex);
  }

  schemeMatch = /^[A-Za-z][A-Za-z0-9+\-.]*:\/\//.exec(main);
  if (!schemeMatch) {
    return null;
  }

  rest = main.substring(schemeMatch[0].length);
  slashIndex = rest.indexOf('/');
  if (slashIndex === -1) {
    authority = rest;
    path = '';
  } else {
    authority = rest.substring(0, slashIndex);
    path = rest.substring(slashIndex);
  }
  if (!authority) {
    return null;
  }

  trailingSlashes = 0;
  while (path.length - trailingSlashes > 0 && path.charAt(path.length - 1 - trailingSlashes) === '/') {
    trailingSlashes += 1;
  }
  trimmedPath = path.substring(0, path.length - trailingSlashes);
  loweredPath = trimmedPath.toLowerCase();

  for (i = 0; i < suffixes.length; i += 1) {
    entry = suffixes[i];
    offset = loweredPath.length - entry[1].length;
    if (offset >= 0 && loweredPath.substring(offset) === entry[1]) {
      return {
        protocol: entry[0],
        root: main.substring(0, main.length - trailingSlashes - entry[1].length),
        tail: tail
      };
    }
  }

  return null;
}

function shallowCopySettings(source) {
  var copy = {};
  var key;

  source = source || {};
  for (key in source) {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      copy[key] = source[key];
    }
  }

  return copy;
}

function endpointHost(settings) {
  var endpoint = String((settings && settings.Endpoint) || '');
  var match;

  try {
    match = endpoint.match(/^https?:\/\/([^\/]+)/i);
    return match ? match[1].toLowerCase() : '';
  } catch (e) {
    return '';
  }
}

function isChatEndpoint(settings) {
  return endpointProtocol(settings) === 'chat';
}

function isMessagesEndpoint(settings) {
  return endpointProtocol(settings) === 'messages';
}

function isOpenAiResponsesEndpoint(settings) {
  if (endpointProtocol(settings) !== 'responses') {
    return false;
  }
  return endpointHost(settings) === 'api.openai.com';
}

function create(endpointCache) {
  function buildEndpointPlan(settings) {
    var plan = {
      rotationActive: false,
      originalEndpoint: String((settings && settings.Endpoint) || ''),
      candidates: []
    };
    var info;
    var order;
    var seen;
    var rememberedRaw;
    var remembered;
    var i;
    var protocol;

    function pushCandidate(protocolName, url) {
      var attemptSettings = shallowCopySettings(settings);
      attemptSettings.Endpoint = url;
      plan.candidates.push({ protocol: protocolName, settings: attemptSettings });
    }

    function addProtocol(protocolName) {
      if (!seen[protocolName]) {
        seen[protocolName] = true;
        order.push(protocolName);
      }
    }

    if (!settings || !settings.Endpoint) {
      pushCandidate(endpointProtocol(settings), '');
      return plan;
    }

    info = analyzeConfiguredEndpoint(settings.Endpoint);
    if (!info || isExplicitApiMode(settings) || settings._pinnedProtocol) {
      pushCandidate(endpointProtocol(settings), settings.Endpoint);
      return plan;
    }

    plan.rotationActive = true;
    seen = {};
    order = [];

    rememberedRaw = endpointCache.get(settings.Endpoint, settings.Model);
    remembered = internalProtocolFromCacheName(String(rememberedRaw));
    if (!remembered) {
      addProtocol(info.protocol);
    } else {
      addProtocol(remembered);
    }
    for (i = 0; i < CANDIDATE_PROTOCOL_ORDER.length; i += 1) {
      addProtocol(CANDIDATE_PROTOCOL_ORDER[i]);
    }

    for (i = 0; i < order.length; i += 1) {
      protocol = order[i];
      if (protocol === info.protocol) {
        pushCandidate(protocol, settings.Endpoint);
      } else {
        pushCandidate(protocol, info.root + CANONICAL_SUFFIX_BY_PROTOCOL[protocol] + info.tail);
      }
    }

    return plan;
  }

  return {
    CANONICAL_SUFFIX_BY_PROTOCOL: CANONICAL_SUFFIX_BY_PROTOCOL,
    endpointProtocol: endpointProtocol,
    internalProtocolFromCacheName: internalProtocolFromCacheName,
    cacheProtocolNameFromInternal: cacheProtocolNameFromInternal,
    isExplicitApiMode: isExplicitApiMode,
    analyzeConfiguredEndpoint: analyzeConfiguredEndpoint,
    shallowCopySettings: shallowCopySettings,
    buildEndpointPlan: buildEndpointPlan,
    isChatEndpoint: isChatEndpoint,
    isMessagesEndpoint: isMessagesEndpoint,
    isOpenAiResponsesEndpoint: isOpenAiResponsesEndpoint
  };
}

module.exports = {
  create: create
};
