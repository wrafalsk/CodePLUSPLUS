'use strict';

// SpotSwap's rules: accounts, announcements, requests, matching and Kudos.
//
// Nothing in here is specific to Node or to a browser. Ids, hashing, the
// clock and logging are passed in, and all data lives in one plain-JSON
// `state` object. The server keeps that object in memory (server/store.js);
// the standalone demo keeps it in localStorage and runs this same file.
//
// Vocabulary: the person leaving a spot is the "leaver", the person taking it
// is the "taker", and a leaver and taker matched on one spot are a "swap".

const vehicles = require('./vehicles');
const geo = require('./geo');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const DEFAULT_CONFIG = {
  // Announcements
  gracePeriodMinutes: 15, // the "warming up" window
  scheduledTtlMinutes: 240, // how far ahead a departure may be scheduled
  confirmWindowMinutes: 15, // after the leaving time, how long a matched swap waits to be confirmed

  // Matching
  maxWaitMinutes: 20, // longest a taker is asked to wait for the car to leave
  maxHoldMinutes: 5, // longest a spot may sit empty before its taker arrives
  requestTtlMinutes: 45, // how long a request keeps looking past its arrival time
  maxArriveMinutes: 90, // furthest-ahead pre-arrival request
  leadMinutesOptions: [10, 15, 20], // "start looking when I'm N minutes away"
  defaultRadiusBlocks: 4,
  maxRadiusBlocks: 10,
  // "I don't mind walking" still has a limit, and nothing further away than
  // this is treated as being in your area at all. 40 blocks is about 3 km.
  horizonBlocks: 40,
  // For estimating an arrival time from a distance: city driving covers
  // roughly this much straight-line distance per minute, door to door.
  etaMetersPerMinute: 270,

  // Sign-in. Together these bound guessing to
  // loginCodeMaxPerHour x loginCodeMaxAttempts tries per hour per email,
  // out of a million possible codes.
  loginCodeTtlMinutes: 10,
  loginCodeResendSeconds: 30,
  loginCodeMaxAttempts: 5,
  loginCodeMaxPerHour: 5,
  sessionTtlDays: 30,
  streamTicketTtlSeconds: 60,
};

// How a candidate spot is scored for a request; lower is better. One block is
// about a minute's walk, so everything is expressed in rough minutes.
const COST_PER_BLOCK = 1;
const COST_PER_MINUTE_OFF = 0.5; // waiting for the car, or the spot sitting empty
const COST_TIGHT_FIT = 2;

const LOST_REASONS = ['non-app', 'app-user', 'unknown'];

function emptyState() {
  return {
    users: {}, // id -> account
    emailIndex: {}, // email -> user id
    loginCodes: {}, // email -> { hash, expiresAt, attempts, sentAt }
    codeRequests: {}, // email -> [times a code was requested in the last hour]
    sessions: {}, // hash(token) -> { userId, expiresAt }
    streamTickets: {}, // ticket -> { userId, expiresAt }
    spots: {}, // id -> announcement
    requests: {}, // id -> request for a spot
  };
}

function fail(status, message, code) {
  return Object.assign(new Error(message), { status, code });
}

// deps: { now, randomId, randomToken, randomCode, hash, safeEqual, log, onChange }
function createCore(deps, overrides) {
  const config = Object.assign({}, DEFAULT_CONFIG, overrides);
  // Someone in the area must be able to take a spot the moment its owner
  // starts warming up, however long the grace period has been set to.
  config.maxWaitMinutes = Math.max(config.maxWaitMinutes, config.gracePeriodMinutes + 5);
  const core = { config, state: emptyState() };
  const S = () => core.state;
  const now = () => deps.now();
  const touch = (neighborhood) => {
    if (neighborhood) deps.onChange(neighborhood);
  };

  const spotOf = (userId) => Object.values(S().spots).find((s) => s.userId === userId) || null;
  const requestOf = (userId) => Object.values(S().requests).find((r) => r.userId === userId) || null;

  // Anonymous lifecycle log: the raw material for tuning the grace period,
  // the sizing margin and the matching weights. No ids, emails or locations.
  function logSpot(event, spot, extra) {
    deps.log(Object.assign({
      event, // created | claimed | released | completed | lost | cancelled | withdrawn | expired | timed-out
      mode: spot.mode,
      neighborhood: spot.neighborhood,
      sizeClass: spot.sizeClass,
      gracePeriodMinutes: config.gracePeriodMinutes,
      msSinceCreated: now() - spot.createdAt,
      wasClaimed: !!spot.claimedBy,
      claimFit: spot.claimFit || null,
    }, extra));
  }

  // One notice per user: the latest thing that happened to them while they
  // weren't the one acting. The app shows it until it is dismissed.
  function setNotice(user, kind, data) {
    user.notice = Object.assign({ id: deps.randomId(), kind, at: now() }, data);
  }

  // ---------- accounts & sign-in ----------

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

  // Step 1 of sign-in. Returns the plain code so the caller can deliver it;
  // only its hash is kept. Behaves the same whether or not an account exists,
  // so it can't be used to discover who has signed up.
  function requestLoginCode(rawEmail) {
    const email = normalizeEmail(rawEmail);
    const t = now();
    const existing = S().loginCodes[email];
    if (existing && t - existing.sentAt < config.loginCodeResendSeconds * 1000) {
      throw fail(429, 'a code was just sent — wait a moment before requesting another');
    }
    const recent = (S().codeRequests[email] || []).filter((sentAt) => t - sentAt < HOUR);
    if (recent.length >= config.loginCodeMaxPerHour) {
      throw fail(429, 'too many codes requested for this email — try again in an hour');
    }
    recent.push(t);
    S().codeRequests[email] = recent;

    const code = deps.randomCode();
    S().loginCodes[email] = {
      hash: deps.hash(`${email}:${code}`),
      expiresAt: t + config.loginCodeTtlMinutes * MINUTE,
      attempts: 0,
      sentAt: t,
    };
    return { email, code };
  }

  // Step 2 of sign-in. Creates the account on first use.
  function verifyLoginCode(rawEmail, rawCode) {
    const email = normalizeEmail(rawEmail);
    const entry = S().loginCodes[email];
    if (!entry || entry.expiresAt <= now()) {
      delete S().loginCodes[email];
      throw fail(401, 'that code is incorrect or has expired');
    }
    entry.attempts += 1;
    if (entry.attempts > config.loginCodeMaxAttempts) {
      delete S().loginCodes[email];
      throw fail(429, 'too many attempts — request a new code');
    }
    if (!deps.safeEqual(deps.hash(`${email}:${String(rawCode || '').trim()}`), entry.hash)) {
      throw fail(401, 'that code is incorrect or has expired');
    }
    delete S().loginCodes[email]; // single use

    let user = S().users[S().emailIndex[email]];
    const isNew = !user;
    if (!user) {
      user = {
        id: deps.randomId(),
        email,
        name: '',
        neighborhood: '',
        vehicle: null,
        pin: null, // where they want to park: { lat, lng }
        radiusBlocks: config.defaultRadiusBlocks,
        anyDistance: false, // "I don't mind walking"
        pro: false,
        kudos: 0,
        notice: null,
        createdAt: now(),
      };
      S().users[user.id] = user;
      S().emailIndex[email] = user.id;
    }

    const token = deps.randomToken();
    S().sessions[deps.hash(token)] = { userId: user.id, expiresAt: now() + config.sessionTtlDays * DAY };
    return { token, user, isNew };
  }

  function getUserByToken(token) {
    if (!token) return null;
    const key = deps.hash(token);
    const session = S().sessions[key];
    if (!session) return null;
    if (session.expiresAt <= now()) {
      delete S().sessions[key];
      return null;
    }
    return S().users[session.userId] || null;
  }

  function revokeSession(token) {
    if (token) delete S().sessions[deps.hash(token)];
  }

  // EventSource can't send headers, so the live stream is opened with a
  // single-use, short-lived ticket instead of putting the session token in a URL.
  function createStreamTicket(user) {
    const ticket = deps.randomToken();
    S().streamTickets[ticket] = { userId: user.id, expiresAt: now() + config.streamTicketTtlSeconds * 1000 };
    return ticket;
  }

  function redeemStreamTicket(ticket) {
    const entry = S().streamTickets[ticket];
    delete S().streamTickets[ticket];
    if (!entry || entry.expiresAt <= now()) return null;
    return S().users[entry.userId] || null;
  }

  function isProfileComplete(user) {
    return !!(user && user.name && user.neighborhood && user.vehicle && user.pin);
  }

  function requireProfile(user) {
    if (!isProfileComplete(user)) throw fail(409, 'finish setting up your profile first', 'PROFILE_INCOMPLETE');
  }

  // Withdraws everything a user has in play — their announcement and their
  // request — because their vehicle or neighborhood changed, or they are leaving.
  function releaseUserState(user) {
    const spot = spotOf(user.id);
    if (spot) withdrawSpot(spot, user.id);
    const request = requestOf(user.id);
    if (request) dropRequest(request, user);
  }

  function updateProfile(user, input) {
    const name = String((input && input.name) || '').trim().slice(0, 40);
    const neighborhood = normalizeNeighborhood(input && input.neighborhood);
    if (!name) throw fail(400, 'display name is required');
    if (!neighborhood) throw fail(400, 'neighborhood is required');
    const vehicle = vehicles.resolveVehicle((input && input.vehicle) || {});

    // A different car or neighborhood can invalidate a spot or a match.
    releaseUserState(user);
    user.name = name;
    user.neighborhood = neighborhood;
    user.vehicle = vehicle;
    return user;
  }

  // The saved pin, how far from it the user will walk, and whether distance
  // matters to them at all.
  function updateArea(user, input) {
    if (!user.neighborhood) throw fail(409, 'finish setting up your profile first', 'PROFILE_INCOMPLETE');
    const pin = geo.normalizePosition(input && input.pin);
    const radius = Math.round(Number(input && input.radiusBlocks));
    if (!(radius >= 1 && radius <= config.maxRadiusBlocks)) {
      throw fail(400, `radius must be between 1 and ${config.maxRadiusBlocks} blocks`);
    }
    user.pin = pin;
    user.radiusBlocks = radius;
    user.anyDistance = !!(input && input.anyDistance);

    // A search that follows the saved pin moves with it.
    const request = requestOf(user.id);
    if (request && request.usesSavedPin && request.status !== 'matched') {
      request.center = pin;
      request.radiusBlocks = user.anyDistance ? null : radius;
      runMatching(user.neighborhood);
    }
    touch(user.neighborhood);
    return user;
  }

  // Prototype switch: there is no billing behind Pro yet.
  function setPro(user, on) {
    user.pro = !!on;
    return user;
  }

  function deleteAccount(user) {
    releaseUserState(user);
    for (const [key, session] of Object.entries(S().sessions)) {
      if (session.userId === user.id) delete S().sessions[key];
    }
    for (const [ticket, entry] of Object.entries(S().streamTickets)) {
      if (entry.userId === user.id) delete S().streamTickets[ticket];
    }
    delete S().loginCodes[user.email];
    delete S().codeRequests[user.email];
    delete S().emailIndex[user.email];
    delete S().users[user.id];
  }

  function dismissNotice(user, noticeId) {
    if (user.notice && user.notice.id === noticeId) user.notice = null;
  }

  // ---------- matching ----------

  // Can this request take this spot? Returns null, or how good the match is.
  function eligible(request, spot, taker, t) {
    if (spot.neighborhood !== request.neighborhood) return null;
    if (spot.claimedBy || spot.userId === request.userId || spot.expiresAt <= t) return null;

    const { fit } = vehicles.fitFor(spot.vehicleLengthM, taker.vehicle.lengthM);
    if (fit === 'too-big') return null;

    const distance = geo.blocksBetween(request.center, spot.pos);
    const reach = request.radiusBlocks === null ? config.horizonBlocks : request.radiusBlocks;
    if (distance > reach) return null;

    // Positive: the taker waits for the car to leave. Negative: the spot sits
    // empty until the taker arrives, where anyone could take it.
    const waitMinutes = (spot.leavingAt - Math.max(request.arriveAt, t)) / MINUTE;
    if (waitMinutes > config.maxWaitMinutes || -waitMinutes > config.maxHoldMinutes) return null;

    const cost =
      distance * COST_PER_BLOCK +
      Math.abs(waitMinutes) * COST_PER_MINUTE_OFF +
      (fit === 'tight' ? COST_TIGHT_FIT : 0);
    return { fit, distance, cost };
  }

  // People waiting in a neighborhood, in the order they are served: anyone
  // who lost a spot through no fault of their own first, then first come.
  function queueFor(neighborhood) {
    return Object.values(S().requests)
      .filter((r) => r.neighborhood === neighborhood && r.status === 'searching')
      .sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  }

  function connect(request, spot, taker, fit, via) {
    spot.claimedBy = taker.id;
    spot.claimerName = taker.name;
    spot.claimFit = fit;
    spot.status = 'claimed';
    request.status = 'matched';
    request.spotId = spot.id;
    logSpot('claimed', spot, {
      via, // request | manual
      rerouted: request.rerouted,
      distanceBlocks: geo.blocksBetween(request.center, spot.pos),
      preArrival: request.preArrival,
    });
  }

  // Gives each waiting request, in queue order, the best open spot it can
  // take. Returns how many swaps were made.
  function runMatching(neighborhood) {
    const t = now();
    let made = 0;
    for (const request of queueFor(neighborhood)) {
      const taker = S().users[request.userId];
      if (!taker || !taker.vehicle) continue;
      let best = null;
      for (const spot of Object.values(S().spots)) {
        const match = eligible(request, spot, taker, t);
        if (match && (!best || match.cost < best.cost)) best = Object.assign({ spot }, match);
      }
      if (best) {
        connect(request, best.spot, taker, best.fit, 'request');
        made += 1;
      }
    }
    return made;
  }

  // ---------- announcements (the leaver's side) ----------

  function createAnnouncement(user, input) {
    requireProfile(user);
    const { mode, leavingAt, pos, note } = input || {};
    const t = now();
    const where = geo.normalizePosition(pos);

    let leaving, expires;
    if (mode === 'warming') {
      leaving = t + config.gracePeriodMinutes * MINUTE;
      expires = leaving;
    } else {
      leaving = Number(leavingAt);
      if (!Number.isFinite(leaving) || leaving <= t) throw fail(400, 'leavingAt must be a future timestamp');
      if (leaving - t > config.scheduledTtlMinutes * MINUTE) {
        throw fail(400, `leavingAt must be within ${config.scheduledTtlMinutes} minutes`);
      }
      // Keep it visible through the grace window after the stated time.
      expires = leaving + config.gracePeriodMinutes * MINUTE;
    }

    // One announcement per user: a new one replaces the old one.
    const previous = spotOf(user.id);
    if (previous) withdrawSpot(previous, user.id);

    const spot = {
      id: deps.randomId(),
      userId: user.id,
      neighborhood: user.neighborhood,
      car: user.vehicle.label,
      vehicleLengthM: user.vehicle.lengthM,
      sizeClass: user.vehicle.sizeClass,
      ownerName: user.name,
      pos: where, // exact; neighbors outside the swap only ever see it coarsened
      note: String(note || '').trim().slice(0, 80),
      mode: mode === 'warming' ? 'warming' : 'scheduled',
      leavingAt: leaving,
      expiresAt: expires, // when it stops being offered if nobody has taken it
      createdAt: t,
      claimedBy: null,
      claimerName: null,
      claimFit: null,
      status: 'open',
    };
    S().spots[spot.id] = spot;
    logSpot('created', spot);
    runMatching(spot.neighborhood);
    touch(spot.neighborhood);
    return spot;
  }

  // Ends a swap that did not end in a handoff — the spot was taken by someone
  // else, or the leaver cancelled. Nobody earns Kudos. The taker is not at
  // fault, so they go to the front of the line and are re-matched at once if
  // another spot suits them.
  function endWithoutHandoff(spot, { event, noticeKind, by, reason, actorId }) {
    const leaver = S().users[spot.userId];
    const taker = spot.claimedBy ? S().users[spot.claimedBy] : null;
    const request = taker ? requestOf(taker.id) : null;

    logSpot(event, spot, { reason: reason || null, reportedBy: by });
    delete S().spots[spot.id];

    let rerouted = null;
    if (request && request.spotId === spot.id) {
      request.status = 'searching';
      request.spotId = null;
      request.priority = 1;
      request.rerouted = true;
      request.expiresAt = Math.max(request.expiresAt, now() + config.requestTtlMinutes * MINUTE);
      runMatching(spot.neighborhood);
      rerouted = request.status === 'matched' ? 'matched' : 'queued';
    }

    const about = { by, reason: reason || null };
    if (taker && taker.id !== actorId) {
      setNotice(taker, noticeKind, Object.assign({ role: 'taker', buddy: leaver ? leaver.name : '', rerouted }, about));
    }
    if (leaver && leaver.id !== actorId) {
      setNotice(leaver, noticeKind, Object.assign({ role: 'leaver', buddy: taker ? taker.name : '', rerouted: null }, about));
    }
    touch(spot.neighborhood);
    return { rerouted, buddy: taker ? taker.name : null };
  }

  // The leaver takes their announcement down.
  function withdrawSpot(spot, actorId) {
    if (spot.claimedBy) {
      return endWithoutHandoff(spot, { event: 'cancelled', noticeKind: 'swap-cancelled', by: 'leaver', actorId });
    }
    logSpot('withdrawn', spot);
    delete S().spots[spot.id];
    touch(spot.neighborhood);
    return { rerouted: null, buddy: null };
  }

  function findSwap(user, spotId) {
    const spot = S().spots[spotId];
    if (!spot) throw fail(404, 'that spot is no longer listed');
    const role = spot.userId === user.id ? 'leaver' : spot.claimedBy === user.id ? 'taker' : null;
    if (!role) throw fail(403, 'only the two people in this swap can do that');
    return { spot, role };
  }

  // The handoff worked. Either person can confirm it; both earn a Kudos.
  // A leaver can also use this to say they have left when nobody was matched,
  // which simply ends the announcement.
  function completeSwap(user, spotId) {
    const { spot, role } = findSwap(user, spotId);
    const swapped = !!spot.claimedBy;
    if (swapped) {
      const leaver = S().users[spot.userId];
      const taker = S().users[spot.claimedBy];
      for (const [person, buddy, personRole] of [[leaver, taker, 'leaver'], [taker, leaver, 'taker']]) {
        if (!person) continue;
        person.kudos = (person.kudos || 0) + 1;
        setNotice(person, 'swap-completed', { role: personRole, buddy: buddy ? buddy.name : '', kudos: person.kudos });
      }
      const request = requestOf(spot.claimedBy);
      if (request && request.spotId === spot.id) delete S().requests[request.id];
      logSpot('completed', spot, { confirmedBy: role });
    } else {
      logSpot('withdrawn', spot, { reason: 'left' });
    }
    delete S().spots[spot.id]; // gone the moment it's done
    touch(spot.neighborhood);
    return { swapped, kudos: user.kudos || 0 };
  }

  // Someone other than the matched taker ended up in the spot.
  function reportLost(user, spotId, reason) {
    const { spot, role } = findSwap(user, spotId);
    return endWithoutHandoff(spot, {
      event: 'lost',
      noticeKind: 'spot-lost',
      by: role,
      reason: LOST_REASONS.includes(reason) ? reason : 'unknown',
      actorId: user.id,
    });
  }

  function cancelAnnouncement(user, spotId) {
    const spot = S().spots[spotId];
    if (!spot) return { rerouted: null, buddy: null };
    if (spot.userId !== user.id) throw fail(403, 'only the person leaving can cancel this');
    return withdrawSpot(spot, user.id);
  }

  // ---------- requests (the taker's side) ----------

  function newRequest(user, { center, usesSavedPin, radiusBlocks, arriveAt, activeAt, leadMinutes }) {
    const t = now();
    const request = {
      id: deps.randomId(),
      userId: user.id,
      neighborhood: user.neighborhood,
      center, // { lat, lng } to search around; never shown to anyone else
      usesSavedPin,
      radiusBlocks, // null means "I don't mind walking"
      arriveAt, // when the taker expects to be there
      activeAt, // when matching may begin (later than now for a delayed pre-arrival)
      preArrival: arriveAt - t >= MINUTE, // asked for before arriving
      leadMinutes: leadMinutes || 0, // "start looking when I'm this close", or 0
      liveEta: false, // true once the taker's device has reported how far away it is
      createdAt: t,
      expiresAt: Math.max(arriveAt, t) + config.requestTtlMinutes * MINUTE,
      priority: 0, // 1 after losing a spot through no fault of their own
      rerouted: false,
      status: activeAt > t ? 'scheduled' : 'searching', // then 'matched'
      spotId: null,
    };
    S().requests[request.id] = request;
    return request;
  }

  // "Find me a spot." input.center is a one-off place to search around;
  // without it the saved pin is used. arriveInMinutes > 0 is a pre-arrival
  // request (Pro); startWhenMinutesAway delays matching until the taker is
  // that close.
  function createRequest(user, input) {
    requireProfile(user);
    input = input || {};
    if (requestOf(user.id)) throw fail(409, 'you already have a request in progress', 'REQUEST_EXISTS');

    const usesSavedPin = !input.center;
    const center = usesSavedPin ? user.pin : geo.normalizePosition(input.center);
    const anyDistance = input.anyDistance === undefined ? user.anyDistance : !!input.anyDistance;

    const arriveIn = Number(input.arriveInMinutes) || 0;
    if (arriveIn < 0 || arriveIn > config.maxArriveMinutes) {
      throw fail(400, `arrival must be within ${config.maxArriveMinutes} minutes`);
    }
    if (arriveIn > 0 && !user.pro) {
      throw fail(403, 'requesting a spot before you arrive is a Pro feature', 'PRO_REQUIRED');
    }
    const lead = Number(input.startWhenMinutesAway) || 0;
    if (lead && !config.leadMinutesOptions.includes(lead)) {
      throw fail(400, `start looking ${config.leadMinutesOptions.join(', ')} minutes away, or right away`);
    }

    const t = now();
    const arriveAt = t + arriveIn * MINUTE;
    const request = newRequest(user, {
      center,
      usesSavedPin,
      radiusBlocks: anyDistance ? null : user.radiusBlocks,
      arriveAt,
      activeAt: lead && arriveIn > lead ? arriveAt - lead * MINUTE : t,
      leadMinutes: lead,
    });
    deps.log({
      event: 'request-created',
      neighborhood: request.neighborhood,
      preArrivalMinutes: arriveIn,
      leadMinutes: lead || null,
      radiusBlocks: request.radiusBlocks,
    });
    runMatching(user.neighborhood);
    touch(user.neighborhood);
    return request;
  }

  // Taking a specific spot from the list. Recorded as a matched request, so a
  // hand-picked spot gets the same protection if it is lost.
  function claimAnnouncement(user, spotId) {
    requireProfile(user);
    const t = now();
    const spot = S().spots[spotId];
    if (!spot || spot.neighborhood !== user.neighborhood || (!spot.claimedBy && spot.expiresAt <= t)) {
      throw fail(404, 'that spot is no longer available');
    }
    if (spot.userId === user.id) throw fail(400, "you can't claim your own spot");
    if (spot.claimedBy === user.id) return spot;
    if (spot.claimedBy) throw fail(409, 'spot already claimed');

    const { fit } = vehicles.fitFor(spot.vehicleLengthM, user.vehicle.lengthM);
    if (fit === 'too-big') {
      throw fail(409, `this spot is too small for your ${user.vehicle.make} ${user.vehicle.model}`, 'TOO_SMALL');
    }

    let request = requestOf(user.id);
    if (request && request.status === 'matched') {
      throw fail(409, 'you already have a spot lined up — cancel it first', 'ALREADY_MATCHED');
    }
    if (!request) {
      request = newRequest(user, {
        center: user.pin,
        usesSavedPin: true,
        radiusBlocks: user.anyDistance ? null : user.radiusBlocks,
        arriveAt: t,
        activeAt: t,
      });
    }
    connect(request, spot, user, fit, 'manual');
    touch(spot.neighborhood);
    return spot;
  }

  // The taker gives up their request. If they were matched, the spot goes
  // back on offer and the next person in line may get it.
  function dropRequest(request, user) {
    delete S().requests[request.id];
    const spot = request.spotId ? S().spots[request.spotId] : null;
    if (spot && spot.claimedBy === user.id) {
      spot.claimedBy = null;
      spot.claimerName = null;
      spot.claimFit = null;
      spot.status = 'open';
      logSpot('released', spot);
      const leaver = S().users[spot.userId];
      if (leaver) {
        setNotice(leaver, 'swap-cancelled', {
          role: 'leaver', by: 'taker', reason: null, buddy: user.name, rerouted: null,
        });
      }
      runMatching(spot.neighborhood);
    }
    touch(request.neighborhood);
  }

  function cancelRequest(user) {
    const request = requestOf(user.id);
    if (request) dropRequest(request, user);
    return { cancelled: !!request };
  }

  // The taker's device says how far away it now is. Only the number of
  // minutes reaches the server: the device works it out from its own location
  // and its position is never sent. This is what makes "start looking when
  // I'm 15 minutes away" real rather than a timer.
  function updateRequestEta(user, input) {
    const request = requestOf(user.id);
    if (!request) throw fail(404, 'you have no request in progress');
    if (!request.preArrival) {
      throw fail(409, 'only a request made before arriving has an arrival time to update', 'NOT_PRE_ARRIVAL');
    }
    const minutes = Number(input && input.arriveInMinutes);
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > config.maxArriveMinutes) {
      throw fail(400, `arrival must be within ${config.maxArriveMinutes} minutes`);
    }

    const t = now();
    request.arriveAt = t + Math.round(minutes) * MINUTE;
    request.liveEta = true;
    request.expiresAt = Math.max(request.expiresAt, request.arriveAt + config.requestTtlMinutes * MINUTE);
    // A request being held starts looking once the taker is close enough.
    // Once it has started, it keeps its place in line whatever happens next.
    if (request.status === 'scheduled') {
      const lead = request.leadMinutes;
      request.activeAt = lead && minutes > lead ? request.arriveAt - lead * MINUTE : t;
      if (request.activeAt <= t) request.status = 'searching';
    }
    if (request.status === 'searching') runMatching(request.neighborhood);
    touch(request.neighborhood); // the leaver's "about N minutes away" moves too
    return request;
  }

  // ---------- time passing ----------

  // A matched swap that nobody confirmed. We can't tell how it went, so no
  // Kudos, and both people are told.
  function timeOutSwap(spot) {
    const leaver = S().users[spot.userId];
    const taker = S().users[spot.claimedBy];
    const request = taker ? requestOf(taker.id) : null;
    if (request && request.spotId === spot.id) delete S().requests[request.id];
    if (leaver) setNotice(leaver, 'swap-timed-out', { role: 'leaver', buddy: taker ? taker.name : '' });
    if (taker) setNotice(taker, 'swap-timed-out', { role: 'taker', buddy: leaver ? leaver.name : '' });
    logSpot('timed-out', spot);
    delete S().spots[spot.id];
  }

  // Run regularly. Deletion is the default state of everything short-lived.
  // Returns true if anything changed.
  function sweep() {
    const t = now();
    const touched = new Set();
    let dirty = false;

    for (const spot of Object.values(S().spots)) {
      if (!spot.claimedBy && spot.expiresAt <= t) {
        logSpot('expired', spot);
        delete S().spots[spot.id];
        touched.add(spot.neighborhood);
      } else if (spot.claimedBy && spot.leavingAt + config.confirmWindowMinutes * MINUTE <= t) {
        timeOutSwap(spot);
        touched.add(spot.neighborhood);
      }
    }

    for (const request of Object.values(S().requests)) {
      if (request.status === 'scheduled' && request.activeAt <= t) {
        request.status = 'searching';
        touched.add(request.neighborhood);
      }
      if (request.status === 'searching' && request.expiresAt <= t) {
        delete S().requests[request.id];
        const user = S().users[request.userId];
        if (user) setNotice(user, 'request-expired', {});
        deps.log({ event: 'request-expired', neighborhood: request.neighborhood, rerouted: request.rerouted });
        touched.add(request.neighborhood);
      }
    }

    // Time passing alone can make a waiting request and an open spot compatible.
    const waiting = new Set(Object.values(S().requests).filter((r) => r.status === 'searching').map((r) => r.neighborhood));
    for (const neighborhood of waiting) {
      if (runMatching(neighborhood)) touched.add(neighborhood);
    }

    for (const [email, entry] of Object.entries(S().loginCodes)) {
      if (entry.expiresAt <= t) { delete S().loginCodes[email]; dirty = true; }
    }
    for (const [email, sent] of Object.entries(S().codeRequests)) {
      if (sent.every((sentAt) => t - sentAt >= HOUR)) { delete S().codeRequests[email]; dirty = true; }
    }
    for (const [key, session] of Object.entries(S().sessions)) {
      if (session.expiresAt <= t) { delete S().sessions[key]; dirty = true; }
    }
    for (const [ticket, entry] of Object.entries(S().streamTickets)) {
      if (entry.expiresAt <= t) { delete S().streamTickets[ticket]; dirty = true; }
    }

    for (const neighborhood of touched) touch(neighborhood);
    return dirty || touched.size > 0;
  }

  // ---------- what each person is shown ----------

  // What a user sees about themselves. The email never appears anywhere else,
  // and neither does the pin.
  function selfView(user) {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      neighborhood: user.neighborhood,
      vehicle: user.vehicle,
      pin: user.pin,
      radiusBlocks: user.radiusBlocks,
      anyDistance: user.anyDistance,
      pro: !!user.pro,
      kudos: user.kudos || 0,
      profileComplete: isProfileComplete(user),
    };
  }

  // What neighbors see about a spot, plus how it suits the viewer.
  //
  // Only the two people in a swap get the exact position of the car, and only
  // they are told who is taking it. Everyone else is given the position to
  // about a block — and the distance and direction they see are worked out
  // from that same coarse position, so nothing more precise leaks through them.
  function spotView(spot, viewer) {
    const mine = spot.userId === viewer.id;
    const takenByViewer = spot.claimedBy === viewer.id;
    const exact = mine || takenByViewer;
    const owner = S().users[spot.userId];
    const fit = mine || !viewer.vehicle ? null : vehicles.fitFor(spot.vehicleLengthM, viewer.vehicle.lengthM);
    const pos = exact ? spot.pos : geo.coarsen(spot.pos);
    const distance = viewer.pin ? geo.blocksBetween(viewer.pin, pos) : null;
    const view = {
      id: spot.id,
      car: spot.car,
      sizeClass: spot.sizeClass,
      vehicleLengthM: spot.vehicleLengthM,
      ownerName: spot.ownerName,
      ownerKudos: owner ? owner.kudos || 0 : 0,
      pos,
      approximate: !exact,
      // The note can say exactly where the car is, so it goes with the exact position.
      note: exact ? spot.note : '',
      mode: spot.mode,
      leavingAt: spot.leavingAt,
      expiresAt: spot.expiresAt,
      status: spot.status,
      claimerName: mine || takenByViewer ? spot.claimerName : null,
      isMine: mine,
      claimedByMe: takenByViewer,
      fit: fit ? fit.fit : null,
      extraM: fit ? fit.extraM : null,
      distanceBlocks: distance, // from the viewer's saved pin
      direction: distance !== null && distance >= 0.5 ? geo.directionFrom(viewer.pin, pos) : null,
      inRange: distance === null || distance <= viewer.radiusBlocks,
    };
    if (mine && spot.claimedBy) {
      // The leaver may know a little about who is coming, and when.
      const taker = S().users[spot.claimedBy];
      const request = requestOf(spot.claimedBy);
      view.claimerKudos = taker ? taker.kudos || 0 : 0;
      view.claimerArriveAt = request ? request.arriveAt : null;
      view.claimerLiveEta = !!(request && request.liveEta);
    }
    return view;
  }

  function requestView(request) {
    const view = {
      id: request.id,
      status: request.status,
      center: request.center,
      usesSavedPin: request.usesSavedPin,
      radiusBlocks: request.radiusBlocks,
      arriveAt: request.arriveAt,
      activeAt: request.activeAt,
      createdAt: request.createdAt,
      expiresAt: request.expiresAt,
      preArrival: request.preArrival,
      leadMinutes: request.leadMinutes,
      liveEta: request.liveEta,
      priority: request.priority > 0,
      rerouted: request.rerouted,
      spotId: request.spotId,
      queuePosition: null,
      queueLength: null,
      spotDistanceBlocks: null, // from the place this request searched around
      spotDirection: null,
    };
    if (request.status === 'searching') {
      const queue = queueFor(request.neighborhood);
      view.queuePosition = queue.findIndex((r) => r.id === request.id) + 1;
      view.queueLength = queue.length;
    }
    const spot = request.spotId ? S().spots[request.spotId] : null;
    if (spot) {
      view.spotDistanceBlocks = geo.blocksBetween(request.center, spot.pos);
      view.spotDirection = view.spotDistanceBlocks >= 0.5 ? geo.directionFrom(request.center, spot.pos) : null;
    }
    return view;
  }

  // Everything one user's screen needs, in one read.
  function stateFor(user) {
    // A neighborhood code is only a name, so two places could share one. What
    // counts as "near you" is therefore also bounded by real distance.
    const nearby = (s) =>
      s.userId === user.id ||
      s.claimedBy === user.id ||
      !user.pin ||
      geo.blocksBetween(user.pin, s.pos) <= config.horizonBlocks;
    const spots = !user.neighborhood ? [] : Object.values(S().spots)
      .filter((s) => s.neighborhood === user.neighborhood && nearby(s))
      .sort((a, b) => a.leavingAt - b.leavingAt)
      .map((s) => spotView(s, user));
    const request = requestOf(user.id);
    return {
      user: selfView(user),
      spots,
      request: request ? requestView(request) : null,
      notice: user.notice || null,
    };
  }

  return Object.assign(core, {
    requestLoginCode,
    verifyLoginCode,
    getUserByToken,
    revokeSession,
    createStreamTicket,
    redeemStreamTicket,
    isProfileComplete,
    updateProfile,
    updateArea,
    setPro,
    deleteAccount,
    dismissNotice,
    createAnnouncement,
    completeSwap,
    reportLost,
    cancelAnnouncement,
    createRequest,
    claimAnnouncement,
    cancelRequest,
    updateRequestEta,
    runMatching,
    sweep,
    selfView,
    spotView,
    requestView,
    stateFor,
  });
}

module.exports = { createCore, emptyState, DEFAULT_CONFIG, LOST_REASONS };
