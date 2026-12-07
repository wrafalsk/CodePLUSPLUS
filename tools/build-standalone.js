'use strict';

// Builds spotswap-standalone.html: the real app (public/) plus the real
// sizing rules (server/vehicles.js), with an in-browser stand-in for the
// server, all inlined into one file that runs from file:// with no install.
//
//   node tools/build-standalone.js      (or: npm run build:standalone)
//
// test/standalone.test.js fails if the committed file is out of date.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUTPUT = path.join(ROOT, 'spotswap-standalone.html');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

function script(source) {
  // A literal "</script" inside inlined code would end the tag early.
  return `<script>\n${source.replace(/<\/script/gi, '<\\/script')}\n</script>`;
}

function replaceOnce(html, needle, replacement) {
  if (!html.includes(needle)) throw new Error(`build-standalone: expected to find ${needle}`);
  // Function form, so "$" sequences in the inlined code are not interpreted.
  return html.replace(needle, () => replacement);
}

function build() {
  // vehicles.js is CommonJS; give it the two globals it expects.
  const vehicles =
    'window.SpotVehicles = (function () {\n' +
    'const module = { exports: {} };\n' +
    'const process = { env: {} };\n' +
    `${read('server/vehicles.js')}\n` +
    'return module.exports;\n' +
    '})();';

  let html = read('public/index.html');
  html = replaceOnce(html, '<title>SpotSwap</title>', '<title>SpotSwap — standalone demo</title>');
  html = replaceOnce(html, '  <link rel="manifest" href="/manifest.webmanifest">\n', '');
  html = replaceOnce(html, '  <link rel="icon" href="/icon.svg" type="image/svg+xml">\n', '');
  html = replaceOnce(html, '<link rel="stylesheet" href="/styles.css">', `<style>\n${read('public/styles.css')}</style>`);
  html = replaceOnce(
    html,
    '<script src="/app.js"></script>',
    [
      script(vehicles),
      script(read('standalone/backend-shim.js')),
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
