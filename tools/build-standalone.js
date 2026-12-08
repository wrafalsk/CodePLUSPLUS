'use strict';

// Builds spotswap-standalone.html: the real app (public/), the map library,
// and the real rules and API (server/core.js, api.js, geo.js, vehicles.js),
// with browser storage standing in for the server, all inlined into one file
// that runs from file:// with no install. The only thing it then needs from
// the network is the map's imagery.
//
//   node tools/build-standalone.js      (or: npm run build:standalone)
//
// test/standalone.test.js fails if the committed file is out of date.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUTPUT = path.join(ROOT, 'spotswap-standalone.html');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

// Server files that are plain JavaScript with no Node APIs, in dependency order.
const SHARED_MODULES = ['vehicles', 'geo', 'core', 'api'];

function script(source) {
  // A literal "</script" inside inlined code would end the tag early.
  return `<script>\n${source.replace(/<\/script/gi, '<\\/script')}\n</script>`;
}

function replaceOnce(html, needle, replacement) {
  if (!html.includes(needle)) throw new Error(`build-standalone: expected to find ${needle}`);
  // Function form, so "$" sequences in the inlined code are not interpreted.
  return html.replace(needle, () => replacement);
}

// Wraps the CommonJS files so they can require() each other in a browser,
// and exposes them as window.SpotSwapModules.
function sharedModules() {
  const definitions = SHARED_MODULES.map((name) =>
    `'${name}': function (module, exports, require, process) {\n${read(`server/${name}.js`)}\n}`);
  return [
    'window.SpotSwapModules = (function () {',
    `const definitions = {\n${definitions.join(',\n')}\n};`,
    'const loaded = {};',
    'function require(file) {',
    "  const name = file.replace(/^\\.\\//, '').replace(/\\.js$/, '');",
    "  if (!definitions[name]) throw new Error('standalone build has no module ' + file);",
    '  if (!loaded[name]) {',
    '    loaded[name] = { exports: {} };',
    '    definitions[name](loaded[name], loaded[name].exports, require, { env: {} });',
    '  }',
    '  return loaded[name].exports;',
    '}',
    `return { ${SHARED_MODULES.map((name) => `${name}: require('./${name}')`).join(', ')} };`,
    '})();',
  ].join('\n');
}

function build() {
  let html = read('public/index.html');
  html = replaceOnce(html, '<title>SpotSwap</title>', '<title>SpotSwap — standalone demo</title>');
  html = replaceOnce(html, '  <link rel="manifest" href="/manifest.webmanifest">\n', '');
  html = replaceOnce(html, '  <link rel="icon" href="/icon.svg" type="image/svg+xml">\n', '');
  html = replaceOnce(html, '  <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">\n', '');
  html = replaceOnce(
    html,
    '<link rel="stylesheet" href="/vendor/maplibre-gl/maplibre-gl.css">',
    `<style>\n${read('public/vendor/maplibre-gl/maplibre-gl.css')}\n</style>`
  );
  html = replaceOnce(html, '<link rel="stylesheet" href="/styles.css">', `<style>\n${read('public/styles.css')}</style>`);
  html = replaceOnce(
    html,
    '<script src="/vendor/maplibre-gl/maplibre-gl.js"></script>',
    script(read('public/vendor/maplibre-gl/maplibre-gl.js'))
  );
  html = replaceOnce(
    html,
    '<script src="/spotmap.js"></script>',
    [
      script(sharedModules()),
      script(read('standalone/backend-shim.js')),
      script(read('public/spotmap.js')),
    ].join('\n')
  );
  html = replaceOnce(html, '<script src="/connecting.js"></script>', script(read('public/connecting.js')));
  html = replaceOnce(
    html,
    '<script src="/app.js"></script>',
    [
      script(read('public/app.js')),
      script(read('standalone/demo-addon.js')),
    ].join('\n')
  );
  return html;
}

if (require.main === module) {
  fs.writeFileSync(OUTPUT, build());
  console.log(`wrote ${path.relative(ROOT, OUTPUT)} (${(fs.statSync(OUTPUT).size / 1024).toFixed(0)} KB)`);
}

module.exports = { build, OUTPUT };
