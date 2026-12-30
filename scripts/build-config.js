'use strict';

// The phone loads a single file from the PBW. Only static field definitions
// belong in this file; all user data comes through configmessage.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const schema = require('../src/pkjs/config');

function asset(name) {
  return fs.readFileSync(path.join(root, 'src/config', name), 'utf8');
}

function buildPage() {
  const config = JSON.stringify(schema).replace(/</g, '\\u003c');
  const page = asset('index.html')
    .replace(/<link rel="stylesheet" href="([\w.-]+\.css)"\s*\/?>/g,
      (_, file) => '<style>' + asset(file) + '</style>')
    .replace(/<script src="([\w.-]+\.js)"><\/script>/g,
      (_, file) => '<script>' + asset(file).replace(/<\/script/gi, '<\\/script') + '</script>')
    .replace(/<script\b/i, tag => '<script>window.CONFIG=' + config + ';</script>' + tag);
  if (/<script[^>]+src=|<link[^>]+stylesheet/.test(page)) {
    throw new Error('All settings assets must be inlined.');
  }
  return page;
}

if (require.main === module) {
  const output = path.join(root, require('../package.json').pebble.configPage);
  const html = buildPage();
  if (!fs.existsSync(output) || fs.readFileSync(output, 'utf8') !== html) {
    fs.writeFileSync(output, html);
  }
}
module.exports = buildPage;
