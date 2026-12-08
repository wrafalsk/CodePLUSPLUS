'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const zlib = require('zlib');
const store = require('./store');
const vehicles = require('./vehicles');
const mailer = require('./mailer');
const sms = require('./sms');
const { createApi, DEFAULT_MAP } = require('./api');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const PRODUCTION = process.env.NODE_ENV === 'production';

// Opt-in only, and never in production: echo the login code back to the
// browser so the app can be tried without an email service.
const SHOW_LOGIN_CODES = process.env.DEV_SHOW_LOGIN_CODES === '1' && !PRODUCTION;

// How many proxies stand between the internet and this process. It decides
// whose word is taken for the visitor's address and for whether they arrived
// over HTTPS. Hosting platforms put one in front — it is what provides HTTPS —
// so on the ones recognized here it defaults to 1; anywhere else it is 0
// unless TRUST_PROXY says otherwise.
const ON_A_PLATFORM = !!(process.env.FLY_APP_NAME || process.env.RAILWAY_PROJECT_ID || process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RENDER);
const TRUST_PROXY = process.env.TRUST_PROXY === undefined
  ? (ON_A_PLATFORM ? 1 : 0)
  : Math.max(0, Math.floor(Number(process.env.TRUST_PROXY) || 0));

// Whoever runs this service. Shown on the terms, privacy and account-deletion
// pages, and to anyone whose account is suspended.
const OPERATOR = {
  name: (process.env.OPERATOR_NAME || '').trim(),
  supportEmail: (process.env.SUPPORT_EMAIL || '').trim(),
};

// The operator's key to the admin routes (reports, suspensions). With none
// set, those routes do not exist.
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
if (ADMIN_TOKEN && ADMIN_TOKEN.length < 32) throw new Error('ADMIN_TOKEN must be at least 32 characters');
const digest = (value) => crypto.createHash('sha256').update(String(value)).digest();
const isAdmin = (token) => !!ADMIN_TOKEN && !!token && crypto.timingSafeEqual(digest(token), digest(ADMIN_TOKEN));

// The Android app that is allowed to show this site without a browser bar.
const ANDROID = {
  packageName: (process.env.ANDROID_PACKAGE_NAME || '').trim(),
  fingerprints: (process.env.ANDROID_SHA256_FINGERPRINTS || '').split(',').map((s) => s.trim()).filter(Boolean),
};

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
  sendLoginCode: (kind, to, code) => (kind === 'phone' ? sms.sendLoginCode(to, code) : mailer.sendLoginCode(to, code)),
  showLoginCodes: SHOW_LOGIN_CODES,
  map: MAP,
  operator: OPERATOR,
  isAdmin,
  reportError: (err) => console.error('could not deliver a sign-in code:', err.message),
});

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

// ---------- who is asking ----------

function clientAddress(req) {
  if (TRUST_PROXY > 0) {
    // Each proxy appends the address it heard from, so the visitor is that
    // many entries from the end. Anything further left was typed by them.
    const hops = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    const address = hops[hops.length - TRUST_PROXY];
    if (address) return address;
  }
  return req.socket.remoteAddress || 'unknown';
}

function arrivedOverHttps(req) {
  return TRUST_PROXY > 0 ? req.headers['x-forwarded-proto'] === 'https' : !!req.socket.encrypted;
}

// ---------- limits per network address ----------

// The rules in core.js limit what can be done to one email or number. These
// limit what one network address can do in total, which is what stops someone
// working through many emails or numbers — and, for text messages, running up
// a bill. 0 turns a limit off.
function limiter(max, windowMs) {
  const hits = new Map(); // address -> { count, resetAt }
  if (max > 0) {
    setInterval(() => {
      const now = Date.now();
      for (const [key, entry] of hits) if (entry.resetAt <= now) hits.delete(key);
    }, windowMs).unref();
  }
  // Returns 0 if allowed, or how many seconds to wait.
  return function check(key) {
    if (!(max > 0)) return 0;
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    return entry.count > max ? Math.ceil((entry.resetAt - now) / 1000) : 0;
  };
}

const envLimit = (name, fallback) => (process.env[name] === undefined ? fallback : Number(process.env[name]) || 0);
const MINUTES = 60 * 1000;
const limits = {
  codes: limiter(envLimit('RATE_LIMIT_CODES', 10), 15 * MINUTES), // asking for a sign-in code
  guesses: limiter(envLimit('RATE_LIMIT_GUESSES', 30), 15 * MINUTES), // entering one
  api: limiter(envLimit('RATE_LIMIT_API', 3000), 5 * MINUTES), // everything
};

// ---------- headers every response carries ----------

const origin = (url) => {
  try {
    return new URL(url.replace(/\{[^}]*\}/g, 'x')).origin;
  } catch {
    return '';
  }
};
const MAP_ORIGINS = [...new Set([origin(MAP.styleUrl), origin(MAP.tileUrl)].filter(Boolean))].join(' ');

// What a page from this site may load and from where. Scripts come only from
// this site, so text that someone typed can never run as code. The map is the
// exception to "only this site": its style, tiles and lettering come from
// whichever host serves them, as data and pictures.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'", // the map library positions things with inline styles
  `img-src 'self' data: blob: https: ${MAP_ORIGINS}`,
  `connect-src 'self' https: ${MAP_ORIGINS}`,
  "worker-src 'self' blob:", // the map library's worker
  'child-src blob:',
  "font-src 'self' data:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function baseHeaders(req) {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    // Map tile servers have to be told which site is asking; nothing more than that is sent.
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'geolocation=(self), camera=(), microphone=(), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  };
  if (arrivedOverHttps(req)) headers['Strict-Transport-Security'] = 'max-age=31536000';
  return headers;
}

function sendJson(req, res, status, body, extra) {
  res.writeHead(status, Object.assign(baseHeaders(req), {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  }, extra));
  res.end(JSON.stringify(body));
}

// ---------- the API ----------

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
const streams = new Set();

function openStream(req, res, url) {
  const user = store.redeemStreamTicket(url.searchParams.get('ticket'));
  if (!user) throw fail(401, 'stream ticket is invalid or expired');
  res.writeHead(200, Object.assign(baseHeaders(req), {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // ask any proxy in front to pass events on as they happen
  }));
  res.write('retry: 5000\n\n');
  const onChange = (neighborhood) => {
    if (neighborhood === user.neighborhood) res.write('event: update\ndata: {}\n\n');
  };
  store.bus.on('change', onChange);
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 25 * 1000);
  streams.add(res);
  req.on('close', () => {
    clearInterval(heartbeat);
    store.bus.off('change', onChange);
    streams.delete(res);
  });
}

async function handleApi(req, res, url) {
  const address = clientAddress(req);
  const wait =
    limits.api(address) ||
    (url.pathname === '/api/auth/request' && limits.codes(address)) ||
    (url.pathname === '/api/auth/verify' && limits.guesses(address));
  if (wait) {
    return sendJson(req, res, 429, { error: 'too many requests from this network — try again in a few minutes' }, { 'Retry-After': String(wait) });
  }

  if (req.method === 'GET' && url.pathname === '/api/stream') return openStream(req, res, url);

  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  const result = await api({
    method: req.method,
    path: url.pathname,
    query: url.searchParams,
    body: hasBody ? await readBody(req) : {},
    token: bearerToken(req),
  });
  if (hasBody) store.saveSoon();
  sendJson(req, res, result.status, result.body);
}

// ---------- the app's files ----------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
};
const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.json', '.webmanifest', '.svg', '.txt']);

// The terms, privacy and account-deletion pages have addresses that are easy
// to give to an app store.
const PAGES = {
  '/terms': '/legal/terms.html',
  '/privacy': '/legal/privacy.html',
  '/delete-account': '/legal/delete-account.html',
};

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Those pages name whoever runs the service, which is configuration.
function fillIn(html) {
  const values = {
    OPERATOR_NAME: OPERATOR.name || '[operator name not set]',
    SUPPORT_EMAIL: OPERATOR.supportEmail || '[support email not set]',
    TERMS_VERSION: store.config.termsVersion,
  };
  return html.replace(/\{\{(\w+)\}\}/g, (whole, key) => (key in values ? escapeHtml(values[key]) : whole));
}

// In production each file is read, filled in and compressed once. Otherwise
// it is read fresh every time, so edits show up on reload.
const assets = new Map();

function loadAsset(filePath) {
  if (PRODUCTION && assets.has(filePath)) return assets.get(filePath);
  const absolute = path.join(PUBLIC_DIR, filePath);
  if (!absolute.startsWith(PUBLIC_DIR + path.sep)) return null;
  let body;
  try {
    body = fs.readFileSync(absolute);
  } catch {
    return null;
  }
  const ext = path.extname(absolute);
  if (filePath.startsWith('/legal/') && ext === '.html') body = Buffer.from(fillIn(body.toString('utf8')));
  const compress = COMPRESSIBLE.has(ext) && body.length > 1024;
  const asset = {
    body,
    type: MIME[ext] || 'application/octet-stream',
    etag: `"${crypto.createHash('sha256').update(body).digest('base64url').slice(0, 22)}"`,
    br: compress && PRODUCTION ? zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } }) : null,
    gzip: compress ? zlib.gzipSync(body) : null,
    isDocument: ext === '.html',
    // The map library only changes when it is deliberately updated; everything
    // else is checked with the server each time, so a new version of the app
    // is picked up at once.
    cacheControl: filePath.startsWith('/vendor/') ? 'public, max-age=604800' : 'no-cache',
  };
  if (PRODUCTION) assets.set(filePath, asset);
  return asset;
}

function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, Object.assign(baseHeaders(req), { Allow: 'GET, HEAD', 'Content-Type': 'text/plain' }));
    return res.end('method not allowed');
  }
  let filePath = PAGES[url.pathname] || (url.pathname === '/' ? '/index.html' : url.pathname);
  filePath = path.posix.normalize(filePath);
  const asset = filePath.includes('\0') ? null : loadAsset(filePath);
  if (!asset) {
    res.writeHead(404, Object.assign(baseHeaders(req), { 'Content-Type': 'text/plain' }));
    return res.end('not found');
  }

  const headers = Object.assign(baseHeaders(req), {
    'Content-Type': asset.type,
    'Cache-Control': asset.cacheControl,
    ETag: asset.etag,
    Vary: 'Accept-Encoding',
  });
  if (asset.isDocument) headers['Content-Security-Policy'] = CONTENT_SECURITY_POLICY;
  if (req.headers['if-none-match'] === asset.etag) {
    res.writeHead(304, headers);
    return res.end();
  }

  const accepts = String(req.headers['accept-encoding'] || '');
  let body = asset.body;
  if (asset.br && /\bbr\b/.test(accepts)) {
    body = asset.br;
    headers['Content-Encoding'] = 'br';
  } else if (asset.gzip && /\bgzip\b/.test(accepts)) {
    body = asset.gzip;
    headers['Content-Encoding'] = 'gzip';
  }
  headers['Content-Length'] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

// Proof, for Android, that this site and the app belong together. Without it
// the app would show the site inside a browser frame, address bar and all.
function assetLinks() {
  if (!ANDROID.packageName || !ANDROID.fingerprints.length) return null;
  return [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: ANDROID.packageName,
      sha256_cert_fingerprints: ANDROID.fingerprints,
    },
  }];
}

// ---------- putting it together ----------

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    // For the host's "is it up?" checks. Says nothing about what is inside.
    if (url.pathname === '/healthz') return sendJson(req, res, 200, { ok: true });

    // A visitor who arrived over plain http is sent to https, where a proxy
    // in front provides it.
    if (PRODUCTION && TRUST_PROXY > 0 && req.headers['x-forwarded-proto'] === 'http') {
      res.writeHead(308, Object.assign(baseHeaders(req), { Location: `https://${req.headers.host}${req.url}` }));
      return res.end();
    }

    if (url.pathname === '/.well-known/assetlinks.json') {
      const links = assetLinks();
      return links
        ? sendJson(req, res, 200, links, { 'Cache-Control': 'public, max-age=3600' })
        : sendJson(req, res, 404, { error: 'not found' });
    }

    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      serveStatic(req, res, url);
    }
  } catch (err) {
    if (!err.status) console.error(err);
    if (res.headersSent) return res.end();
    sendJson(req, res, err.status || 500, { error: err.status ? err.message : 'something went wrong' });
  }
});

// The host is stopping or replacing this process: finish what is in flight,
// make sure everything is on disk, and go.
function shutDown(signal) {
  console.log(`${signal} received — shutting down`);
  for (const res of streams) res.end();
  const finish = () => {
    try {
      store.saveNow();
    } catch (err) {
      console.error('could not save on the way out:', err.message);
    }
    process.exit(0);
  };
  server.close(finish);
  if (server.closeIdleConnections) server.closeIdleConnections();
  setTimeout(finish, 5000).unref();
}

// Inside a container, a data file that sits on the same disk as everything
// else is on a disk that will not outlive the next deploy.
function dataIsOnTheContainersOwnDisk() {
  if (!store.dataFile || !(ON_A_PLATFORM || fs.existsSync('/.dockerenv'))) return false;
  try {
    return fs.statSync(path.dirname(path.resolve(store.dataFile))).dev === fs.statSync('/').dev;
  } catch {
    return false;
  }
}

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`SpotSwap listening on http://localhost:${PORT}`);
    console.log(`Grace period: ${store.config.gracePeriodMinutes} min · sizing margin: ${vehicles.SPOT_MARGIN_M} m`);
    console.log(store.dataFile
      ? `Data is kept in ${store.dataFile}`
      : 'Data is in memory only: accounts are lost when the server stops (set DATA_FILE to keep them)');
    console.log(`Sign in with a mobile number: ${sms.available() ? 'on' : 'off (set SMS_MODULE)'}`);
    if (ADMIN_TOKEN) console.log('Admin routes are on');
    if (store.config.reviewLogin) console.log(`A review account is on: ${store.config.reviewLogin} signs in with the fixed code in REVIEW_CODE`);
    if (SHOW_LOGIN_CODES) console.log('DEV: login codes are shown in the browser (DEV_SHOW_LOGIN_CODES=1)');
    if (dataIsOnTheContainersOwnDisk()) {
      console.warn(`WARNING: ${store.dataFile} is on the container's own disk, which is thrown away on every redeploy. Attach a persistent disk (volume) at ${path.dirname(path.resolve(store.dataFile))}.`);
    }
    if (PRODUCTION) {
      if (!process.env.MAILER_MODULE) console.warn('WARNING: MAILER_MODULE is not set, so nobody can sign in by email');
      if (!OPERATOR.name || !OPERATOR.supportEmail) console.warn('WARNING: OPERATOR_NAME and SUPPORT_EMAIL are not set; the terms and privacy pages will show placeholders');
      if (!ADMIN_TOKEN) console.warn('WARNING: ADMIN_TOKEN is not set, so reports cannot be read or acted on');
      if (!TRUST_PROXY) console.warn('WARNING: TRUST_PROXY is 0; behind a hosting platform it should usually be 1');
    }
  });
  process.on('SIGTERM', () => shutDown('SIGTERM'));
  process.on('SIGINT', () => shutDown('SIGINT'));
}

module.exports = { server, limiter };
