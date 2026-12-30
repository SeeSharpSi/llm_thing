// PebbleKit JS does not consistently provide atob, btoa or Node buffers.
var alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encode(bytes) {
  var parts = [];
  var text = '';
  var i;
  var word;
  for (i = 0; i < bytes.length; i += 3) {
    word = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    text += alphabet[word >>> 18] + alphabet[(word >>> 12) & 63] +
      (i + 1 < bytes.length ? alphabet[(word >>> 6) & 63] : '=') +
      (i + 2 < bytes.length ? alphabet[word & 63] : '=');
    if (text.length >= 8192) { parts.push(text); text = ''; }
  }
  parts.push(text);
  return parts.join('');
}

function decode(text) {
  if (typeof text !== 'string' || text.length > 8000000 || !text.length) { return null; }
  text = text.replace(/^data:audio\/(?:wav|x-wav);base64,/i, '').replace(/\s/g, '');
  if (text.length % 4 === 1 || /[^A-Za-z0-9+/=]/.test(text)) { return null; }
  text = text.replace(/={1,2}$/, '');
  if (text.indexOf('=') !== -1 || text.length % 4 === 1) { return null; }
  var bytes = new Uint8Array(Math.floor(text.length * 6 / 8));
  var bits = 0;
  var value = 0;
  var pos = 0;
  var i;
  for (i = 0; i < text.length; i += 1) {
    value = (value << 6) | alphabet.indexOf(text[i]);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[pos++] = value >>> bits;
    }
  }
  return bytes;
}

function wav(chunks, size, rate) {
  var bytes = new Uint8Array(44 + size);
  var view = new DataView(bytes.buffer);
  var pos = 44;
  view.setUint32(0, 0x52494646); // RIFF
  view.setUint32(4, size + 36, true);
  view.setUint32(8, 0x57415645); // WAVE
  view.setUint32(12, 0x666d7420);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(36, 0x64617461);
  view.setUint32(40, size, true);
  chunks.forEach(function(chunk) { bytes.set(chunk, pos); pos += chunk.length; });
  return encode(bytes);
}

// IMA ADPCM, low nibble first. The watch decodes at 8 kHz (4 KB/s).
var steps = [7,8,9,10,11,12,13,14,16,17,19,21,23,25,28,31,34,37,41,45,50,55,60,
  66,73,80,88,97,107,118,130,143,157,173,190,209,230,253,279,307,337,371,408,449,
  494,544,598,658,724,796,876,963,1060,1166,1282,1411,1552,1707,1878,2066,2272,
  2499,2749,3024,3327,3660,4026,4428,4871,5358,5894,6484,7132,7845,8630,9493,
  10442,11487,12635,13899,15289,16818,18500,20350,22385,24623,27086,29794,32767];
var changes = [-1,-1,-1,-1,2,4,6,8];

function speech(audio) {
  var bytes;
  var format = audio && audio.format;
  if (typeof Uint8Array !== 'undefined' && audio instanceof Uint8Array) {
    bytes = audio;
  } else if (audio && audio.bytes && typeof audio.bytes.byteLength === 'number') {
    bytes = audio.bytes instanceof Uint8Array ? audio.bytes : new Uint8Array(audio.bytes);
  } else {
    bytes = audio && decode(audio.data);
  }
  if (!bytes || bytes.length < 12) { return null; }
  var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  var rate = 0;
  var channels = 1;
  var start = 0;
  var size = 0;
  var pos;
  var len;
  var type;
  if (view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57415645) {
    for (pos = 12; pos + 8 <= bytes.length; pos += 8 + len + (len & 1)) {
      type = view.getUint32(pos);
      len = view.getUint32(pos + 4, true);
      if (len > bytes.length - pos - 8) { return null; }
      if (type === 0x666d7420) {
        if (len < 16 || view.getUint16(pos + 8, true) !== 1 || view.getUint16(pos + 22, true) !== 16) { return null; }
        channels = view.getUint16(pos + 10, true);
        rate = view.getUint32(pos + 12, true);
      }
      if (type === 0x64617461) { start = pos + 8; size = len; break; }
    }
  } else if (format === 'pcm16') {
    size = bytes.length;
    rate = Number(audio.sample_rate || 24000);
  }
  if (!(rate >= 8000 && rate <= 48000) || (channels !== 1 && channels !== 2) ||
      size < 2 * channels || size % (2 * channels)) { return null; }
  var count = Math.min(240000, Math.floor(size * 8000 / (rate * channels * 2)));
  if (!count) { return null; }
  var output = new Uint8Array(Math.ceil(count / 2));
  var prediction = 0;
  var index = 0;
  var i, end, sum, samples, diff, step, delta, code;
  pos = start;
  for (i = 0; i < count; i += 1) {
    end = start + Math.floor((i + 1) * rate / 8000) * channels * 2;
    sum = samples = 0;
    while (pos < end) { sum += view.getInt16(pos, true); samples += 1; pos += 2; }
    diff = Math.round(sum / samples) - prediction;
    code = diff < 0 ? 8 : 0;
    diff = Math.abs(diff);
    step = steps[index];
    delta = step >> 3;
    if (diff >= step) { code |= 4; diff -= step; delta += step; }
    if (diff >= (step >> 1)) { code |= 2; diff -= step >> 1; delta += step >> 1; }
    if (diff >= (step >> 2)) { code |= 1; delta += step >> 2; }
    prediction = Math.max(-32768, Math.min(32767, prediction + (code & 8 ? -delta : delta)));
    index = Math.max(0, Math.min(88, index + changes[code & 7]));
    output[i >> 1] |= code << ((i & 1) * 4);
  }
  return output;
}

module.exports = { wav: wav, speech: speech, decode: decode };
