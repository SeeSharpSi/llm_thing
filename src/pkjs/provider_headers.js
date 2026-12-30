// Also serialized into Clay. Keep this function independent of module scope.
function parseHeaders(value, endpoint) {
  var origin = /^https?:\/\/[^/?#@\s\\]+(?=[/?#]|$)/i.exec(String(endpoint || '').trim());
  var result = { origin: origin ? origin[0].toLowerCase() : '', rows: [] };
  var seen = Object.create(null);
  var record, i, row, name, lower;
  try { record = JSON.parse(value || '[]'); } catch (e) { return { error: 'Invalid request headers.' }; }
  if (Array.isArray(record) && !record.length) { return result; }
  if (!record || !Array.isArray(record.rows)) {
    return { error: 'Invalid request headers.' };
  }
  if (!result.origin || record.origin !== result.origin) {
    return { error: 'Endpoint changed. Remove or reassign its request headers.' };
  }
  for (i = 0; i < record.rows.length; i += 1) {
    row = record.rows[i];
    name = row && row.name;
    if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(name)) {
      return { error: 'Invalid request header name in row ' + (i + 1) + '.' };
    }
    lower = name.toLowerCase();
    if (seen[lower] || /^(authorization|content-type|content-length|connection|host|cookie2?|origin|referer|user-agent|transfer-encoding|anthropic-version|x-opencode-session|upgrade|te|trailer|via|expect|keep-alive|date|dnt|accept-encoding|accept-charset)$|^(proxy-|sec-|access-control-request-)/.test(lower)) {
      return { error: 'Duplicate or reserved request header in row ' + (i + 1) + '.' };
    }
    if (typeof row.value !== 'string' || !row.value.trim() || /[^\x20-\x7e]/.test(row.value) || row.value.length > 4096) {
      return { error: 'Enter a single-line header value in row ' + (i + 1) + '.' };
    }
    seen[lower] = true;
    result.rows.push({ name: name, value: row.value.trim() });
  }
  return result;
}

module.exports = parseHeaders;
