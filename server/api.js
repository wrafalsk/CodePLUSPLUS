'use strict';

// The JSON API, as a function from a request description to a response
// description. It knows nothing about HTTP sockets: server/server.js feeds it
// real requests, and the standalone demo feeds it intercepted fetch() calls,
// so both behave identically.
//
// Pure JS: no Node APIs.

const vehicles = require('./vehicles');
const geo = require('./geo');

function fail(status, message, code) {
  return Object.assign(new Error(message), { status, code });
}

// Where the map's imagery comes from, unless configured otherwise. The
// browser fetches it straight from the provider, so the provider sees which
// areas are looked at and from which IP address; it is told nothing else.
//
// Both defaults draw OpenStreetMap's map data, from two different hosts:
//
// - styleUrl, tried first, is OpenFreeMap's vector map. It needs no key and no
//   account, and it answers any page — including one opened from a file.
// - tileUrl, the fallback, is image tiles from OpenStreetMap's own server. That
//   server only answers pages that say which website they are on, so the app
//   uses it from a web address and never from a file (see public/spotmap.js).
//   It is also not meant for an app with real traffic.
const DEFAULT_MAP = {
  styleUrl: 'https://tiles.openfreemap.org/styles/liberty', // a MapLibre vector style
  tileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileAttribution:
    '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>',
  tileMaxZoom: 19,
  // Where the map opens for someone with no pin who hasn't shared their
  // location: the whole world, rather than assuming a city.
  start: { lat: 20, lng: 0, zoom: 1.2 },
};

// options.sendLoginCode(email, code): delivers a sign-in code.
// options.showLoginCodes: also hand the code to the browser (development and
// the standalone demo only).
// options.map: where the map imagery comes from and where it opens.
function createApi(core, options) {
  function requireUser(token) {
    const user = core.getUserByToken(token);
    if (!user) throw fail(401, 'sign in required');
    return user;
  }

  // request: { method, path, query: URLSearchParams, body: object, token }
  async function route({ method, path, query, body, token }) {
    const name = `${method} ${path}`;
    const ok = (payload, status) => ({ status: status || 200, body: payload });

    if (name === 'GET /api/config') {
      const c = core.config;
      return ok({
        gracePeriodMinutes: c.gracePeriodMinutes,
        spotMarginM: vehicles.SPOT_MARGIN_M,
        sizeClasses: vehicles.SIZE_CLASSES,
        map: options.map,
        metersPerBlock: geo.METERS_PER_BLOCK,
        etaMetersPerMinute: c.etaMetersPerMinute,
        defaultRadiusBlocks: c.defaultRadiusBlocks,
        maxRadiusBlocks: c.maxRadiusBlocks,
        horizonBlocks: c.horizonBlocks,
        maxArriveMinutes: c.maxArriveMinutes,
        leadMinutesOptions: c.leadMinutesOptions,
        maxWaitMinutes: c.maxWaitMinutes,
      });
    }

    // ---------- public reference data ----------

    if (name === 'GET /api/vehicles') return ok({ vehicles: vehicles.listVehicles() });

    if (name === 'GET /api/vehicles/lookup') {
      return ok({ match: vehicles.lookupVehicle(query.get('make'), query.get('model')) });
    }

    // ---------- passwordless sign-in ----------

    if (name === 'POST /api/auth/request') {
      const { email, code } = core.requestLoginCode(body.email);
      await options.sendLoginCode(email, code);
      return ok(Object.assign({ ok: true }, options.showLoginCodes ? { devCode: code } : {}));
    }

    if (name === 'POST /api/auth/verify') {
      const result = core.verifyLoginCode(body.email, body.code);
      return ok({ token: result.token, user: core.selfView(result.user) });
    }

    if (name === 'POST /api/auth/logout') {
      core.revokeSession(token);
      return ok({ ok: true });
    }

    // ---------- account ----------

    if (name === 'GET /api/me') return ok({ user: core.selfView(requireUser(token)) });

    if (name === 'PUT /api/me') {
      return ok({ user: core.selfView(core.updateProfile(requireUser(token), body)) });
    }

    if (name === 'PUT /api/me/area') {
      return ok({ user: core.selfView(core.updateArea(requireUser(token), body)) });
    }

    if (name === 'PUT /api/me/pro') {
      return ok({ user: core.selfView(core.setPro(requireUser(token), body.pro)) });
    }

    if (name === 'DELETE /api/me') {
      core.deleteAccount(requireUser(token));
      return ok({ ok: true });
    }

    if (name === 'POST /api/notice/dismiss') {
      core.dismissNotice(requireUser(token), body.id);
      return ok({ ok: true });
    }

    // ---------- everything the app screen shows ----------

    if (name === 'GET /api/state') return ok(core.stateFor(requireUser(token)));

    if (name === 'POST /api/stream-ticket') {
      return ok({ ticket: core.createStreamTicket(requireUser(token)) });
    }

    // ---------- leaving a spot ----------

    if (name === 'POST /api/spots') {
      const user = requireUser(token);
      return ok({ spot: core.spotView(core.createAnnouncement(user, body), user) }, 201);
    }

    const action = path.match(/^\/api\/spots\/([\w-]+)\/(claim|complete|lost|cancel)$/);
    if (method === 'POST' && action) {
      const user = requireUser(token);
      const [, spotId, verb] = action;
      if (verb === 'claim') return ok({ spot: core.spotView(core.claimAnnouncement(user, spotId), user) });
      if (verb === 'complete') return ok(core.completeSwap(user, spotId));
      if (verb === 'lost') return ok(core.reportLost(user, spotId, body.reason));
      return ok(core.cancelAnnouncement(user, spotId));
    }

    // ---------- looking for a spot ----------

    if (name === 'POST /api/requests') {
      return ok({ request: core.requestView(core.createRequest(requireUser(token), body)) }, 201);
    }

    if (name === 'POST /api/requests/cancel') return ok(core.cancelRequest(requireUser(token)));

    // A device in "always" location mode reporting how far away it now is.
    if (name === 'PUT /api/requests/eta') {
      return ok({ request: core.requestView(core.updateRequestEta(requireUser(token), body)) });
    }

    throw fail(404, 'not found');
  }

  // Expected failures (bad input, not signed in, too late...) become error
  // responses. Anything else is a bug and is left to the caller to report.
  return async function handle(request) {
    try {
      return await route(request);
    } catch (err) {
      if (!err.status) throw err;
      return { status: err.status, body: Object.assign({ error: err.message }, err.code ? { code: err.code } : {}) };
    }
  };
}

module.exports = { createApi, DEFAULT_MAP };
