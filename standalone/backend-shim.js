// In-browser stand-in for server/server.js + server/store.js, used only by the
// standalone demo. It answers the app's /api/ requests from localStorage so
// the real UI (public/app.js) runs unchanged from a single file, with no
// server. Sizing comes from the real server/vehicles.js, inlined as
// window.SpotVehicles.
//
// Demo shortcuts that the real server does NOT take: accounts and codes sit in
// plain localStorage, and the sign-in code is handed straight to the page
// because a file can't send email.
(function () {
  'use strict';

  const V = window.SpotVehicles;
  const DB_KEY = 'spotswap.demo.db';
  const GRACE_KEY = 'spotswap.demo.grace';
  const SCHEDULED_TTL_MINUTES = 240;

  // Each tab keeps its own session, so each tab can be a different neighbor,
  // while the "server" data below is shared by every tab.
  window.SPOTSWAP_SESSION_STORAGE = window.sessionStorage;

  // ---------- change notifications (replaces the SSE stream) ----------

  const listeners = new Set();
  const fire = () => listeners.forEach((fn) => fn());
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel('spotswap-demo') : null;
  if (channel) channel.onmessage = fire;
  window.addEventListener('storage', (e) => {
    if (e.key === DB_KEY) fire();
  });
  function notify() {
    if (channel) channel.postMessage('change');
    fire();
  }

  // ---------- storage ----------

  const uid = () => Math.random().toString(36).slice(2, 12);

  function save(db) {
    localStorage.setItem(DB_KEY, JSON.stringify(db));
  }

  function load() {
    let db = null;
    try {
      db = JSON.parse(localStorage.getItem(DB_KEY));
    } catch {
      /* start fresh */
    }
    if (!db || !db.users) db = { users: {}, sessions: {}, codes: {}, spots: [] };
    const now = Date.now();
    const live = db.spots.filter((s) => s.expiresAt > now); // TTL sweep on read
    if (live.length !== db.spots.length) {
      db.spots = live;
      save(db);
    }
    return db;
  }

  function graceMinutes() {
    const n = Number(localStorage.getItem(GRACE_KEY));
    return n >= 1 && n <= 60 ? n : 15;
  }

  function fail(status, message, code) {
    return Object.assign(new Error(message), { status, code });
  }

  function normalizeEmail(email) {
    const value = String(email || '').trim().toLowerCase();
    if (value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      throw fail(400, 'enter a valid email address');
    }
    return value;
  }

  function normalizeNeighborhood(n) {
    return String(n || '').toLowerCase().trim().replace(/\s+/g, '-').slice(0, 60);
  }

  const profileComplete = (u) => !!(u.name && u.neighborhood && u.vehicle);

  function selfView(u) {
    return { id: u.id, email: u.email, name: u.name, neighborhood: u.neighborhood, vehicle: u.vehicle, profileComplete: profileComplete(u) };
  }

  function spotView(s, viewer) {
    const mine = s.userId === viewer.id;
    const fit = mine || !viewer.vehicle ? null : V.fitFor(s.vehicleLengthM, viewer.vehicle.lengthM);
    return {
      id: s.id, car: s.car, sizeClass: s.sizeClass, vehicleLengthM: s.vehicleLengthM,
      ownerName: s.ownerName, locationText: s.locationText, mode: s.mode,
      leavingAt: s.leavingAt, expiresAt: s.expiresAt, status: s.status, claimerName: s.claimerName,
      isMine: mine, claimedByMe: s.claimedBy === viewer.id,
      fit: fit ? fit.fit : null, extraM: fit ? fit.extraM : null,
    };
  }

  function releaseUserState(db, userId) {
    db.spots = db.spots.filter((s) => s.userId !== userId);
    for (const s of db.spots) {
      if (s.claimedBy === userId) {
        s.claimedBy = null;
        s.claimerName = null;
        s.status = 'open';
      }
    }
  }

  function buildSpot(owner, { mode, leavingAt, locationText }) {
    const now = Date.now();
    const grace = graceMinutes() * 60000;
    let leaving, expires;
    if (mode === 'warming') {
      leaving = now + grace;
      expires = leaving;
    } else {
      leaving = Number(leavingAt);
      if (!Number.isFinite(leaving) || leaving <= now) throw fail(400, 'leavingAt must be a future timestamp');
      if (leaving - now > SCHEDULED_TTL_MINUTES * 60000) throw fail(400, `leavingAt must be within ${SCHEDULED_TTL_MINUTES} minutes`);
      expires = leaving + grace;
    }
    return {
      id: uid(), userId: owner.id, bot: !!owner.bot, neighborhood: owner.neighborhood,
      car: owner.vehicle.label, vehicleLengthM: owner.vehicle.lengthM, sizeClass: owner.vehicle.sizeClass,
      ownerName: owner.name, locationText: String(locationText || '').slice(0, 100),
      mode: mode === 'warming' ? 'warming' : 'scheduled',
      leavingAt: leaving, expiresAt: expires, createdAt: now,
      claimedBy: null, claimerName: null, status: 'open',
    };
  }

  // ---------- the API ----------

  function handle(method, path, query, body, token) {
    const db = load();
    const route = `${method} ${path}`;
    const me = db.users[db.sessions[token]] || null;
    const requireUser = () => {
      if (!me) throw fail(401, 'sign in required');
      return me;
    };
    const requireProfile = () => {
      if (!profileComplete(requireUser())) throw fail(409, 'finish setting up your profile first', 'PROFILE_INCOMPLETE');
      return me;
    };

    if (route === 'GET /api/config') {
      return { gracePeriodMinutes: graceMinutes(), spotMarginM: V.SPOT_MARGIN_M, sizeClasses: V.SIZE_CLASSES };
    }
    if (route === 'GET /api/vehicles') return { vehicles: V.listVehicles() };
    if (route === 'GET /api/vehicles/lookup') {
      return { match: V.lookupVehicle(query.get('make'), query.get('model')) };
    }

    if (route === 'POST /api/auth/request') {
      const email = normalizeEmail(body.email);
      const code = String(Math.floor(Math.random() * 1000000)).padStart(6, '0');
      db.codes[email] = { code, expiresAt: Date.now() + 10 * 60000 };
      save(db);
      return { ok: true, devCode: code };
    }

    if (route === 'POST /api/auth/verify') {
      const email = normalizeEmail(body.email);
      const entry = db.codes[email];
      if (!entry || entry.expiresAt <= Date.now() || entry.code !== String(body.code || '').trim()) {
        throw fail(401, 'that code is incorrect or has expired');
      }
      delete db.codes[email];
      let user = Object.values(db.users).find((u) => u.email === email);
      if (!user) {
        user = { id: uid(), email, name: '', neighborhood: '', vehicle: null };
        db.users[user.id] = user;
      }
      const newToken = uid() + uid();
      db.sessions[newToken] = user.id;
      save(db);
      return { token: newToken, user: selfView(user) };
    }

    if (route === 'POST /api/auth/logout') {
      delete db.sessions[token];
      save(db);
      return { ok: true };
    }

    if (route === 'GET /api/me') return { user: selfView(requireUser()) };

    if (route === 'PUT /api/me') {
      requireUser();
      const name = String(body.name || '').trim().slice(0, 40);
      const neighborhood = normalizeNeighborhood(body.neighborhood);
      if (!name) throw fail(400, 'display name is required');
      if (!neighborhood) throw fail(400, 'neighborhood is required');
      const vehicle = V.resolveVehicle(body.vehicle || {});
      releaseUserState(db, me.id);
      Object.assign(me, { name, neighborhood, vehicle });
      save(db);
      notify();
      return { user: selfView(me) };
    }

    if (route === 'DELETE /api/me') {
      requireUser();
      releaseUserState(db, me.id);
      for (const [key, userId] of Object.entries(db.sessions)) {
        if (userId === me.id) delete db.sessions[key];
      }
      delete db.users[me.id];
      save(db);
      notify();
      return { ok: true };
    }

    if (route === 'POST /api/stream-ticket') {
      requireUser();
      return { ticket: 'demo' };
    }

    if (route === 'GET /api/spots') {
      requireUser();
      const spots = db.spots
        .filter((s) => s.neighborhood === me.neighborhood)
        .sort((a, b) => a.leavingAt - b.leavingAt)
        .map((s) => spotView(s, me));
      return { neighborhood: me.neighborhood, spots };
    }

    if (route === 'POST /api/spots') {
      requireProfile();
      const spot = buildSpot(me, body);
      db.spots = db.spots.filter((s) => s.userId !== me.id); // one active per user
      db.spots.push(spot);
      save(db);
      notify();
      return { status: 201, spot: spotView(spot, me) };
    }

    const action = path.match(/^\/api\/spots\/([\w-]+)\/(claim|complete|cancel)$/);
    if (method === 'POST' && action) {
      requireUser();
      const [, spotId, verb] = action;
      const spot = db.spots.find((s) => s.id === spotId);

      if (verb === 'claim') {
        requireProfile();
        if (!spot || spot.neighborhood !== me.neighborhood) throw fail(404, 'announcement not found');
        if (spot.userId === me.id) throw fail(400, "you can't claim your own spot");
        if (spot.claimedBy && spot.claimedBy !== me.id) throw fail(409, 'spot already claimed');
        if (V.fitFor(spot.vehicleLengthM, me.vehicle.lengthM).fit === 'too-big') {
          throw fail(409, `this spot is too small for your ${me.vehicle.make} ${me.vehicle.model}`, 'TOO_SMALL');
        }
        spot.claimedBy = me.id;
        spot.claimerName = me.name;
        spot.status = 'claimed';
        save(db);
        notify();
        if (spot.bot) scheduleBotDeparture(spot.id);
        return { spot: spotView(spot, me) };
      }

      if (spot && spot.userId !== me.id) throw fail(403, 'only the announcer can do that');
      if (!spot && verb === 'complete') throw fail(404, 'announcement not found');
      db.spots = db.spots.filter((s) => s.id !== spotId);
      save(db);
      notify();
      return { ok: true };
    }

    throw fail(404, 'not found');
  }

  // A demo neighbor "pulls out" a few seconds after you claim their spot.
  function scheduleBotDeparture(spotId) {
    setTimeout(() => {
      const db = load();
      if (!db.spots.some((s) => s.id === spotId)) return;
      db.spots = db.spots.filter((s) => s.id !== spotId);
      save(db);
      notify();
      if (typeof window.toast === 'function') window.toast('The demo neighbor pulled out — the spot is yours! 🎉');
    }, 6000);
  }

  // ---------- wire it in place of the network ----------

  const realFetch = window.fetch ? window.fetch.bind(window) : null;
  window.fetch = async function (input, init = {}) {
    const url = new URL(typeof input === 'string' ? input : input.url, 'http://demo.local');
    if (!url.pathname.startsWith('/api/')) return realFetch(input, init);

    const auth = (init.headers && init.headers.Authorization) || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    let status = 200;
    let payload;
    try {
      const body = init.body ? JSON.parse(init.body) : {};
      payload = handle((init.method || 'GET').toUpperCase(), url.pathname, url.searchParams, body, token);
      if (payload.status) {
        status = payload.status;
        delete payload.status;
      }
    } catch (err) {
      status = err.status || 500;
      payload = { error: err.message, ...(err.code ? { code: err.code } : {}) };
    }
    return new Response(JSON.stringify(payload), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  window.EventSource = function DemoEventSource() {
    const handlers = new Set();
    const onChange = () => handlers.forEach((fn) => fn({ data: '{}' }));
    listeners.add(onChange);
    this.addEventListener = (type, fn) => {
      if (type === 'update') handlers.add(fn);
    };
    this.close = () => listeners.delete(onChange);
    this.onerror = null;
  };

  // ---------- extras for the demo controls ----------

  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  const NAMES = ['Carlos', 'Maya', 'Hank', 'Wendy', 'Pat', 'Carol', 'Dev', 'Noor'];
  const COLORS = ['Silver', 'Red', 'White', 'Green', 'Black', 'Grey', 'Blue'];
  const LOCATIONS = [
    'Elm St between 3rd & 4th', 'Oak Ave near the bakery', 'Maple & 7th, by the hydrant',
    '2nd St across from the park', 'Pine St mid-block',
  ];

  window.SpotSwapDemo = {
    graceMinutes,
    setGraceMinutes(minutes) {
      const n = Math.min(60, Math.max(1, Math.round(Number(minutes)) || 15));
      localStorage.setItem(GRACE_KEY, String(n));
      return n;
    },
    // Adds an announcement from a made-up neighbor with a random catalog
    // vehicle, in the signed-in user's neighborhood.
    addNeighbor() {
      const db = load();
      const me = db.users[db.sessions[sessionStorage.getItem('spotswap.token')]];
      if (!me || !profileComplete(me)) return null;
      const model = pick(V.listVehicles());
      const bot = {
        id: `bot-${uid()}`, bot: true, name: pick(NAMES), neighborhood: me.neighborhood,
        vehicle: V.resolveVehicle({ make: model.make, model: model.model, color: pick(COLORS) }),
      };
      const warming = Math.random() < 0.6;
      const spot = buildSpot(bot, {
        mode: warming ? 'warming' : 'scheduled',
        leavingAt: Date.now() + (5 + Math.floor(Math.random() * 25)) * 60000,
        locationText: pick(LOCATIONS),
      });
      db.spots.push(spot);
      save(db);
      notify();
      return { name: bot.name, car: bot.vehicle.label, fit: V.fitFor(spot.vehicleLengthM, me.vehicle.lengthM).fit };
    },
    reset() {
      localStorage.removeItem(DB_KEY);
      localStorage.removeItem(GRACE_KEY);
      sessionStorage.clear();
    },
  };
})();
