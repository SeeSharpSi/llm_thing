// Responses SSE is cumulative in XHR. Only parse complete events once.
function create(onText) {
  var offset = 0;
  var answer = '';
  var emitted = 0;
  var response;
  var failed = false;

  function read(source, final) {
    var boundary = /\r?\n\r?\n/g;
    var match;
    var data;
    var event;
    if (failed || source.length < offset) { return null; }
    boundary.lastIndex = offset;
    while ((match = boundary.exec(source))) {
      data = source.substring(offset, match.index).split(/\r?\n/).filter(function(line) {
        return line.indexOf('data:') === 0;
      }).map(function(line) { return line.substring(5); }).join('\n').trim();
      offset = boundary.lastIndex;
      if (!data || data === '[DONE]') { continue; }
      try { event = JSON.parse(data); } catch (e) { failed = true; return null; }
      if (!event || event.type === 'error' || event.type === 'response.failed') {
        failed = true;
        return null;
      }
      if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') {
        if (answer.length < 6000) { answer += event.delta.substring(0, 6000 - answer.length); }
      } else if (event.type === 'response.completed' || event.type === 'response.incomplete') {
        response = event.response;
      }
    }
    // Avoid sending partial markup, reasoning blocks, or a trailing surrogate.
    if (!final && !response && answer.length - emitted >= (emitted ? 240 : 32) &&
        !/[<*]|[\ud800-\udbff]$/.test(answer)) {
      emitted = answer.length;
      onText(answer);
    }
    return response;
  }

  return { read: read };
}

module.exports = { create: create };
