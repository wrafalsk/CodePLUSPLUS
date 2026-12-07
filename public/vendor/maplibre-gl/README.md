# MapLibre GL JS (vendored)

The map library, copied here unmodified so the app needs no install step and
no CDN.

- Package: `maplibre-gl` 5.24.1, from the npm registry
- Files: `dist/maplibre-gl.js`, `dist/maplibre-gl.css`, `dist/LICENSE.txt`
- License: BSD-3-Clause (see `LICENSE.txt`)
- Project: https://maplibre.org

The 5.x line is used on purpose: it still ships a single classic script with
the worker built in, which is what lets the standalone demo run from one HTML
file. Version 6 ships ES modules with a separate worker file.

To update, replace the three files with the same paths from a newer 5.x
package and run the tests.
