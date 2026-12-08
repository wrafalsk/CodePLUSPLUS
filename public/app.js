'use strict';

// The session token is the only thing kept on the device. The standalone demo
// swaps in sessionStorage so that each browser tab can be a different person.
const sessionStore = window.SPOTSWAP_SESSION_STORAGE || window.localStorage;
const TOKEN_KEY = 'spotswap.token';
const HIDE_KEY = 'spotswap.hideTooSmall';
const LOCATION_MODE_KEY = 'spotswap.locationMode';
// The live stream delivers changes instantly; polling is a fallback.
const POLL_MS = 30 * 1000;
const FT_PER_M = 3.28084;
// The connecting screen doubles as a loading screen: even an instant match is
// held back this long, so the search is something you can see happen.
const MIN_CONNECT_MS = 2800;
const VIEWS = ['auth', 'suspended', 'profile', 'area', 'app', 'announce', 'request', 'connect', 'report'];

const $ = (sel) => document.querySelector(sel);

let token = sessionStore.getItem(TOKEN_KEY);
let me = null;
let config = {
  gracePeriodMinutes: 15, sizeClasses: [], leadMinutesOptions: [], maxRadiusBlocks: 10,
  metersPerBlock: 80, etaMetersPerMinute: 270, horizonBlocks: 40, maxArriveMinutes: 90, map: null,
  signIn: { phone: false }, operator: { name: '', supportEmail: '' },
};
let catalog = [];
let appState = { spots: [], request: null, notice: null };
let currentView = 'auth';
let pendingLogin = '';
let pollTimer = null;
let tickTimer = null;
let stream = null;
let streamRetry = null;
let lookupTimer = null;
let animation = null; // the connecting animation, created on first use
let connectTimers = [];
let homeMapKey = null; // what the home map was last framed around
let stopEtaWatch = null; // set while location is being followed for a live arrival time
let etaSent = { minutes: null, at: 0 };

const ui = {
  areaPin: null, // the pin being edited on the parking-area screen
  announcePos: null, // where the car is, on the announce screen
  requestCenter: null, // a one-off place to search around
  lostPanel: null, // id of the spot whose "someone else took it" panel is open
  seenNoticeId: undefined, // undefined until the first state has loaded
  connect: null, // { revealAt, intro, banner, pending, mapSpot } while the connecting screen is up
  report: null, // { target, name } while the report screen is up
};

// ---------- helpers ----------

// Builds an element. Text always goes in as text nodes, never as markup.
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === false || value === null || value === undefined) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return el;
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(path, { ...options, headers });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401 && token && !path.startsWith('/api/auth/')) {
    signOutLocal();
    throw new Error('Your session ended — please sign in again.');
  }
  if (res.status === 403 && body.code === 'SUSPENDED' && me && !me.suspended) {
    me.suspended = true;
    stopLive();
    route();
  }
  if (!res.ok) {
    throw Object.assign(new Error(body.error || `request failed (${res.status})`), { code: body.code });
  }
  return body;
}

const send = (method, path, body) => api(path, { method, body: JSON.stringify(body || {}) });

function toast(message) {
  document.getElementById('toast')?.remove();
  const el = h('div', { id: 'toast', role: 'status', text: message });
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 5000);
}

const fail = (err) => toast(capitalize(err.message));

function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function ft(meters) {
  return `${(meters * FT_PER_M).toFixed(1)} ft`;
}

function classLabel(id) {
  return config.sizeClasses.find((c) => c.id === id)?.label || id;
}

function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function minutesUntil(ts) {
  return Math.max(0, Math.round((ts - Date.now()) / 60000));
}

function fmtCountdown(ts) {
  const mins = minutesUntil(ts);
  return mins <= 1 ? 'about a minute' : `~${mins} min`;
}

function blocksText(n) {
  const v = Math.round(n * 10) / 10;
  return `${Number.isInteger(v) ? v : v.toFixed(1)} block${v === 1 ? '' : 's'}`;
}

// How far away something is, in words. A position that has been blurred to
// about a block gets "about" and a rounder number to match.
function distanceText(blocks, direction, from, approximate) {
  if (blocks === null || blocks === undefined) return '';
  if (blocks < 0.5) return `right by ${from}`;
  const shown = !approximate ? blocks : blocks < 3 ? Math.round(blocks * 2) / 2 : Math.round(blocks);
  return `${approximate ? 'about ' : ''}${blocksText(shown)}${direction ? ` ${direction}` : ''} of ${from}`;
}

function metersBetween(a, b) {
  const rad = (deg) => (deg * Math.PI) / 180;
  const h1 = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h1)));
}

// A rough driving time for a straight-line distance.
function minutesAway(from, to) {
  return Math.min(config.maxArriveMinutes, Math.ceil(metersBetween(from, to) / config.etaMetersPerMinute));
}

function kudos(n) {
  return `★ ${n || 0}`;
}

function whenText(spot) {
  if (spot.leavingAt <= Date.now()) {
    return spot.mode === 'warming' ? '🔥 Leaving now' : `🕐 Due to leave at ${fmtTime(spot.leavingAt)}`;
  }
  return spot.mode === 'warming'
    ? `🔥 Warming up — leaving in ${fmtCountdown(spot.leavingAt)}`
    : `🕐 Leaving at ${fmtTime(spot.leavingAt)}`;
}

function sizeText(spot) {
  return `${classLabel(spot.sizeClass)} spot · fits cars up to about ${ft(spot.vehicleLengthM)}`;
}

function fitBadge(spot) {
  if (!spot.fit) return null;
  const longer = ft(Math.abs(spot.extraM));
  if (spot.fit === 'fits') return h('span', { class: 'fit fits', text: '✓ Your car fits' });
  if (spot.fit === 'tight') return h('span', { class: 'fit tight', text: `Tight — your car is ${longer} longer` });
  return h('span', { class: 'fit toobig', text: `Too small — your car is ${longer} longer` });
}

function button(label, cls, onClick) {
  return h('button', { type: 'button', class: cls || null, onclick: onClick, text: label });
}

function show(view) {
  currentView = view;
  for (const name of VIEWS) $(`#view-${name}`).hidden = name !== view;
  $('#me-label').hidden = !['app', 'announce', 'request', 'connect', 'report'].includes(view);
  if (view !== 'connect') {
    animation?.stop();
    connectTimers.forEach(clearTimeout);
    connectTimers = [];
  }
  if (view !== 'app') homeMapKey = null; // the one map has been lent to another screen
  window.scrollTo(0, 0);
}

function stopLive() {
  clearInterval(pollTimer);
  clearInterval(tickTimer);
  clearTimeout(streamRetry);
  pollTimer = tickTimer = null;
  stream?.close();
  stream = null;
  stopEtaWatch?.();
  stopEtaWatch = null;
}

function signOutLocal() {
  sessionStore.removeItem(TOKEN_KEY);
  token = null;
  me = null;
  pendingLogin = '';
  appState = { spots: [], request: null, notice: null };
  ui.seenNoticeId = undefined;
  ui.connect = null;
  stopLive();
  $('#email-form').reset(); // don't leave the address behind on a shared device
  SpotMap.forget(); // nor where the map was looking
  showEmailStep();
  show('auth');
}

// Decides which screen a signed-in person belongs on.
function route() {
  if (!me) {
    showEmailStep();
    show('auth');
  } else if (me.suspended) {
    const email = config.operator.supportEmail;
    $('#suspended-contact').textContent = email
      ? `If you think this is a mistake, write to ${email}.`
      : '';
    show('suspended');
  } else if (!me.name || !me.neighborhood || !me.vehicle || !me.termsAccepted) {
    openProfile(false);
  } else if (!me.pin) {
    openArea(false);
  } else {
    enterApp();
  }
}

// ---------- location ----------

// The rule: your location is read once, at the moment you ask for it. Only if
// you have chosen "Always" does the app keep reading it — and even then your
// position stays on the device; what is sent is "minutes away".
const LOCATE_ERRORS = {
  1: 'Location is blocked for this page. You can still place the pin by tapping the map.',
  2: "Your location couldn't be found just now. You can place the pin by tapping the map.",
  3: 'Finding your location took too long. You can place the pin by tapping the map.',
};

const Locator = {
  // The standalone demo can swap in a pretend device, to act out a drive.
  source() {
    return window.SPOTSWAP_GEOLOCATION || navigator.geolocation || null;
  },
  // "Always" is a standing permission that one person gave on this device, so
  // it is remembered for their account only. Anyone else who signs in here
  // starts at "only when I tap".
  modeKey() {
    return me ? `${LOCATION_MODE_KEY}:${me.id}` : null;
  },
  mode() {
    const key = this.modeKey();
    return key && localStorage.getItem(key) === 'always' ? 'always' : 'ask';
  },
  setMode(mode) {
    const key = this.modeKey();
    if (!key) return;
    if (mode === 'always') localStorage.setItem(key, 'always');
    else localStorage.removeItem(key);
  },
  // One fresh reading, taken now.
  once() {
    const source = this.source();
    if (!source) return Promise.reject(new Error("This browser can't share its location. Tap the map instead."));
    if (source === navigator.geolocation && window.isSecureContext === false) {
      // E.g. a phone opening a computer's LAN address over plain http.
      return Promise.reject(new Error('Browsers only share location with pages opened over HTTPS. You can still place the pin by tapping the map.'));
    }
    return new Promise((resolve, reject) => {
      source.getCurrentPosition(
        (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
        (err) => reject(new Error(LOCATE_ERRORS[err.code] || LOCATE_ERRORS[2])),
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
      );
    });
  },
  // Keeps reading. Only ever started in "Always" mode. Returns a function that stops it.
  follow(onFix) {
    const source = this.source();
    if (!source) return () => {};
    const id = source.watchPosition(
      (p) => onFix({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
      () => {},
      { enableHighAccuracy: true, maximumAge: 15000 }
    );
    return () => source.clearWatch(id);
  },
  async permission() {
    try {
      return (await navigator.permissions.query({ name: 'geolocation' })).state;
    } catch {
      return 'unknown';
    }
  },
};

// Runs a one-off location read from a button, and hands the result to `use`.
async function locate(buttonEl, use) {
  const label = buttonEl.textContent;
  buttonEl.disabled = true;
  buttonEl.textContent = 'Finding you…';
  try {
    const fix = await Locator.once();
    use({ lat: fix.lat, lng: fix.lng });
    if (fix.accuracy > 100) {
      toast(`Your location is only accurate to about ${Math.round(fix.accuracy)} m here — move the pin if it's off.`);
    }
    return true;
  } catch (err) {
    toast(err.message);
    return false;
  } finally {
    buttonEl.disabled = false;
    buttonEl.textContent = label;
  }
}

function renderLocationNotes() {
  const supported = !!Locator.source();
  const text = !supported
    ? "This browser can't share its location, so place the pin by tapping the map."
    : Locator.mode() === 'always'
      ? 'Location access is set to Always.'
      : 'Your location is read once, when you tap this — not followed.';
  for (const note of document.querySelectorAll('.locate-note')) note.textContent = text;
  for (const btn of document.querySelectorAll('button.locate')) btn.hidden = !supported;
}

async function renderLocationSettings() {
  const mode = Locator.mode();
  for (const radio of document.querySelectorAll('input[name=locationMode]')) radio.checked = radio.value === mode;
  const state = await Locator.permission();
  $('#location-status').textContent = {
    granted: 'This browser currently lets SpotSwap read your location without asking each time.',
    denied: 'This browser is blocking location for SpotSwap. Change that in the browser’s site settings to use the location buttons.',
    prompt: 'This browser will ask you before SpotSwap can read your location.',
    unknown: '',
  }[state] || '';
  renderLocationNotes();
}

for (const radio of document.querySelectorAll('input[name=locationMode]')) {
  radio.addEventListener('change', async () => {
    if (radio.value === 'always') {
      // "Always" means nothing unless the browser agrees, so ask it now.
      try {
        await Locator.once();
        Locator.setMode('always');
        toast('Location is set to Always. It is only followed while you have a request open on your way somewhere.');
      } catch (err) {
        Locator.setMode('ask');
        toast(err.message);
      }
    } else {
      Locator.setMode('ask');
    }
    await renderLocationSettings();
    syncLiveEta();
  });
}

// In "Always" mode, while a request made on the way is open, follow the
// device and tell the server how many minutes away it is. Only the number is
// sent. Any other time, nothing is followed.
function syncLiveEta() {
  const request = appState.request;
  const wanted = !!(me && Locator.mode() === 'always' && request && request.preArrival);
  if (wanted && !stopEtaWatch) {
    etaSent = { minutes: null, at: 0 };
    stopEtaWatch = Locator.follow(onEtaFix);
  } else if (!wanted && stopEtaWatch) {
    stopEtaWatch();
    stopEtaWatch = null;
  }
}

function onEtaFix(fix) {
  const request = appState.request;
  if (!request || !request.preArrival) return;
  const minutes = minutesAway(fix, request.center);
  const now = Date.now();
  if (now - etaSent.at < 4000) return; // at most every few seconds
  if (minutes === etaSent.minutes && now - etaSent.at < 60000) return; // nothing new to say
  etaSent = { minutes, at: now };
  send('PUT', '/api/requests/eta', { arriveInMinutes: minutes }).then(refresh).catch(() => {});
}

// ---------- sign in ----------

function showEmailStep() {
  $('#email-form').hidden = false;
  $('#code-form').hidden = true;
  $('#code-form').reset();
  $('#dev-code').hidden = true;
}

// Whether a mobile number can be used depends on whether the server can send texts.
function renderSignIn() {
  const phone = config.signIn && config.signIn.phone;
  $('#login-label').textContent = phone ? 'Email or mobile number' : 'Email';
  $('#email-form').elements.login.placeholder = phone ? 'you@example.com or 555 010 0123' : 'you@example.com';
  $('#btn-change-email').textContent = phone ? 'Use a different email or number' : 'Use a different email';
}

$('#email-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const login = new FormData(e.target).get('login').trim();
  try {
    const { devCode, sentBy } = await send('POST', '/api/auth/request', { login });
    pendingLogin = login;
    $('#code-email').textContent = login;
    $('#code-how').textContent = sentBy === 'text' ? 'texted' : 'emailed';
    $('#email-form').hidden = true;
    $('#code-form').hidden = false;
    const codeInput = $('#code-form').elements.code;
    if (devCode) {
      // Only sent by a server running in dev mode (or by the standalone demo).
      $('#dev-code').textContent = `Nothing is really sent in this demo, so here is your code: ${devCode}`;
      $('#dev-code').hidden = false;
      codeInput.value = devCode;
    }
    codeInput.focus();
  } catch (err) {
    fail(err);
  }
});

$('#code-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = new FormData(e.target).get('code').trim();
  try {
    const result = await send('POST', '/api/auth/verify', { login: pendingLogin, code });
    token = result.token;
    sessionStore.setItem(TOKEN_KEY, token);
    me = result.user;
    route();
  } catch (err) {
    fail(err);
  }
});

$('#btn-change-email').addEventListener('click', showEmailStep);

// ---------- setup step 1: profile & vehicle ----------

function renderCatalogLists() {
  const makes = [...new Set(catalog.map((v) => v.make))].sort();
  $('#make-list').replaceChildren(...makes.map((make) => new Option(make)));

  $('#size-options').replaceChildren(...config.sizeClasses.map((cls) => h('label', { class: 'check' },
    h('input', { type: 'radio', name: 'sizeClass', value: cls.id }),
    h('span', null,
      h('strong', { text: cls.label }),
      ` — ${cls.maxLengthM ? `up to ${ft(cls.maxLengthM)}` : 'longer than that'}`,
      h('br'),
      h('span', { class: 'muted small', text: cls.examples })
    )
  )));
}

function renderModelList() {
  const make = $('#profile-form').elements.make.value.trim().toLowerCase();
  const models = catalog.filter((v) => v.make.toLowerCase() === make).map((v) => v.model);
  $('#model-list').replaceChildren(...models.map((model) => new Option(model)));
}

// Tells the user, as they type, whether we know their car's size.
async function checkVehicle() {
  const form = $('#profile-form').elements;
  const make = form.make.value.trim();
  const model = form.model.value.trim();
  const note = $('#vehicle-match');
  const picker = $('#size-picker');
  if (!make || !model) {
    note.hidden = true;
    picker.hidden = true;
    return;
  }
  try {
    const { match } = await api(`/api/vehicles/lookup?${new URLSearchParams({ make, model })}`);
    // Ignore the answer if the fields changed while we were asking.
    if (form.make.value.trim() !== make || form.model.value.trim() !== model) return;
    note.hidden = false;
    if (match) {
      note.textContent = `✓ ${match.make} ${match.model} · ${ft(match.lengthM)} long · ${classLabel(match.sizeClass)}`;
      note.className = 'note ok';
      picker.hidden = true;
    } else {
      note.textContent = "We don't have that vehicle's dimensions yet.";
      note.className = 'note warn';
      picker.hidden = false;
    }
  } catch {
    /* the server validates on save anyway */
  }
}

function openProfile(editing) {
  const form = $('#profile-form');
  form.reset();
  $('#profile-title').textContent = editing ? 'Edit profile & vehicle' : 'Set up your profile';
  $('#btn-profile-cancel').hidden = !editing;
  $('#profile-edit-note').hidden = !editing;
  // Asked once, and again only if the terms change.
  const needsTerms = !(me && me.termsAccepted);
  $('#terms-row').hidden = !needsTerms;
  form.elements.acceptTerms.required = needsTerms;
  if (needsTerms && me && me.name && me.vehicle) $('#profile-title').textContent = 'Please accept the updated terms';
  if (me) {
    form.elements.name.value = me.name || '';
    form.elements.neighborhood.value = me.neighborhood || '';
    if (me.vehicle) {
      form.elements.make.value = me.vehicle.make;
      form.elements.model.value = me.vehicle.model;
      form.elements.color.value = me.vehicle.color || '';
      if (me.vehicle.source === 'class') {
        const radio = form.querySelector(`input[name=sizeClass][value="${me.vehicle.sizeClass}"]`);
        if (radio) radio.checked = true;
      }
    }
  }
  renderModelList();
  show('profile');
  checkVehicle();
}

$('#profile-form').elements.make.addEventListener('input', () => {
  renderModelList();
  clearTimeout(lookupTimer);
  lookupTimer = setTimeout(checkVehicle, 250);
});
$('#profile-form').elements.model.addEventListener('input', () => {
  clearTimeout(lookupTimer);
  lookupTimer = setTimeout(checkVehicle, 250);
});

$('#profile-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target));
  try {
    const { user } = await send('PUT', '/api/me', {
      name: data.name,
      neighborhood: data.neighborhood,
      vehicle: { make: data.make, model: data.model, color: data.color, sizeClass: data.sizeClass || '' },
      acceptTerms: data.acceptTerms === 'on',
    });
    me = user;
    route();
  } catch (err) {
    if (err.code === 'UNKNOWN_VEHICLE') {
      $('#size-picker').hidden = false;
      $('#size-picker').scrollIntoView({ block: 'center' });
    }
    fail(err);
  }
});

$('#btn-profile-cancel').addEventListener('click', route);

// ---------- setup step 2: where you want to park ----------

function areaView() {
  const form = $('#area-form').elements;
  const any = form.anyDistance.checked;
  return {
    pin: ui.areaPin,
    draggable: true,
    onPick: (position) => {
      ui.areaPin = position;
      drawArea(false);
    },
    radiusMeters: any || !ui.areaPin ? null : Number(form.radius.value) * config.metersPerBlock,
  };
}

function drawArea(reframe) {
  const form = $('#area-form').elements;
  const any = form.anyDistance.checked;
  const blocks = Number(form.radius.value);
  form.radius.disabled = any;
  $('#area-radius-text').textContent = any
    ? `Any distance — you'll be offered spots up to about ${config.horizonBlocks} blocks away.`
    : `Within ${blocksText(blocks)} — about a ${blocks}-minute walk.`;
  $('#area-where').textContent = ui.areaPin
    ? '📍 Pin set. Drag it, or tap the map, to move it.'
    : 'Tap the map to drop your pin, or use your current location.';
  SpotMap.update(areaView(), { frame: reframe, animate: true });
}

async function openArea(editing) {
  const form = $('#area-form').elements;
  ui.areaPin = me.pin;
  form.radius.max = config.maxRadiusBlocks;
  form.radius.value = me.radiusBlocks;
  form.anyDistance.checked = me.anyDistance;
  $('#btn-area-cancel').hidden = !editing;
  show('area');
  renderLocationNotes();
  await SpotMap.show($('#area-map'), areaView());
  drawArea(false);
}

$('#area-form').addEventListener('input', () => drawArea(true));

$('#btn-area-locate').addEventListener('click', (e) => locate(e.currentTarget, (position) => {
  ui.areaPin = position;
  drawArea(true);
}));

$('#area-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!ui.areaPin) {
    toast('Drop your pin first — tap the map, or use your current location.');
    return;
  }
  const form = e.target.elements;
  try {
    const { user } = await send('PUT', '/api/me/area', {
      pin: ui.areaPin,
      radiusBlocks: Number(form.radius.value),
      anyDistance: form.anyDistance.checked,
    });
    me = user;
    route();
  } catch (err) {
    fail(err);
  }
});

$('#btn-area-cancel').addEventListener('click', route);

// ---------- home: notices ----------

// Words for the one thing that most recently happened to this person.
function noticeText(n) {
  const next = n.rerouted === 'matched'
    ? "We've already lined up another spot for you."
    : "You're now first in line for the next spot that fits.";
  // The other person's name is gone if they have since deleted their account.
  const Buddy = n.buddy || 'Your swap buddy';
  const buddy = n.buddy || 'your swap buddy';
  switch (n.kind) {
    case 'swap-completed':
      return {
        tone: 'ok',
        title: 'Swap complete — +1 Kudos',
        body: `You and ${buddy} pulled it off. You now have ${n.kudos} Kudos.`,
      };
    case 'spot-lost': {
      if (n.role === 'leaver') {
        return {
          tone: 'warn',
          title: `${Buddy} couldn't get the spot`,
          body: `${Buddy} reported that your spot was taken before they could park. No Kudos for this one.`,
        };
      }
      const who = { 'non-app': "a driver who isn't on SpotSwap", 'app-user': 'a different SpotSwap driver' }[n.reason] || 'someone else';
      return {
        tone: 'warn',
        title: 'Your spot was taken',
        body: `${Buddy} let us know that the spot went to ${who}. No Kudos for this one. ${next}`,
      };
    }
    case 'swap-cancelled':
      if (n.role === 'leaver') {
        return {
          tone: 'warn',
          title: `${Buddy} cancelled`,
          body: 'Your spot is on offer to other neighbors again.',
        };
      }
      return {
        tone: 'warn',
        title: `${Buddy} is no longer leaving`,
        body: `That spot isn't opening up after all. ${next}`,
      };
    case 'swap-timed-out':
      return {
        tone: 'warn',
        title: 'Swap not confirmed',
        body: `Nobody confirmed your swap with ${buddy}, so no Kudos were awarded. Next time, tap “Handoff done” or “I'm parked”.`,
      };
    case 'spot-removed':
      return {
        tone: 'warn',
        title: 'Your announcement was taken down',
        body: `The people who run SpotSwap removed it for breaking the community rules.${config.operator.supportEmail ? ` Questions: ${config.operator.supportEmail}` : ''}`,
      };
    case 'request-expired':
      return {
        tone: 'warn',
        title: 'No spot opened up',
        body: 'We kept looking but nothing that fits opened up near you. Try again, or widen your parking area.',
      };
    default:
      return { tone: 'warn', title: 'Update', body: '' };
  }
}

async function dismissNotice() {
  const notice = appState.notice;
  if (!notice) return;
  appState.notice = null;
  renderNotice();
  try {
    await send('POST', '/api/notice/dismiss', { id: notice.id });
  } catch {
    /* it will simply show again on the next refresh */
  }
}

function renderNotice() {
  const box = $('#notice');
  const notice = appState.notice;
  box.hidden = !notice;
  if (!notice) return;
  const words = noticeText(notice);
  box.className = `notice ${words.tone}`;
  const about = notice.buddy && me.lastBuddy && me.lastBuddy.name === notice.buddy ? me.lastBuddy : null;
  box.replaceChildren(
    h('strong', { text: words.title }),
    h('p', { text: words.body }),
    about ? safetyLinks({ userId: about.userId }, about.name, about.blocked) : null,
    button('Dismiss', 'link', dismissNotice)
  );
}

// ---------- reporting and blocking ----------

// Two separate, plainly labelled actions wherever another person is shown.
// `target` says who: { spotId } is the other person on that spot, and
// { userId } is the person you last swapped with.
function safetyLinks(target, name, alreadyBlocked) {
  return h('div', { class: 'safety' },
    button(`Report ${name}`, 'link', () => openReport(target, name, alreadyBlocked)),
    alreadyBlocked ? null : button(`Block ${name}`, 'link', () => blockPerson(target, name)));
}

function openReport(target, name, alreadyBlocked) {
  ui.report = { target, name };
  const form = $('#report-form');
  form.reset();
  $('#report-title').textContent = `Report ${name}`;
  $('#report-block-label').textContent = `Also block ${name}, so you aren't shown or matched with each other again`;
  form.elements.block.closest('label').hidden = !!alreadyBlocked;
  form.elements.block.checked = !alreadyBlocked;
  show('report');
}

$('#report-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!ui.report) return;
  const data = new FormData(e.target);
  const { target, name } = ui.report;
  try {
    const result = await send('POST', '/api/reports', {
      ...target,
      reason: data.get('reason'),
      details: data.get('details'),
      block: data.get('block') === 'on',
    });
    ui.report = null;
    show('app');
    await refresh();
    toast(result.blocked
      ? `Thanks — your report has been sent, and ${name} is blocked.`
      : 'Thanks — your report has been sent.');
  } catch (err) {
    fail(err);
  }
});

async function blockPerson(target, name) {
  const sure = confirm(
    `Block ${name}?\n\nYou won't be shown each other's spots or matched with each other, and they won't be told. ` +
    'If you are in a swap with them right now, it ends.'
  );
  if (!sure) return;
  try {
    await send('POST', '/api/blocks', target);
    if (currentView === 'connect') closeConnect();
    await refresh();
    toast(`${name} is blocked. You can undo this under “People you've blocked”.`);
  } catch (err) {
    fail(err);
    refresh();
  }
}

async function unblockPerson(entry) {
  try {
    await api(`/api/blocks/${encodeURIComponent(entry.userId)}`, { method: 'DELETE' });
    await refresh();
    toast(`${entry.name} is no longer blocked.`);
  } catch (err) {
    fail(err);
  }
}

// The quiet end of the home screen: who you've blocked, who you last swapped
// with, which account this is, and how to reach whoever runs the service.
function renderAccount() {
  const blocked = me.blocked || [];
  $('#blocked-box').hidden = !blocked.length;
  $('#blocked-people').replaceChildren(...blocked.map((entry) => h('div', { class: 'blocked-row' },
    h('span', { text: entry.name }),
    button('Unblock', 'link', () => unblockPerson(entry)))));

  const buddy = me.lastBuddy;
  const line = $('#last-buddy');
  line.hidden = !buddy;
  if (buddy) {
    line.replaceChildren(
      `Your last swap was with ${buddy.name}. Something wrong? `,
      safetyLinks({ userId: buddy.userId }, buddy.name, buddy.blocked));
  }

  $('#signed-in-as').textContent = `Signed in as ${me.email || me.phone}.`;
  const email = config.operator.supportEmail;
  $('#support-contact').replaceChildren(...(email ? [' · ', h('a', { href: `mailto:${email}`, text: 'Contact us' })] : []));
}

// ---------- home: your swap ----------

function arrivalText(at) {
  const mins = minutesUntil(at);
  return mins <= 1 ? 'arriving now' : `about ${mins} min away`;
}

// What to say to the person who just ended a swap that didn't work out.
function reroutedToast(result) {
  if (!result.buddy) return 'Thanks for letting us know.';
  return result.rerouted === 'matched'
    ? `No Kudos for this one. ${result.buddy} has been sent on to another spot.`
    : `No Kudos for this one. ${result.buddy} has been told and is now first in line for the next spot.`;
}

async function completeSwap(spot) {
  try {
    const result = await send('POST', `/api/spots/${spot.id}/complete`);
    if (!result.swapped) toast('Your announcement has ended.');
    await refresh();
  } catch (err) {
    fail(err);
  }
}

async function cancelAnnouncement(spot) {
  try {
    const result = await send('POST', `/api/spots/${spot.id}/cancel`);
    if (result.buddy) toast(reroutedToast(result));
    await refresh();
  } catch (err) {
    fail(err);
  }
}

// The leaver's side of "someone else took the spot".
async function leaverReportsLost(spot, reason) {
  try {
    const result = await send('POST', `/api/spots/${spot.id}/lost`, { reason });
    ui.lostPanel = null;
    toast(reroutedToast(result));
    await refresh();
  } catch (err) {
    fail(err);
  }
}

// The taker's side: they arrived and the spot was gone.
async function takerReportsLost(spot) {
  try {
    await send('POST', `/api/spots/${spot.id}/lost`, { reason: 'unknown' });
    ui.lostPanel = null;
    openConnect({
      intro: 'rerouting',
      banner: {
        tone: 'warn',
        title: 'Sorry about that',
        body: "No Kudos for this swap. You've been moved to the front of the line.",
      },
    });
    await refresh();
  } catch (err) {
    fail(err);
  }
}

async function cancelRequest() {
  try {
    await send('POST', '/api/requests/cancel');
    if (currentView === 'connect') closeConnect();
    await refresh();
  } catch (err) {
    fail(err);
  }
}

async function claimSpot(spot) {
  try {
    await send('POST', `/api/spots/${spot.id}/claim`);
    await refresh();
    window.scrollTo(0, 0);
  } catch (err) {
    fail(err);
    refresh();
  }
}

function lostPanel(spot, role) {
  const close = () => {
    ui.lostPanel = null;
    renderApp();
  };
  if (role === 'taker') {
    return h('div', { class: 'panel' },
      h('p', { text: 'Was someone else in the spot when you got there?' }),
      h('p', { class: 'muted small', text: "No Kudos are awarded for this swap. We'll look for another spot straight away, and you go to the front of the line." }),
      h('div', { class: 'card-actions' },
        button('Yes — find me another', 'primary', () => takerReportsLost(spot)),
        button('Never mind', '', close))
    );
  }
  const name = `lost-${spot.id}`;
  const panel = h('div', { class: 'panel' },
    h('p', { text: 'Who took the spot?' }),
    h('label', { class: 'check' },
      h('input', { type: 'radio', name, value: 'non-app', checked: true }),
      h('span', { text: "A driver who isn't on SpotSwap" })),
    h('label', { class: 'check' },
      h('input', { type: 'radio', name, value: 'app-user' }),
      h('span', { text: `A different SpotSwap driver, not ${spot.claimerName}` })),
    h('p', { class: 'muted small', text: `No Kudos are awarded for this swap. ${spot.claimerName} will be told right away and moved to the front of the line.` })
  );
  panel.append(h('div', { class: 'card-actions' },
    button('Cancel this swap', 'primary', () => leaverReportsLost(spot, panel.querySelector('input:checked').value)),
    button('Never mind', '', close)));
  return panel;
}

// Your own announcement.
function leaverCard(spot) {
  const matched = spot.status === 'claimed';
  const card = h('div', { class: `card mine${spot.mode === 'warming' ? ' warming' : ''}` },
    h('div', { class: 'eyebrow', text: "You're leaving" }),
    h('div', { class: 'car' }, spot.car, matched ? h('span', { class: 'badge claimed', text: 'matched' }) : null),
    h('div', { class: 'size', text: `Frees a ${sizeText(spot)}` }),
    h('div', { class: 'when', text: whenText(spot) }),
    h('div', { class: 'loc', text: `📍 Where you marked it on the map${spot.note ? ` — ${spot.note}` : ''}` }),
    h('div', { class: 'buddy', text: matched
      ? `🚗 ${spot.claimerName} ${kudos(spot.claimerKudos)} is your swap buddy — ${arrivalText(spot.claimerArriveAt)}${spot.claimerLiveEta ? ', live' : ''}`
      : 'Waiting for a swap buddy…' })
  );
  if (ui.lostPanel === spot.id && matched) {
    card.append(lostPanel(spot, 'leaver'));
  } else if (matched) {
    card.append(h('div', { class: 'card-actions' },
      button('✅ Handoff done', 'primary', () => completeSwap(spot)),
      button('Someone else took it', '', () => { ui.lostPanel = spot.id; renderApp(); }),
      button('Cancel', '', () => cancelAnnouncement(spot))));
    card.append(safetyLinks({ spotId: spot.id }, spot.claimerName));
  } else {
    card.append(h('div', { class: 'card-actions' },
      button("I've left", '', () => completeSwap(spot)),
      button('Cancel', '', () => cancelAnnouncement(spot))));
  }
  return card;
}

function searchedFrom(request) {
  return request.usesSavedPin ? 'your pin' : 'where you searched';
}

// The spot you've been matched with. You get its exact place and the note.
function takerCard(spot, request) {
  const distance = distanceText(request.spotDistanceBlocks, request.spotDirection, searchedFrom(request), false);
  const card = h('div', { class: `card mine${spot.mode === 'warming' ? ' warming' : ''}` },
    h('div', { class: 'eyebrow' }, "You're taking a spot",
      request.rerouted ? h('span', { class: 'badge', text: 'rerouted' }) : null),
    h('div', { class: 'car' }, `Look for: ${spot.car}`),
    h('div', { class: 'size', text: `${spot.ownerName} ${kudos(spot.ownerKudos)} · ${sizeText(spot)}` }),
    fitBadge(spot),
    h('div', { class: 'when', text: whenText(spot) }),
    h('div', { class: 'loc', text: `📍 ${capitalize(distance)}${spot.note ? ` — ${spot.note}` : ''}` })
  );
  if (ui.lostPanel === spot.id) {
    card.append(lostPanel(spot, 'taker'));
  } else {
    card.append(h('div', { class: 'card-actions' },
      button("✅ I'm parked", 'primary', () => completeSwap(spot)),
      button('Show on map', '', () => openConnect({ intro: 'resume' })),
      button('It was taken', '', () => { ui.lostPanel = spot.id; renderApp(); }),
      button('Cancel', '', cancelRequest)));
    card.append(safetyLinks({ spotId: spot.id }, spot.ownerName));
  }
  return card;
}

function queueText(request) {
  return request.queuePosition === 1 ? "You're first in line" : `You're #${request.queuePosition} in line`;
}

function arrivalNote(request) {
  if (!request.preArrival) return '';
  return ` Arriving around ${fmtTime(request.arriveAt)}${request.liveEta ? ', updated live from your location' : ''}.`;
}

// A request that hasn't been matched yet.
function waitingCard(request) {
  const scheduled = request.status === 'scheduled';
  const where = request.usesSavedPin ? 'near your pin' : 'near the place you chose';
  return h('div', { class: 'card mine' },
    h('div', { class: 'eyebrow' }, scheduled ? 'Request on hold' : 'Looking for a spot',
      request.priority ? h('span', { class: 'badge', text: 'priority' }) : null),
    h('div', { class: 'when', text: scheduled
      ? `We'll start looking ${request.liveEta ? `once you're ${request.leadMinutes} minutes away` : `at ${fmtTime(request.activeAt)}`}.${arrivalNote(request)}`
      : `${queueText(request)} ${where}.${arrivalNote(request)}` }),
    h('div', { class: 'card-actions' },
      button('See progress', 'primary', () => openConnect({ intro: 'resume' })),
      button('Cancel request', '', cancelRequest))
  );
}

// ---------- home: the list and its map ----------

function feedCard(spot) {
  const matchedElsewhere = appState.request && appState.request.status === 'matched';
  const card = h('div', { class: `card${spot.mode === 'warming' ? ' warming' : ''}${spot.fit === 'too-big' ? ' dim' : ''}`, 'data-spot': spot.id },
    h('div', { class: 'car' }, spot.car, spot.status === 'claimed' ? h('span', { class: 'badge claimed', text: 'taken' }) : null),
    h('div', { class: 'size', text: `${spot.ownerName} ${kudos(spot.ownerKudos)} · ${sizeText(spot)}` }),
    fitBadge(spot),
    h('div', { class: 'when', text: whenText(spot) }),
    h('div', { class: 'loc', text: `📍 ${capitalize(distanceText(spot.distanceBlocks, spot.direction, 'your pin', true))}` })
  );
  if (spot.status !== 'claimed' && spot.fit !== 'too-big' && !matchedElsewhere) {
    card.append(h('div', { class: 'card-actions' }, button("🚗 I'll take it", 'primary', () => claimSpot(spot))));
  }
  card.append(safetyLinks({ spotId: spot.id }, spot.ownerName));
  return card;
}

function renderHeader() {
  const v = me.vehicle;
  // replaceChildren() would print a null as the word "null", so build the list first.
  const parts = [`${me.name} · ${kudos(me.kudos)} Kudos`];
  if (me.pro) parts.push(h('span', { class: 'badge pro', text: 'Pro' }));
  parts.push(` · ${v.label} (${classLabel(v.sizeClass)}, ${ft(v.lengthM)}) · #${me.neighborhood}`);
  $('#me-label').replaceChildren(...parts);
  $('#btn-pro').textContent = me.pro ? 'Pro is on — turn off' : 'Try Pro';
}

// Tapping a spot on the map takes you to its card in the list.
function showCardFor(spotId) {
  const card = document.querySelector(`#spot-list [data-spot="${CSS.escape(spotId)}"]`);
  if (!card) return;
  card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  card.classList.add('flash');
  setTimeout(() => card.classList.remove('flash'), 1600);
}

function renderHomeMap(visible, mine, matchedSpot) {
  const view = {
    pin: me.pin,
    radiusMeters: me.anyDistance ? null : me.radiusBlocks * config.metersPerBlock,
    spots: visible.map((s) => ({
      id: s.id,
      pos: s.pos,
      approximate: s.approximate,
      fit: s.fit,
      taken: s.status === 'claimed',
      label: `${s.car}, ${distanceText(s.distanceBlocks, s.direction, 'your pin', true)}`,
    })),
    onSpot: showCardFor,
    target: matchedSpot ? matchedSpot.pos : null,
    mine: mine ? mine.pos : null,
    frame: me.anyDistance ? 'all' : null,
  };
  // Aim the map when it first appears and when the area changes; otherwise
  // leave it wherever the person has moved it to.
  const key = JSON.stringify([me.pin, me.radiusBlocks, me.anyDistance]);
  if (key !== homeMapKey) {
    homeMapKey = key;
    SpotMap.show($('#home-map'), view);
  } else {
    SpotMap.update(view);
  }
}

function renderApp() {
  if (currentView !== 'app' || !me) return;
  renderNotice();
  renderAccount();

  const mine = appState.spots.find((s) => s.isMine);
  const request = appState.request;
  const matchedSpot = request && request.status === 'matched' ? appState.spots.find((s) => s.id === request.spotId) : null;
  const others = appState.spots.filter((s) => !s.isMine && !s.claimedByMe);

  const requestBox = $('#my-request-card');
  requestBox.hidden = !request;
  requestBox.replaceChildren();
  if (matchedSpot) requestBox.append(takerCard(matchedSpot, request));
  else if (request) requestBox.append(waitingCard(request));

  const spotBox = $('#my-spot-card');
  spotBox.hidden = !mine;
  spotBox.replaceChildren();
  if (mine) spotBox.append(leaverCard(mine));

  $('#btn-request').hidden = !!request;
  $('#btn-announce').hidden = !!mine;

  $('#area-summary').textContent = me.anyDistance
    ? `📍 Any distance from your pin, up to about ${config.horizonBlocks} blocks`
    : `📍 Within ${blocksText(me.radiusBlocks)} of your pin`;
  $('#any-distance').checked = me.anyDistance;

  const hideTooSmall = $('#hide-too-small').checked;
  const tooSmall = (s) => hideTooSmall && s.fit === 'too-big';
  const tooFar = (s) => !me.anyDistance && !s.inRange;
  const visible = others.filter((s) => !tooSmall(s) && !tooFar(s));
  const hiddenFar = others.filter(tooFar).length;
  const hiddenSmall = others.filter((s) => !tooFar(s) && tooSmall(s)).length;

  const list = $('#spot-list');
  list.replaceChildren();
  if (visible.length) {
    visible.forEach((s) => list.append(feedCard(s)));
  } else {
    list.append(h('p', { class: 'muted', text: hiddenFar || hiddenSmall
      ? 'No spots that suit you right now.'
      : 'No spots opening right now. Announcements appear here live.' }));
  }

  const count = (n) => `${n} spot${n === 1 ? '' : 's'}`;
  const notes = [];
  if (hiddenFar) notes.push(`${count(hiddenFar)} farther than ${blocksText(me.radiusBlocks)} from your pin`);
  if (hiddenSmall) notes.push(`${count(hiddenSmall)} too small for your ${me.vehicle.make} ${me.vehicle.model}`);
  $('#hidden-note').hidden = !notes.length;
  $('#hidden-note').textContent = `Hidden: ${notes.join(', and ')}.`;

  renderHomeMap(visible, mine, matchedSpot);
}

$('#hide-too-small').addEventListener('change', (e) => {
  localStorage.setItem(HIDE_KEY, e.target.checked ? '1' : '0');
  renderApp();
});

// "I don't mind walking" is saved with the account, because matching uses it too.
$('#any-distance').addEventListener('change', async (e) => {
  try {
    const { user } = await send('PUT', '/api/me/area', {
      pin: me.pin,
      radiusBlocks: me.radiusBlocks,
      anyDistance: e.target.checked,
    });
    me = user;
    await refresh();
  } catch (err) {
    fail(err);
    renderApp();
  }
});

$('#btn-edit-area').addEventListener('click', () => openArea(true));
$('#btn-request').addEventListener('click', openRequest);
$('#btn-announce').addEventListener('click', openAnnounce);

for (const back of document.querySelectorAll('[data-back]')) {
  back.addEventListener('click', () => {
    show('app');
    renderApp();
  });
}

// ---------- leaving a spot ----------

function announceView() {
  return {
    pin: ui.announcePos,
    pinKind: 'car',
    draggable: true,
    onPick: (position) => {
      ui.announcePos = position;
      SpotMap.update(announceView());
    },
  };
}

async function openAnnounce() {
  const form = $('#announce-form');
  form.reset();
  // Most people park near where they live, so start at the saved pin.
  ui.announcePos = me.pin;
  $('#warming-label').textContent = `🔥 I'm warming up — leaving in about ${config.gracePeriodMinutes} minutes`;
  $('#announce-time').hidden = true;
  $('#announce-where').textContent = '📍 Drag the pin, or tap the map, to mark where the car is.';
  $('#announce-size').textContent =
    `Your ${me.vehicle.label} frees a ${classLabel(me.vehicle.sizeClass)} spot (about ${ft(me.vehicle.lengthM)}), so it will be offered to cars that size or smaller.`;
  show('announce');
  renderLocationNotes();
  await SpotMap.show($('#announce-map'), announceView());
  // With standing permission, there is no need to make them tap the button.
  if (Locator.mode() === 'always' && currentView === 'announce') $('#btn-announce-locate').click();
}

$('#btn-announce-locate').addEventListener('click', (e) => locate(e.currentTarget, (position) => {
  ui.announcePos = position;
  SpotMap.update(announceView());
  SpotMap.centerOn(position, 17);
}));

$('#announce-form').addEventListener('change', (e) => {
  const scheduled = e.currentTarget.elements.mode.value === 'scheduled';
  $('#announce-time').hidden = !scheduled;
  e.currentTarget.elements.time.required = scheduled;
});

$('#announce-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target.elements;
  const payload = { mode: form.mode.value, pos: ui.announcePos, note: form.note.value };
  if (payload.mode === 'scheduled') {
    const [hours, minutes] = form.time.value.split(':').map(Number);
    const leaving = new Date();
    leaving.setHours(hours, minutes, 0, 0);
    if (leaving.getTime() <= Date.now()) leaving.setDate(leaving.getDate() + 1);
    payload.leavingAt = leaving.getTime();
  }
  try {
    const { spot } = await send('POST', '/api/spots', payload);
    show('app');
    await refresh();
    toast(spot.status === 'claimed'
      ? `${spot.claimerName} was already waiting and is on the way.`
      : 'Announced. Neighbors whose cars fit can see roughly where it is.');
  } catch (err) {
    fail(err);
  }
});

// ---------- requesting a spot ----------

function requestCenter() {
  const where = $('#request-form').elements.where.value;
  return where === 'pin' ? me.pin : ui.requestCenter || me.pin;
}

function requestView() {
  const form = $('#request-form').elements;
  const elsewhere = form.where.value === 'other';
  return {
    pin: requestCenter(),
    draggable: elsewhere,
    onPick: elsewhere ? (position) => {
      ui.requestCenter = position;
      drawRequest(false);
    } : null,
    radiusMeters: form.anyDistance.checked ? null : me.radiusBlocks * config.metersPerBlock,
  };
}

function drawRequest(reframe) {
  const form = $('#request-form').elements;
  const place = { pin: 'your pin', here: 'where you are now', other: 'the place you picked' }[form.where.value];
  $('#request-where').textContent = form.anyDistance.checked
    ? `📍 Any distance from ${place}, up to about ${config.horizonBlocks} blocks`
    : `📍 Within ${blocksText(me.radiusBlocks)} of ${place}`;

  const later = form.when.value === 'later';
  $('#prearrival').hidden = !(later && me.pro);
  $('#pro-upsell').hidden = !(later && !me.pro);
  $('#request-form').querySelector('button[type=submit]').disabled = later && !me.pro;
  $('#eta-note').textContent = Locator.mode() === 'always'
    ? 'Location access is Always, so this keeps updating from your location while the request and SpotSwap are both open.'
    : 'Type it in, or estimate it once from where you are.';
  SpotMap.update(requestView(), { frame: reframe, animate: true });
}

async function openRequest() {
  const form = $('#request-form');
  form.reset();
  ui.requestCenter = null;
  form.elements.anyDistance.checked = me.anyDistance;
  form.elements.arriveIn.max = config.maxArriveMinutes;
  form.elements.lead.replaceChildren(
    new Option('right away', 0),
    ...config.leadMinutesOptions.slice().sort((a, b) => b - a).map((m) => new Option(`when I'm ${m} minutes away`, m))
  );
  show('request');
  renderLocationNotes();
  $('#request-form').elements.where.forEach((radio) => {
    if (radio.value === 'here') radio.closest('label').hidden = !Locator.source();
  });
  await SpotMap.show($('#request-map'), requestView());
  drawRequest(false);
}

$('#request-form').addEventListener('change', async (e) => {
  const form = e.currentTarget.elements;
  if (e.target.name === 'where') {
    if (form.where.value === 'here') {
      // "Based on where I am": one reading, taken now.
      try {
        const fix = await Locator.once();
        ui.requestCenter = { lat: fix.lat, lng: fix.lng };
      } catch (err) {
        form.where.value = 'pin';
        toast(err.message);
      }
    } else if (form.where.value === 'other' && !ui.requestCenter) {
      ui.requestCenter = me.pin;
    }
    drawRequest(true);
    return;
  }
  drawRequest(e.target.name === 'anyDistance');
});

$('#btn-eta-estimate').addEventListener('click', async (e) => {
  let from = null;
  if (!await locate(e.currentTarget, (position) => { from = position; })) return;
  const minutes = Math.max(1, minutesAway(from, requestCenter()));
  $('#request-form').elements.arriveIn.value = minutes;
  $('#eta-note').textContent = `About ${minutes} minute${minutes === 1 ? '' : 's'} from where you are now. That's an estimate — change it if you know better.`;
});

$('#btn-try-pro').addEventListener('click', () => setPro(true));

async function setPro(on) {
  try {
    const { user } = await send('PUT', '/api/me/pro', { pro: on });
    me = user;
    renderHeader();
    if (currentView === 'request') drawRequest(false);
    toast(on ? 'Pro is on. Nothing is charged in this prototype.' : 'Pro is off.');
  } catch (err) {
    fail(err);
  }
}

$('#btn-pro').addEventListener('click', () => setPro(!me.pro));

$('#request-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target.elements;
  const payload = { anyDistance: form.anyDistance.checked };
  if (form.where.value !== 'pin' && ui.requestCenter) payload.center = ui.requestCenter;
  if (form.when.value === 'later') {
    payload.arriveInMinutes = Number(form.arriveIn.value);
    payload.startWhenMinutesAway = Number(form.lead.value);
  }

  // Show the search while the request is being made, not after.
  openConnect({ intro: 'looking', pending: true });
  try {
    await send('POST', '/api/requests', payload);
    await refresh();
    if (ui.connect) ui.connect.pending = false;
    renderConnect();
  } catch (err) {
    ui.connect = null;
    show('request');
    await SpotMap.show($('#request-map'), requestView());
    drawRequest(false);
    fail(err);
  }
});

// ---------- being connected ----------

const LOOKING_LINES = [
  'Looking at who is about to leave…',
  'Checking which spots fit your car…',
  'Lining you up with a neighbor…',
];

function closeConnect() {
  const shownNotice = ui.connect && ui.connect.noticeId;
  ui.connect = null;
  show('app');
  // A notice that was shown on the connecting screen has been read.
  if (shownNotice && appState.notice && appState.notice.id === shownNotice) dismissNotice();
  renderApp();
}

// intro: 'looking' for a new request, 'rerouting' after losing a spot,
// 'resume' when coming back to a request already in progress.
function openConnect({ intro, banner, pending, noticeId }) {
  ui.connect = {
    intro,
    banner: banner || null,
    noticeId: noticeId || null,
    pending: !!pending,
    revealAt: intro === 'resume' ? 0 : Date.now() + MIN_CONNECT_MS,
    mapSpot: null, // which spot the real map is currently showing
  };
  show('connect');

  // Re-render as the status lines change and when the minimum wait is over.
  for (let i = 1; i * 900 < MIN_CONNECT_MS; i++) connectTimers.push(setTimeout(renderConnect, i * 900));
  connectTimers.push(setTimeout(renderConnect, MIN_CONNECT_MS + 40));
  renderConnect();
}

// While searching: the illustration. Once matched: the real map.
function showConnectStage(matchedSpot, request) {
  $('#connect-searching').hidden = !!matchedSpot;
  $('#connect-map').hidden = !matchedSpot;
  if (!matchedSpot) {
    ui.connect.mapSpot = null;
    if (!animation) animation = new ConnectingAnimation($('#connect-anim'));
    animation.start();
    return;
  }
  animation?.stop();
  if (ui.connect.mapSpot !== matchedSpot.id) {
    ui.connect.mapSpot = matchedSpot.id;
    SpotMap.show($('#connect-map'), { pin: request.center, target: matchedSpot.pos });
  }
}

function connectedCard(spot, request) {
  const distance = distanceText(request.spotDistanceBlocks, request.spotDirection, searchedFrom(request), false);
  return h('div', { class: `card mine${spot.mode === 'warming' ? ' warming' : ''}` },
    h('div', { class: 'car' }, `Look for: ${spot.car}`),
    h('div', { class: 'size', text: sizeText(spot) }),
    fitBadge(spot),
    h('div', { class: 'when', text: whenText(spot) }),
    h('div', { class: 'loc', text: `📍 ${capitalize(distance)}${spot.note ? ` — ${spot.note}` : ''}` })
  );
}

function renderConnect() {
  if (currentView !== 'connect' || !ui.connect) return;
  const state = ui.connect;
  const request = appState.request;
  const title = $('#connect-title');
  const sub = $('#connect-sub');
  const result = $('#connect-result');
  const actions = $('#connect-actions');

  const bannerBox = $('#connect-banner');
  bannerBox.hidden = !state.banner;
  if (state.banner) {
    bannerBox.className = `notice ${state.banner.tone}`;
    bannerBox.replaceChildren(h('strong', { text: state.banner.title }), h('p', { text: state.banner.body }));
  }

  const keepBrowsing = button('Keep browsing', '', closeConnect);
  const cancel = button('Cancel request', '', cancelRequest);
  result.hidden = true;
  result.replaceChildren();

  const elapsed = MIN_CONNECT_MS - (state.revealAt - Date.now());
  if (state.pending || Date.now() < state.revealAt) {
    showConnectStage(null, request);
    title.textContent = state.intro === 'rerouting' ? 'Finding you another spot…' : 'Finding you a spot…';
    sub.textContent = LOOKING_LINES[Math.min(LOOKING_LINES.length - 1, Math.max(0, Math.floor(elapsed / 900)))];
    actions.replaceChildren(state.pending ? '' : cancel);
    return;
  }

  if (!request) {
    closeConnect(); // finished, cancelled or expired while this screen was open
    return;
  }

  const spot = request.status === 'matched' ? appState.spots.find((s) => s.id === request.spotId) : null;
  showConnectStage(spot, request);
  if (spot) {
    title.textContent = request.rerouted ? 'Rerouted — you have a new spot' : 'Connected!';
    sub.textContent = `Your swap buddy is ${spot.ownerName} ${kudos(spot.ownerKudos)}. The P marks exactly where the car is. Tap “I'm parked” once you're in.`;
    result.hidden = false;
    result.append(connectedCard(spot, request));
    actions.replaceChildren(button('Got it', 'primary', closeConnect));
    return;
  }

  if (request.status === 'scheduled') {
    const lead = request.leadMinutes;
    title.textContent = request.liveEta ? `We'll start looking when you're ${lead} minutes away` : `We'll start looking at ${fmtTime(request.activeAt)}`;
    sub.textContent = request.liveEta
      ? `Right now you're about ${minutesUntil(request.arriveAt)} minutes away, going by your location. Keep SpotSwap open so that keeps updating — if you close it, we'll go by the last estimate.`
      : `That is when you should be about ${lead} minutes away. You don't need to keep this screen open.`;
  } else {
    const where = request.usesSavedPin ? 'near your pin' : 'near the place you chose';
    title.textContent = request.priority ? "You're next — priority" : queueText(request);
    sub.textContent = request.priority
      ? "Nothing that fits is open this minute. Because you lost a spot, you're ahead of everyone else for the next one."
      : `Nothing that fits is open this minute ${where}. We'll connect you the moment something is.`;
  }
  actions.replaceChildren(keepBrowsing, cancel);
}

// ---------- account ----------

$('#btn-edit-profile').addEventListener('click', () => openProfile(true));

$('#btn-logout').addEventListener('click', () => signOut());

async function signOut() {
  try {
    await send('POST', '/api/auth/logout');
  } catch {
    /* signing out locally is what matters */
  }
  signOutLocal();
}

async function deleteAccount() {
  if (!confirm('Delete your account? This removes your profile, vehicle, pin, Kudos and anything you have in progress. It cannot be undone.')) {
    return;
  }
  try {
    await api('/api/me', { method: 'DELETE' });
    Locator.setMode('ask'); // the account is gone, and so is what it allowed on this device
    signOutLocal();
    toast('Your account has been deleted.');
  } catch (err) {
    fail(err);
  }
}

$('#btn-delete').addEventListener('click', deleteAccount);
// A suspended account keeps these two.
$('#btn-suspended-logout').addEventListener('click', signOut);
$('#btn-suspended-delete').addEventListener('click', deleteAccount);

// ---------- keeping the screen current ----------

// A spot being lost reroutes the taker automatically, so show them.
function reactToNotice() {
  const notice = appState.notice;
  const firstLoad = ui.seenNoticeId === undefined;
  if (!notice) {
    ui.seenNoticeId = null;
    return;
  }
  if (notice.id === ui.seenNoticeId) return;
  ui.seenNoticeId = notice.id;
  const lostMySpot = notice.role === 'taker' && (notice.kind === 'spot-lost' || notice.kind === 'swap-cancelled');
  if (!firstLoad && lostMySpot && appState.request && ['app', 'connect'].includes(currentView)) {
    openConnect({ intro: 'rerouting', banner: noticeText(notice), noticeId: notice.id });
  }
}

function renderCurrent() {
  if (currentView === 'app') renderApp();
  else if (currentView === 'connect') renderConnect();
}

let inFlight = null;
let queued = null;

async function loadState() {
  try {
    const state = await api('/api/state');
    me = state.user;
    appState = state;
    renderHeader();
    syncLiveEta();
    reactToNotice();
    renderCurrent();
  } catch (err) {
    if (me) fail(err);
  }
}

// Fetches fresh state. A call made while one is already running waits for a
// new fetch that starts afterwards, so callers never get stale data.
function refresh() {
  if (!me) return Promise.resolve();
  if (!inFlight) {
    inFlight = loadState().finally(() => { inFlight = null; });
    return inFlight;
  }
  if (!queued) {
    queued = inFlight.then(() => {
      queued = null;
      return refresh();
    });
  }
  return queued;
}

// Live updates: a single-use ticket opens the stream, so the session token
// never appears in a URL. On any error we fetch a new ticket and reconnect.
async function connectStream() {
  clearTimeout(streamRetry);
  stream?.close();
  stream = null;
  if (!('EventSource' in window) || !me) return;
  const retry = () => {
    stream?.close();
    stream = null;
    if (me) streamRetry = setTimeout(connectStream, 5000);
  };
  try {
    const { ticket } = await send('POST', '/api/stream-ticket');
    stream = new EventSource(`/api/stream?ticket=${encodeURIComponent(ticket)}`);
    stream.addEventListener('update', refresh);
    stream.onerror = retry;
  } catch {
    retry();
  }
}

async function enterApp() {
  show('app');
  renderHeader();
  $('#grace-note').textContent =
    `"Warming up" gives you a ${config.gracePeriodMinutes}-minute window; announcements delete themselves when they expire.`;
  $('#hide-too-small').checked = localStorage.getItem(HIDE_KEY) !== '0';
  renderLocationSettings();
  await refresh();
  if (!pollTimer) {
    connectStream();
    pollTimer = setInterval(refresh, POLL_MS);
    tickTimer = setInterval(renderCurrent, 15 * 1000); // keeps countdowns moving
  }
}

async function boot() {
  try {
    config = await api('/api/config');
    catalog = (await api('/api/vehicles')).vehicles;
  } catch {
    /* defaults stand; the profile form still works without suggestions */
  }
  SpotMap.init(config.map);
  renderCatalogLists();
  renderSignIn();
  if (token) {
    try {
      me = (await api('/api/me')).user;
    } catch {
      me = null;
    }
  }
  route();
}

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

boot();
