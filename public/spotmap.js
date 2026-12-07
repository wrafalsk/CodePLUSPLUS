'use strict';

// The real map.
//
// One MapLibre map is created on first use and moved from screen to screen,
// so the page only ever holds one of them. Each screen describes what it
// wants shown — a pin, a walking radius, nearby spots, the spot you are
// matched with — and this draws it.
//
// Where the imagery comes from is configuration (see server/api.js). A vector
// style is tried first; if it cannot be loaded, plain image tiles are used —
// but only on a page with a web address, see chooseStyle() — and failing that
// the map still works as a blank surface. Every position is a real coordinate
// whether or not there is a picture underneath it.

const SpotMap = (() => {
  const VIEW_KEY = 'spotswap.mapView';
  const ZONE_METERS = 60; // how large an approximate spot is drawn
  const EMPTY = { type: 'FeatureCollection', features: [] };

  let settings = null; // config.map from the server
  let map = null;
  let host = null; // the element MapLibre draws into; moved from slot to slot
  let styleReady = null; // resolves once layers can be added
  let unavailable = false; // true if no map can be created in this browser
  let imagery = 'unknown'; // 'vector' | 'tiles' | 'none'
  let imageryFailed = false; // imagery is configured, but none of it could be used
  let current = {}; // what the current screen last asked for
  let calls = 0;
  let rememberView = true; // off between signing out and the next screen that shows the map
  let tilesOk = 0;
  let tileErrors = 0;
  const markers = { pin: null, target: null, mine: null, spots: new Map() };

  const cssColor = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const toPos = (lngLat) => ({ lat: lngLat.lat, lng: lngLat.lng });

  // ---------- where the imagery comes from ----------

  async function fetchWithTimeout(url, ms) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      return await fetch(url, { signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  // Image tile servers commonly answer only pages that say which website they
  // are on — OpenStreetMap's does — and a page opened from a file on disk has
  // no website to name. Asking anyway gets a picture saying "access blocked"
  // in place of every piece of the map, so from such a page we don't ask.
  const pageHasWebAddress = /^https?:$/.test(location.protocol);

  async function styleLoads(url) {
    try {
      const res = await fetchWithTimeout(url, 8000);
      if (!res.ok) return false;
      const style = await res.json(); // a style, not an error page
      return !!style && Array.isArray(style.layers);
    } catch {
      return false;
    }
  }

  async function chooseStyle() {
    if (settings.styleUrl && await styleLoads(settings.styleUrl)) {
      imagery = 'vector';
      return settings.styleUrl; // by address, so that anything relative inside it resolves
    }
    if (settings.tileUrl && pageHasWebAddress) {
      imagery = 'tiles';
      return {
        version: 8,
        sources: {
          tiles: {
            type: 'raster',
            tiles: [settings.tileUrl],
            tileSize: 256,
            maxzoom: settings.tileMaxZoom || 19,
            attribution: settings.tileAttribution || '',
          },
        },
        layers: [{ id: 'tiles', type: 'raster', source: 'tiles' }],
      };
    }
    imagery = 'none';
    imageryFailed = !!(settings.styleUrl || settings.tileUrl);
    return {
      version: 8,
      sources: {},
      layers: [{ id: 'blank', type: 'background', paint: { 'background-color': cssColor('--map-block') } }],
    };
  }

  // ---------- geometry ----------

  // A circle on the ground, as a polygon.
  function circle(center, meters, properties) {
    const dLat = meters / 111320;
    const dLng = meters / (111320 * Math.cos((center.lat * Math.PI) / 180));
    const ring = [];
    for (let i = 0; i <= 64; i++) {
      const angle = (i / 64) * 2 * Math.PI;
      ring.push([center.lng + dLng * Math.cos(angle), center.lat + dLat * Math.sin(angle)]);
    }
    return { type: 'Feature', properties: properties || {}, geometry: { type: 'Polygon', coordinates: [ring] } };
  }

  function boundsOf(points) {
    const bounds = new maplibregl.LngLatBounds();
    for (const p of points) bounds.extend([p.lng, p.lat]);
    return bounds;
  }

  // ---------- markers ----------

  const PIN_SHAPE =
    '<svg viewBox="0 0 28 38" width="28" height="38" aria-hidden="true">' +
    '<path d="M14 37C14 37 2 22.5 2 13.5a12 12 0 0 1 24 0C26 22.5 14 37 14 37z" fill="currentColor" stroke="#fff" stroke-width="2"/>' +
    '<circle cx="14" cy="13.5" r="4.5" fill="#fff"/></svg>';

  function pinElement(kind) {
    const el = document.createElement('div');
    el.className = `map-pin ${kind || 'pin'}`;
    el.innerHTML = PIN_SHAPE; // a fixed drawing, not user content
    return el;
  }

  function targetElement() {
    const el = document.createElement('div');
    el.className = 'map-target';
    el.textContent = 'P';
    return el;
  }

  function setMarker(name, position, makeElement, options) {
    const existing = markers[name];
    if (!position) {
      if (existing) existing.marker.remove();
      markers[name] = null;
      return;
    }
    const kind = options.kind || '';
    if (existing && existing.kind !== kind) {
      existing.marker.remove();
      markers[name] = null;
    }
    if (!markers[name]) {
      const marker = new maplibregl.Marker({ element: makeElement(), anchor: options.anchor }).setLngLat([position.lng, position.lat]).addTo(map);
      // Dragging the pin is the same as tapping where you want it.
      marker.on('dragend', () => current.onPick && current.onPick(toPos(marker.getLngLat())));
      markers[name] = { marker, kind };
    }
    markers[name].marker.setLngLat([position.lng, position.lat]);
    markers[name].marker.setDraggable(!!options.draggable);
  }

  // Other people's spots: a "P" in the middle of a block-sized zone.
  function syncSpotMarkers(spots) {
    const wanted = new Map(spots.map((spot) => [spot.id, spot]));
    for (const [id, entry] of markers.spots) {
      if (!wanted.has(id)) {
        entry.marker.remove();
        markers.spots.delete(id);
      }
    }
    for (const spot of spots) {
      let entry = markers.spots.get(spot.id);
      if (!entry) {
        const el = document.createElement('button');
        el.type = 'button';
        el.textContent = 'P';
        el.addEventListener('click', (e) => {
          e.stopPropagation(); // not a tap on the map
          if (current.onSpot) current.onSpot(spot.id);
        });
        entry = { el, marker: new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([spot.pos.lng, spot.pos.lat]).addTo(map) };
        markers.spots.set(spot.id, entry);
      }
      entry.el.className = `map-chip ${spot.taken ? 'taken' : spot.fit || 'fits'}`;
      entry.el.setAttribute('aria-label', spot.label || 'A spot opening up');
      entry.marker.setLngLat([spot.pos.lng, spot.pos.lat]);
    }
  }

  // ---------- drawing what a screen asked for ----------

  function frame(view, animate) {
    const points = [view.pin, view.target, view.mine].filter(Boolean);
    if (view.frame === 'all') for (const spot of view.spots || []) points.push(spot.pos);
    if (view.pin && view.radiusMeters) {
      const edge = circle(view.pin, view.radiusMeters).geometry.coordinates[0];
      for (const i of [0, 16, 32, 48]) points.push({ lng: edge[i][0], lat: edge[i][1] });
    }
    if (!points.length) return; // nothing to aim at: leave the map where it is
    if (points.length === 1) {
      map.jumpTo({ center: [points[0].lng, points[0].lat], zoom: 16 });
      return;
    }
    map.fitBounds(boundsOf(points), { padding: 36, maxZoom: 17, duration: animate ? 700 : 0 });
  }

  function apply(view, options) {
    current = view;
    map.getSource('radius').setData(view.pin && view.radiusMeters ? circle(view.pin, view.radiusMeters) : EMPTY);
    map.getSource('zones').setData({
      type: 'FeatureCollection',
      features: (view.spots || [])
        .filter((spot) => spot.approximate)
        .map((spot) => circle(spot.pos, ZONE_METERS, { fit: spot.taken ? 'taken' : spot.fit || 'fits' })),
    });
    setMarker('pin', view.pin, () => pinElement(view.pinKind), { anchor: 'bottom', kind: view.pinKind || 'pin', draggable: view.draggable });
    setMarker('mine', view.mine, () => pinElement('car'), { anchor: 'bottom' });
    setMarker('target', view.target, targetElement, { anchor: 'center' });
    syncSpotMarkers(view.spots || []);
    host.classList.toggle('picking', !!view.onPick);
    if (options.frame) frame(view, options.animate);
  }

  // ---------- creating the map ----------

  function savedView() {
    try {
      const view = JSON.parse(localStorage.getItem(VIEW_KEY));
      return view && Number.isFinite(view.lat) && Number.isFinite(view.lng) && Number.isFinite(view.zoom) ? view : null;
    } catch {
      return null;
    }
  }

  function addLayers() {
    const byFit = (fallback) => [
      'match', ['get', 'fit'],
      'fits', cssColor('--ok'),
      'tight', cssColor('--accent'),
      'too-big', cssColor('--danger'),
      'taken', cssColor('--muted'),
      fallback,
    ];
    map.addSource('radius', { type: 'geojson', data: EMPTY });
    map.addLayer({ id: 'radius-fill', type: 'fill', source: 'radius', paint: { 'fill-color': cssColor('--primary'), 'fill-opacity': 0.1 } });
    map.addLayer({ id: 'radius-line', type: 'line', source: 'radius', paint: { 'line-color': cssColor('--primary'), 'line-width': 2, 'line-dasharray': [2, 2] } });
    map.addSource('zones', { type: 'geojson', data: EMPTY });
    map.addLayer({ id: 'zones-fill', type: 'fill', source: 'zones', paint: { 'fill-color': byFit(cssColor('--primary')), 'fill-opacity': 0.25 } });
    map.addLayer({ id: 'zones-line', type: 'line', source: 'zones', paint: { 'line-color': byFit(cssColor('--primary')), 'line-width': 1.5 } });
  }

  const NO_IMAGES = "The map's pictures couldn't be loaded. Pins and distances still work.";

  function say(message, offerRetry) {
    let note = host.querySelector('.map-note');
    if (!note) {
      note = document.createElement('div');
      note.className = 'map-note';
      host.append(note);
    }
    note.textContent = message;
    if (offerRetry) {
      const again = document.createElement('button');
      again.type = 'button';
      again.className = 'link';
      again.textContent = 'Try again';
      // The map is built once per visit, so trying again means loading the app again.
      again.addEventListener('click', (e) => {
        e.stopPropagation(); // not a tap on the map
        location.reload();
      });
      note.append(' ', again);
    }
  }

  async function build(slot) {
    const style = await chooseStyle();
    host = document.createElement('div');
    host.className = 'map-host';
    slot.replaceChildren(host); // MapLibre measures its container, so attach first

    const start = savedView() || settings.start;
    map = new maplibregl.Map({
      container: host,
      style,
      center: [start.lng, start.lat],
      zoom: start.zoom,
      attributionControl: { compact: true },
      // One finger scrolls the page, two move the map — it sits inside a page that scrolls.
      cooperativeGestures: true,
      dragRotate: false,
      pitchWithRotate: false,
      maxPitch: 0,
    });
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

    map.on('click', (e) => current.onPick && current.onPick(toPos(e.lngLat)));
    map.on('moveend', () => {
      if (!rememberView) return;
      const center = map.getCenter();
      try {
        // Kept on this device only, so the map reopens where you left it.
        localStorage.setItem(VIEW_KEY, JSON.stringify({ lat: center.lat, lng: center.lng, zoom: map.getZoom() }));
      } catch {
        /* private browsing: fine */
      }
    });
    map.on('data', (e) => {
      // Pieces of the map itself, not of the shapes this file draws on top of it.
      if (e.dataType === 'source' && e.tile && e.sourceId !== 'radius' && e.sourceId !== 'zones') tilesOk += 1;
    });
    map.on('error', () => {
      tileErrors += 1;
    });
    setTimeout(() => {
      if (imagery !== 'none' && tilesOk === 0 && tileErrors > 0) say(NO_IMAGES, true);
    }, 8000);
    if (imageryFailed) say(NO_IMAGES, true);
    else if (imagery === 'none') say('No map imagery is configured. Pins and distances still work.');

    styleReady = new Promise((resolve) => {
      map.once('style.load', () => {
        addLayers();
        resolve();
      });
    });
  }

  function fallback(slot) {
    const note = document.createElement('p');
    note.className = 'note warn';
    note.textContent = "The map can't be shown in this browser. You can still set places with the “use my current location” buttons.";
    slot.replaceChildren(note);
  }

  // ---------- what the app calls ----------

  return {
    init(mapSettings) {
      settings = mapSettings;
    },

    // Puts the map in `slot` and shows `view`:
    //   pin, pinKind ('pin' | 'car'), draggable, onPick(position)
    //   radiusMeters
    //   spots: [{ id, pos, approximate, fit, taken, label }], onSpot(id)
    //   target: the exact spot you are matched with
    //   mine: where you said your own car is
    //   frame: 'all' to include every spot when choosing what to show
    async show(slot, view) {
      const call = ++calls;
      rememberView = true;
      if (unavailable || typeof maplibregl === 'undefined' || !settings) {
        unavailable = true;
        fallback(slot);
        return false;
      }
      try {
        if (!map) await build(slot);
        else if (host.parentElement !== slot) slot.replaceChildren(host);
        map.resize();
        await styleReady;
      } catch (err) {
        console.warn('map unavailable:', err);
        unavailable = true;
        fallback(slot);
        return false;
      }
      if (call !== calls) return true; // a later screen has taken the map over
      apply(view, { frame: true, animate: false });
      return true;
    },

    // Redraws without moving the camera, unless asked to.
    update(view, options) {
      if (!map || unavailable || !host.isConnected) return;
      styleReady.then(() => apply(view, options || {}));
    },

    centerOn(position, zoom) {
      if (map && !unavailable) map.easeTo({ center: [position.lng, position.lat], zoom: zoom || Math.max(map.getZoom(), 16), duration: 500 });
    },

    // Signing out: nothing about where the last person was looking stays on
    // the screen or on this device.
    forget() {
      rememberView = false;
      try {
        localStorage.removeItem(VIEW_KEY);
      } catch {
        /* nothing was kept */
      }
      if (!map || unavailable) return;
      styleReady.then(() => {
        if (rememberView) return; // a screen is already showing the map again
        apply({}, {});
        map.jumpTo({ center: [settings.start.lng, settings.start.lat], zoom: settings.start.zoom });
      });
    },

    get available() {
      return !unavailable;
    },

    // For tests and troubleshooting.
    info() {
      if (!map) return { created: false, unavailable, imagery, imageryFailed };
      const center = map.getCenter();
      return { created: true, unavailable, imagery, imageryFailed, tilesOk, tileErrors, zoom: map.getZoom(), center: { lat: center.lat, lng: center.lng } };
    },

    // Where a position is on screen, in page coordinates.
    project(position) {
      const point = map.project([position.lng, position.lat]);
      const box = host.getBoundingClientRect();
      return { x: box.left + point.x, y: box.top + point.y };
    },
  };
})();
