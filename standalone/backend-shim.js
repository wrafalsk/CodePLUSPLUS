// The standalone demo's stand-in for the server.
//
// It runs the real rules (server/core.js) and the real API (server/api.js) —
// both are inlined into the page as window.SpotSwapModules — against data kept
// in this browser's localStorage, and answers the app's fetch() calls with
// them. So the demo behaves exactly like the server version, minus the network.
//
// Demo shortcuts the real server does NOT take: sign-in codes are handed
// straight to the page (a file can't send email), and nothing is hashed,
// because the data never leaves this browser's own storage.
//
// It also plays the part of the neighbors: made-up drivers who announce spots
// and take yours, so that every screen can be reached by one person in one tab.
(function () {
  'use strict';

  const { core: coreModule, api: apiModule, vehicles, grid } = window.SpotSwapModules;

  const DB_KEY = 'spotswap.demo.v3';
  const GRACE_KEY = 'spotswap.demo.grace';
  const AUTOPLAY_KEY = 'spotswap.demo.autoplay';
  const TOKEN_KEY = 'spotswap.token';

  // Each tab keeps its own session, so each tab can be a different neighbor,
  // while the "server" data is shared by every tab.
  window.SPOTSWAP_SESSION_STORAGE = window.sessionStorage;

  // ---------- change notifications (in place of the live stream) ----------

  const listeners = new Set();
  const fire = () => listeners.forEach((fn) => fn());
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel('spotswap-demo') : null;
  if (channel) channel.onmessage = fire;
  window.addEventListener('storage', (e) => {
    if (e.key === DB_KEY) fire();
  });

  // ---------- the rules, on browser storage ----------

  const uid = () => Math.random().toString(36).slice(2, 12);

  function graceMinutes() {
    const n = Number(localStorage.getItem(GRACE_KEY));
    return n >= 1 && n <= 60 ? n : 15;
  }

  let changed = false;
  const core = coreModule.createCore(
    {
      now: () => Date.now(),
      randomId: uid,
      randomToken: () => uid() + uid() + uid(),
      randomCode: () => String(Math.floor(Math.random() * 1000000)).padStart(6, '0'),
      hash: (value) => String(value),
      safeEqual: (a, b) => a === b,
      log: () => {},
      onChange: () => { changed = true; },
    },
    { gracePeriodMinutes: graceMinutes(), loginCodeResendSeconds: 0, loginCodeMaxPerHour: 1000 }
  );

  const api = apiModule.createApi(core, { sendLoginCode: async () => {}, showLoginCodes: true });

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(DB_KEY));
      if (saved && saved.users && saved.requests) return saved;
    } catch {
      /* start fresh */
    }
    return coreModule.emptyState();
  }

  // Every piece of work runs the same way: load the shared data, act, save,
  // and tell every open tab if something changed. Work is queued so that two
  // calls from this tab can never overwrite each other.
  let queue = Promise.resolve();
  function transact(work, { alwaysSave = true } = {}) {
    const run = queue.then(async () => {
      core.state = load();
      changed = false;
      let result;
      try {
        result = await work();
        return result;
      } finally {
        if (alwaysSave || changed || result === true) localStorage.setItem(DB_KEY, JSON.stringify(core.state));
        if (changed) {
          if (channel) channel.postMessage('change');
          fire();
        }
      }
    });
    queue = run.catch(() => {});
    return run;
  }

  // ---------- in place of the network ----------

  const realFetch = window.fetch ? window.fetch.bind(window) : null;
  window.fetch = async function (input, init = {}) {
    const url = new URL(typeof input === 'string' ? input : input.url, 'http://demo.local');
    if (!url.pathname.startsWith('/api/')) return realFetch(input, init);

    const auth = (init.headers && init.headers.Authorization) || '';
    const method = (init.method || 'GET').toUpperCase();
    let result;
    try {
      result = await transact(() => api({
        method,
        path: url.pathname,
        query: url.searchParams,
        body: init.body ? JSON.parse(init.body) : {},
        token: auth.startsWith('Bearer ') ? auth.slice(7) : '',
      }), { alwaysSave: method !== 'GET' });
    } catch (err) {
      console.error(err);
      result = { status: 500, body: { error: 'something went wrong' } };
    }
    return new Response(JSON.stringify(result.body), {
      status: result.status,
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

  // The server sweeps on a timer; so does the demo.
  setInterval(() => transact(() => core.sweep(), { alwaysSave: false }), 3000);

  // ---------- the neighbors ----------

  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  const NAMES = ['Carlos', 'Maya', 'Hank', 'Wendy', 'Pat', 'Carol', 'Dev', 'Noor', 'Ines', 'Theo'];
  const COLORS = ['Silver', 'Red', 'White', 'Green', 'Black', 'Grey', 'Blue'];
  const NOTES = ['', '', '', 'by the hydrant', 'outside the bakery', 'under the big maple', 'near the bus stop'];
  const MINUTE = 60 * 1000;

  const autoplay = () => localStorage.getItem(AUTOPLAY_KEY) !== '0';
  const signedIn = () => core.getUserByToken(sessionStorage.getItem(TOKEN_KEY));
  const isBot = (userId) => !!(core.state.users[userId] && core.state.users[userId].bot);

  function addBot(model, near) {
    const bot = {
      id: `bot-${uid()}`,
      bot: true,
      email: '',
      name: pick(NAMES),
      neighborhood: near.neighborhood,
      vehicle: vehicles.resolveVehicle({ make: model.make, model: model.model, color: pick(COLORS) }),
      pin: near.pos,
      pinLabel: grid.labelFor(near.pos),
      radiusBlocks: 4,
      anyDistance: true,
      pro: true,
      kudos: Math.floor(Math.random() * 40),
      notice: null,
      createdAt: Date.now(),
    };
    core.state.users[bot.id] = bot;
    return bot;
  }

  // A street location `min` to `max` blocks' walk from `center`.
  function placeNear(center, min, max) {
    for (let tries = 0; tries < 40; tries++) {
      const distance = min + Math.random() * (max - min);
      const share = Math.random();
      const pos = grid.snapToStreet({
        x: center.x + (Math.random() < 0.5 ? -1 : 1) * distance * share,
        y: center.y + (Math.random() < 0.5 ? -1 : 1) * distance * (1 - share),
      });
      const actual = grid.blocksBetween(center, pos);
      if (actual >= min && actual <= max) return pos;
    }
    return grid.snapToStreet(center);
  }

  // A neighbor announces a spot. With `request`, it is one that request can
  // take: big enough, close enough, and leaving at the right time.
  function botAnnounces(me, request) {
    const catalog = vehicles.listVehicles();
    let model, pos, leavingAt;
    if (request) {
      model = pick(catalog.filter((v) => v.lengthM >= me.vehicle.lengthM));
      const reach = request.radiusBlocks === null ? 4 : Math.min(4, request.radiusBlocks);
      pos = placeNear(request.center, Math.min(1, reach), reach);
      leavingAt = Math.max(request.arriveAt, Date.now()) + 4 * MINUTE;
    } else {
      model = pick(catalog);
      pos = grid.snapToStreet({ x: Math.random() * grid.SIZE, y: Math.random() * grid.SIZE });
      leavingAt = Date.now() + (5 + Math.floor(Math.random() * 25)) * MINUTE;
    }
    const bot = addBot(model, { neighborhood: me.neighborhood, pos });
    // "Warming up" always means leaving one grace period from now. Use it when
    // that suits the request's arrival time; otherwise leave at a set time.
    let warming = Math.random() < 0.6;
    if (request) {
      const waitMinutes = (Date.now() + core.config.gracePeriodMinutes * MINUTE - Math.max(request.arriveAt, Date.now())) / MINUTE;
      warming = waitMinutes <= core.config.maxWaitMinutes - 1 && waitMinutes >= 1 - core.config.maxHoldMinutes;
    }
    const spot = core.createAnnouncement(bot, warming
      ? { mode: 'warming', pos, note: pick(NOTES) }
      : { mode: 'scheduled', leavingAt, pos, note: pick(NOTES) });
    return { bot, spot };
  }

  // A neighbor whose car fits takes the spot you announced.
  function botTakes(spot) {
    const fits = vehicles.listVehicles().filter((v) => v.lengthM <= spot.vehicleLengthM);
    const bot = addBot(pick(fits), { neighborhood: spot.neighborhood, pos: placeNear(spot.pos, 1, 3) });
    core.claimAnnouncement(bot, spot.id);
    return bot;
  }

  // Neighbors who are no longer part of anything are removed, and one who
  // lost a spot gives up rather than queue-jumping real people.
  // Returns true if it removed anything.
  function tidyBots() {
    let removed = false;
    for (const request of Object.values(core.state.requests)) {
      if (isBot(request.userId) && request.status !== 'matched') {
        core.cancelRequest(core.state.users[request.userId]);
        removed = true;
      }
    }
    const busy = new Set();
    for (const spot of Object.values(core.state.spots)) busy.add(spot.userId);
    for (const request of Object.values(core.state.requests)) busy.add(request.userId);
    for (const user of Object.values(core.state.users)) {
      if (user.bot && !busy.has(user.id)) {
        delete core.state.users[user.id];
        removed = true;
      }
    }
    return removed;
  }

  // "Autoplay": when you are waiting for something, a neighbor shows up a few
  // seconds later. Each tab only ever acts for its own signed-in person.
  const waiting = { request: null, spot: null };
  function watch(slot, key) {
    if (!waiting[slot] || waiting[slot].key !== key) waiting[slot] = { key, since: Date.now(), done: false };
    return waiting[slot];
  }

  setInterval(() => transact(() => {
    const tidied = tidyBots();
    const me = signedIn();
    if (!me || !core.isProfileComplete(me) || !autoplay()) return tidied;

    const request = Object.values(core.state.requests).find((r) => r.userId === me.id);
    const looking = watch('request', request ? `${request.id}:${request.status}:${request.spotId}` : 'none');
    if (request && request.status === 'searching' && !looking.done && Date.now() - looking.since > 4500) {
      looking.done = true;
      botAnnounces(me, request);
    }

    const spot = Object.values(core.state.spots).find((s) => s.userId === me.id);
    const offering = watch('spot', spot ? `${spot.id}:${spot.status}` : 'none');
    if (spot && spot.status === 'open' && !offering.done && Date.now() - offering.since > 5000) {
      offering.done = true;
      botTakes(spot);
    }
    return tidied; // true makes the tidy-up get saved even if nobody needs telling
  }, { alwaysSave: false }), 1000);

  // ---------- for the demo's own controls ----------

  window.SpotSwapDemo = {
    graceMinutes,
    setGraceMinutes(minutes) {
      const n = Math.min(60, Math.max(1, Math.round(Number(minutes)) || 15));
      localStorage.setItem(GRACE_KEY, String(n));
      return n;
    },
    autoplay,
    setAutoplay(on) {
      localStorage.setItem(AUTOPLAY_KEY, on ? '1' : '0');
    },
    onChange(fn) {
      listeners.add(fn);
    },

    // What the demo controls need to know about the person in this tab.
    status() {
      return transact(() => {
        const me = signedIn();
        if (!me) return { signedIn: false };
        const request = Object.values(core.state.requests).find((r) => r.userId === me.id);
        const spot = request && request.spotId ? core.state.spots[request.spotId] : null;
        return {
          signedIn: true,
          ready: core.isProfileComplete(me),
          matchedWithNeighbor: !!(spot && isBot(spot.userId)),
          leaverName: spot ? spot.ownerName : null,
        };
      }, { alwaysSave: false });
    },

    // A neighbor announces a spot somewhere in the neighborhood, in any size
    // of car — so some will be too small or too far for you.
    addNeighborSpot() {
      return transact(() => {
        const me = signedIn();
        if (!me || !core.isProfileComplete(me)) return null;
        const { bot, spot } = botAnnounces(me, null);
        return {
          name: bot.name,
          car: bot.vehicle.label,
          fit: vehicles.fitFor(spot.vehicleLengthM, me.vehicle.lengthM).fit,
          blocks: grid.blocksBetween(me.pin, spot.pos),
          inRange: me.anyDistance || grid.blocksBetween(me.pin, spot.pos) <= me.radiusBlocks,
        };
      });
    },

    // The edge case, from the taker's side: the neighbor you were matched
    // with reports that a driver who isn't on the app took their spot.
    neighborLosesSpot() {
      return transact(() => {
        const me = signedIn();
        const request = me && Object.values(core.state.requests).find((r) => r.userId === me.id);
        const spot = request && request.spotId ? core.state.spots[request.spotId] : null;
        if (!spot || !isBot(spot.userId)) return false;
        core.reportLost(core.state.users[spot.userId], spot.id, 'non-app');
        return true;
      });
    },

    reset() {
      localStorage.removeItem(DB_KEY);
      localStorage.removeItem(GRACE_KEY);
      localStorage.removeItem(AUTOPLAY_KEY);
      sessionStorage.clear();
    },
  };
})();
