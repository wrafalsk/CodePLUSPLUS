'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const store = require('./store');
const vehicles = require('./vehicles');
const mailer = require('./mailer');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

// Opt-in only, and never in production: echo the login code back to the
// browser so the app can be tried without an email service.
const SHOW_LOGIN_CODES =
  process.env.DEV_SHOW_LOGIN_CODES === '1' && process.env.NODE_ENV !== 'production';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function fail(status, message, code) {
  return Object.assign(new Error(message), { status, code });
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

function requireUser(req) {
  const user = store.getUserByToken(bearerToken(req));
  if (!user) throw fail(401, 'sign in required');
  return user;
}

// What a user sees about themselves. The email never appears anywhere else.
function selfView(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    neighborhood: user.neighborhood,
    vehicle: user.vehicle,
    profileComplete: store.isProfileComplete(user),
  };
}

// What neighbors see about a spot, plus how it fits the viewer's own vehicle.
function spotView(a, viewer) {
  const mine = a.userId === viewer.id;
  const fit = mine ? null : store.fitForUser(a, viewer);
  return {
    id: a.id,
    car: a.car,
    sizeClass: a.sizeClass,
    vehicleLengthM: a.vehicleLengthM,
    ownerName: a.ownerName,
    locationText: a.locationText,
    mode: a.mode,
    leavingAt: a.leavingAt,
    expiresAt: a.expiresAt,
    status: a.status,
    claimerName: a.claimerName,
    isMine: mine,
    claimedByMe: a.claimedBy === viewer.id,
    fit: fit ? fit.fit : null,
    extraM: fit ? fit.extraM : null,
  };
}

async function handleApi(req, res, url) {
  const route = `${req.method} ${url.pathname}`;

  if (route === 'GET /api/config') {
    return sendJson(res, 200, {
      gracePeriodMinutes: store.GRACE_PERIOD_MINUTES,
      spotMarginM: vehicles.SPOT_MARGIN_M,
      sizeClasses: vehicles.SIZE_CLASSES,
    });
  }

  // ---------- vehicle catalog (public reference data) ----------

  if (route === 'GET /api/vehicles') {
    return sendJson(res, 200, { vehicles: vehicles.listVehicles() });
  }

  if (route === 'GET /api/vehicles/lookup') {
    const match = vehicles.lookupVehicle(url.searchParams.get('make'), url.searchParams.get('model'));
    return sendJson(res, 200, { match });
  }

  // ---------- passwordless sign-in ----------

  if (route === 'POST /api/auth/request') {
    const body = await readBody(req);
    const { email, code } = store.requestLoginCode(body.email);
    await mailer.sendLoginCode(email, code);
    return sendJson(res, 200, { ok: true, ...(SHOW_LOGIN_CODES ? { devCode: code } : {}) });
  }

  if (route === 'POST /api/auth/verify') {
    const body = await readBody(req);
    const { token, user } = store.verifyLoginCode(body.email, body.code);
    return sendJson(res, 200, { token, user: selfView(user) });
  }

  if (route === 'POST /api/auth/logout') {
    store.revokeSession(bearerToken(req));
    return sendJson(res, 200, { ok: true });
  }

  // ---------- account ----------

  if (route === 'GET /api/me') {
    return sendJson(res, 200, { user: selfView(requireUser(req)) });
  }

  if (route === 'PUT /api/me') {
    const user = requireUser(req);
    store.updateProfile(user, await readBody(req));
    return sendJson(res, 200, { user: selfView(user) });
  }

  if (route === 'DELETE /api/me') {
    store.deleteAccount(requireUser(req));
    return sendJson(res, 200, { ok: true });
  }

  // ---------- live updates ----------

  if (route === 'POST /api/stream-ticket') {
    return sendJson(res, 200, { ticket: store.createStreamTicket(requireUser(req)) });
  }

  if (route === 'GET /api/stream') {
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
    return;
  }

  // ---------- spots ----------

  if (route === 'GET /api/spots') {
    const user = requireUser(req);
    const spots = store.listAnnouncements(user.neighborhood).map((a) => spotView(a, user));
    return sendJson(res, 200, { neighborhood: user.neighborhood, spots });
  }

  if (route === 'POST /api/spots') {
    const user = requireUser(req);
    const ann = store.createAnnouncement(user, await readBody(req));
    return sendJson(res, 201, { spot: spotView(ann, user) });
  }

  const action = url.pathname.match(/^\/api\/spots\/([\w-]+)\/(claim|complete|cancel)$/);
  if (req.method === 'POST' && action) {
    const user = requireUser(req);
    const [, spotId, verb] = action;
    if (verb === 'claim') {
      return sendJson(res, 200, { spot: spotView(store.claimAnnouncement(spotId, user), user) });
    }
    if (verb === 'complete') {
      store.completeAnnouncement(spotId, user.id);
      return sendJson(res, 200, { ok: true });
    }
    store.cancelAnnouncement(spotId, user.id);
    return sendJson(res, 200, { ok: true });
  }

  return sendJson(res, 404, { error: 'not found' });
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
    const status = err.status || 500;
    sendJson(res, status, {
      error: err.status ? err.message : 'something went wrong',
      ...(err.code ? { code: err.code } : {}),
    });
  }
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`SpotSwap listening on http://localhost:${PORT}`);
    console.log(`Grace period: ${store.GRACE_PERIOD_MINUTES} min · sizing margin: ${vehicles.SPOT_MARGIN_M} m`);
    if (SHOW_LOGIN_CODES) console.log('DEV: login codes are shown in the browser (DEV_SHOW_LOGIN_CODES=1)');
  });
}

module.exports = { server };
