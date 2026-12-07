'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const store = require('./store');
const vehicles = require('./vehicles');
const mailer = require('./mailer');
const { createApi, DEFAULT_MAP } = require('./api');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

// Opt-in only, and never in production: echo the login code back to the
// browser so the app can be tried without an email service.
const SHOW_LOGIN_CODES =
  process.env.DEV_SHOW_LOGIN_CODES === '1' && process.env.NODE_ENV !== 'production';

// Where the map's imagery comes from: the defaults in api.js, unless the
// environment says otherwise. MAP_START is "lat,lng,zoom".
function mapStart(value) {
  const [lat, lng, zoom] = String(value || '').split(',').map(Number);
  return [lat, lng, zoom].every(Number.isFinite) ? { lat, lng, zoom } : null;
}

// A source of imagery is a URL, or "off" to do without that source.
function mapSource(value, fallback) {
  if (!value) return fallback;
  return /^(off|none)$/i.test(value.trim()) ? '' : value.trim();
}

const MAP = {
  styleUrl: mapSource(process.env.MAP_STYLE_URL, DEFAULT_MAP.styleUrl),
  tileUrl: mapSource(process.env.MAP_TILE_URL, DEFAULT_MAP.tileUrl),
  tileAttribution: process.env.MAP_ATTRIBUTION || DEFAULT_MAP.tileAttribution,
  tileMaxZoom: Number(process.env.MAP_TILE_MAX_ZOOM) || DEFAULT_MAP.tileMaxZoom,
  start: mapStart(process.env.MAP_START) || DEFAULT_MAP.start,
};

const api = createApi(store, {
  sendLoginCode: (email, code) => mailer.sendLoginCode(email, code),
  showLoginCodes: SHOW_LOGIN_CODES,
  map: MAP,
});

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

function sendJson(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 16 * 1024) {
        reject(fail(413, 'body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      let parsed = {};
      try {
        if (chunks.length) parsed = JSON.parse(Buffer.concat(chunks));
      } catch {
        return reject(fail(400, 'invalid JSON'));
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return reject(fail(400, 'request body must be a JSON object'));
      }
      resolve(parsed);
    });
    req.on('error', reject);
  });
}

function bearerToken(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

// Live updates, as Server-Sent Events. This is the one endpoint that is about
// the connection itself, so it lives here rather than in api.js.
function openStream(req, res, url) {
  const user = store.redeemStreamTicket(url.searchParams.get('ticket'));
  if (!user) throw fail(401, 'stream ticket is invalid or expired');
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
  });
  res.write('retry: 5000\n\n');
  const onChange = (neighborhood) => {
    if (neighborhood === user.neighborhood) res.write('event: update\ndata: {}\n\n');
  };
  store.bus.on('change', onChange);
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 25 * 1000);
  req.on('close', () => {
    clearInterval(heartbeat);
    store.bus.off('change', onChange);
  });
}

async function handleApi(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/api/stream') return openStream(req, res, url);

  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  const result = await api({
    method: req.method,
    path: url.pathname,
    query: url.searchParams,
    body: hasBody ? await readBody(req) : {},
    token: bearerToken(req),
  });
  sendJson(res, result.status, result.body);
}

function serveStatic(req, res, url) {
  let filePath = url.pathname === '/' ? '/index.html' : url.pathname;
  filePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
  const absolute = path.join(PUBLIC_DIR, filePath);
  if (!absolute.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('forbidden');
  }
  fs.readFile(absolute, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('not found');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(absolute)] || 'application/octet-stream',
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      serveStatic(req, res, url);
    }
  } catch (err) {
    if (!err.status) console.error(err);
    sendJson(res, err.status || 500, { error: err.status ? err.message : 'something went wrong' });
  }
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`SpotSwap listening on http://localhost:${PORT}`);
    console.log(`Grace period: ${store.config.gracePeriodMinutes} min · sizing margin: ${vehicles.SPOT_MARGIN_M} m`);
    if (SHOW_LOGIN_CODES) console.log('DEV: login codes are shown in the browser (DEV_SHOW_LOGIN_CODES=1)');
  });
}

module.exports = { server };
