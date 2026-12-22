const fs = require('node:fs');
const { buildSync } = require('esbuild');

// Keep modern syntax inside a string so older PebbleKit hosts can load the app.
const source = buildSync({
  entryPoints: ['scripts/code-worker.mjs'],
  bundle: true,
  platform: 'browser',
  minify: true,
  write: false
}).outputFiles[0].text;
const licenses = ['psychoscript', 'acorn'].map(name =>
  fs.readFileSync(`node_modules/${name}/LICENSE`, 'utf8'));
fs.writeFileSync('src/pkjs/code_worker.json', JSON.stringify({ source, licenses }) + '\n');
