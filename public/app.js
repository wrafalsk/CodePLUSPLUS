'use strict';

// The session token is the only thing kept on the device. The standalone demo
// swaps in sessionStorage so that each browser tab can be a different person.
const sessionStore = window.SPOTSWAP_SESSION_STORAGE || window.localStorage;
const TOKEN_KEY = 'spotswap.token';
const HIDE_KEY = 'spotswap.hideTooSmall';
// The live stream delivers changes instantly; polling is a fallback.
const POLL_MS = 30 * 1000;
const FT_PER_M = 3.28084;
// The connecting screen doubles as a loading screen: even an instant match is
// held back this long, so the search is something you can see happen.
const MIN_CONNECT_MS = 2800;
const CONNECT_SPAN = 4.6; // blocks shown across on the connecting screen
const ARRIVE_OPTIONS = [10, 15, 20, 30, 45, 60];
const VIEWS = ['auth', 'profile', 'area', 'app', 'announce', 'request', 'connect'];

const $ = (sel) => document.querySelector(sel);

let token = sessionStore.getItem(TOKEN_KEY);
let me = null;
let config = { gracePeriodMinutes: 15, sizeClasses: [], leadMinutesOptions: [], maxRadiusBlocks: 10, grid: null };
let catalog = [];
let appState = { spots: [], request: null, notice: null };
let currentView = 'auth';
let pendingEmail = '';
let pollTimer = null;
let tickTimer = null;
let stream = null;
let streamRetry = null;
let lookupTimer = null;

const maps = {}; // GridMap instances, created once the grid is known
const ui = {
  areaPin: null, // the pin being edited on the parking-area screen
  areaLabel: '',
  announcePos: null,
  announceLabel: '',
  requestCenter: null, // a one-off place to search around
  requestLabel: '',
  lostPanel: null, // id of the spot whose "someone else took it" panel is open
  seenNoticeId: undefined, // undefined until the first state has loaded
  connect: null, // { revealAt, intro, banner, pending } while the connecting screen is up
};
let connectTimers = [];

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

function whereText(spot) {
  return `📍 ${spot.locationLabel}${spot.note ? ` — ${spot.note}` : ''}`;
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
  $('#me-label').hidden = !['app', 'announce', 'request', 'connect'].includes(view);
  if (view !== 'connect') {
    maps.connect?.stop();
    connectTimers.forEach(clearTimeout);
    connectTimers = [];
  }
  window.scrollTo(0, 0);
}

function stopLive() {
  clearInterval(pollTimer);
  clearInterval(tickTimer);
  clearTimeout(streamRetry);
  pollTimer = tickTimer = null;
  stream?.close();
  stream = null;
}

function signOutLocal() {
  sessionStore.removeItem(TOKEN_KEY);
  token = null;
  me = null;
  pendingEmail = '';
  appState = { spots: [], request: null, notice: null };
  ui.seenNoticeId = undefined;
  ui.connect = null;
  stopLive();
  $('#email-form').reset(); // don't leave the address behind on a shared device
  showEmailStep();
  show('auth');
}

// Decides which screen a signed-in person belongs on.
function route() {
  if (!me) {
    showEmailStep();
    show('auth');
  } else if (!me.name || !me.neighborhood || !me.vehicle) {
    openProfile(false);
  } else if (!me.pin) {
    openArea(false);
  } else {
    enterApp();
  }
}

// ---------- sign in ----------

function showEmailStep() {
  $('#email-form').hidden = false;
  $('#code-form').hidden = true;
  $('#code-form').reset();
  $('#dev-code').hidden = true;
}

$('#email-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = new FormData(e.target).get('email').trim();
  try {
    const { devCode } = await send('POST', '/api/auth/request', { email });
    pendingEmail = email;
    $('#code-email').textContent = email;
    $('#email-form').hidden = true;
    $('#code-form').hidden = false;
    const codeInput = $('#code-form').elements.code;
    if (devCode) {
      // Only sent by a server running in dev mode (or by the standalone demo).
      $('#dev-code').textContent = `Email delivery is off in this demo, so here is your code: ${devCode}`;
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
    const result = await send('POST', '/api/auth/verify', { email: pendingEmail, code });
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

// ---------- maps ----------

function buildMaps() {
  if (!config.grid || maps.area) return;
  maps.area = new GridMap($('#area-map'), config.grid);
  maps.announce = new GridMap($('#announce-map'), config.grid, { pinColor: '--accent' });
  maps.request = new GridMap($('#request-map'), config.grid);
  maps.connect = new GridMap($('#connect-map'), config.grid, { streetWidth: 0.3 });
}

// Turns a tap on a map into a street location and its block-level name.
async function describe(raw) {
  const query = new URLSearchParams({ x: raw.x.toFixed(2), y: raw.y.toFixed(2) });
  return api(`/api/grid/describe?${query}`);
}

window.addEventListener('resize', () => {
  const map = { area: maps.area, announce: maps.announce, request: maps.request, connect: maps.connect }[currentView];
  if (map && !map.raf) map.draw();
});

// ---------- setup step 2: where you want to park ----------

function radiusText(blocks) {
  return `Within ${blocksText(blocks)} — about a ${blocks}-minute walk.`;
}

function drawArea() {
  const form = $('#area-form').elements;
  const any = form.anyDistance.checked;
  maps.area.pin = ui.areaPin;
  maps.area.radius = any ? Infinity : Number(form.radius.value);
  maps.area.draw();
  form.radius.disabled = any;
  $('#area-radius-text').textContent = any
    ? 'Any distance — you will be offered spots across the whole neighborhood.'
    : radiusText(Number(form.radius.value));
  $('#area-where').textContent = ui.areaPin ? `📍 ${ui.areaLabel}` : 'Tap the map to drop your pin.';
}

function openArea(editing) {
  const form = $('#area-form').elements;
  ui.areaPin = me.pin;
  ui.areaLabel = me.pinLabel;
  form.radius.max = config.maxRadiusBlocks;
  form.radius.value = me.radiusBlocks;
  form.anyDistance.checked = me.anyDistance;
  $('#btn-area-cancel').hidden = !editing;
  show('area');
  maps.area.onPick = async (raw) => {
    try {
      const { pos, label } = await describe(raw);
      ui.areaPin = pos;
      ui.areaLabel = label;
      drawArea();
    } catch (err) {
      fail(err);
    }
  };
  drawArea();
}

$('#area-form').addEventListener('input', drawArea);

$('#area-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!ui.areaPin) {
    toast('Tap the map to drop your pin first.');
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

function leavingSpotPhrase(n) {
  return n.location ? `the spot on ${n.location}` : 'the spot';
}

// Words for the one thing that most recently happened to this person.
function noticeText(n) {
  const next = n.rerouted === 'matched'
    ? "We've already lined up another spot for you."
    : "You're now first in line for the next spot that fits.";
  switch (n.kind) {
    case 'swap-completed':
      return {
        tone: 'ok',
        title: 'Swap complete — +1 Kudos',
        body: `You and ${n.buddy} pulled it off. You now have ${n.kudos} Kudos.`,
      };
    case 'spot-lost': {
      if (n.role === 'leaver') {
        return {
          tone: 'warn',
          title: `${n.buddy} couldn't get the spot`,
          body: `${n.buddy} reported that ${leavingSpotPhrase(n)} was taken before they could park. No Kudos for this one.`,
        };
      }
      const who = { 'non-app': "a driver who isn't on SpotSwap", 'app-user': 'a different SpotSwap driver' }[n.reason] || 'someone else';
      return {
        tone: 'warn',
        title: 'Your spot was taken',
        body: `${n.buddy} let us know that ${leavingSpotPhrase(n)} went to ${who}. No Kudos for this one. ${next}`,
      };
    }
    case 'swap-cancelled':
      if (n.role === 'leaver') {
        return {
          tone: 'warn',
          title: `${n.buddy} cancelled`,
          body: `Your spot on ${n.location} is on offer to other neighbors again.`,
        };
      }
      return {
        tone: 'warn',
        title: `${n.buddy} is no longer leaving`,
        body: `${capitalize(leavingSpotPhrase(n))} isn't opening up after all. ${next}`,
      };
    case 'swap-timed-out':
      return {
        tone: 'warn',
        title: 'Swap not confirmed',
        body: `Nobody confirmed your swap with ${n.buddy}, so no Kudos were awarded. Next time, tap “Handoff done” or “I'm parked”.`,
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
  box.replaceChildren(
    h('strong', { text: words.title }),
    h('p', { text: words.body }),
    button('Dismiss', 'link', dismissNotice)
  );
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
    h('div', { class: 'loc', text: whereText(spot) }),
    h('div', { class: 'buddy', text: matched
      ? `🚗 ${spot.claimerName} ${kudos(spot.claimerKudos)} is your swap buddy — ${arrivalText(spot.claimerArriveAt)}`
      : 'Waiting for a swap buddy…' })
  );
  if (ui.lostPanel === spot.id && matched) {
    card.append(lostPanel(spot, 'leaver'));
  } else if (matched) {
    card.append(h('div', { class: 'card-actions' },
      button('✅ Handoff done', 'primary', () => completeSwap(spot)),
      button('Someone else took it', '', () => { ui.lostPanel = spot.id; renderApp(); }),
      button('Cancel', '', () => cancelAnnouncement(spot))));
  } else {
    card.append(h('div', { class: 'card-actions' },
      button("I've left", '', () => completeSwap(spot)),
      button('Cancel', '', () => cancelAnnouncement(spot))));
  }
  return card;
}

// The spot you've been matched with.
function takerCard(spot, request) {
  const from = request.usesSavedPin ? 'your pin' : 'where you searched';
  const distance = request.spotDistanceBlocks < 0.5 ? `right by ${from}` : `${blocksText(request.spotDistanceBlocks)} from ${from}`;
  const card = h('div', { class: `card mine${spot.mode === 'warming' ? ' warming' : ''}` },
    h('div', { class: 'eyebrow' }, "You're taking a spot",
      request.rerouted ? h('span', { class: 'badge', text: 'rerouted' }) : null),
    h('div', { class: 'car' }, `Look for: ${spot.car}`),
    h('div', { class: 'size', text: `${spot.ownerName} ${kudos(spot.ownerKudos)} · ${sizeText(spot)}` }),
    fitBadge(spot),
    h('div', { class: 'when', text: whenText(spot) }),
    h('div', { class: 'loc', text: `${whereText(spot)} · ${distance}` })
  );
  if (ui.lostPanel === spot.id) {
    card.append(lostPanel(spot, 'taker'));
  } else {
    card.append(h('div', { class: 'card-actions' },
      button("✅ I'm parked", 'primary', () => completeSwap(spot)),
      button('It was taken', '', () => { ui.lostPanel = spot.id; renderApp(); }),
      button('Cancel', '', cancelRequest)));
  }
  return card;
}

function queueText(request) {
  return request.queuePosition === 1 ? "You're first in line" : `You're #${request.queuePosition} in line`;
}

// A request that hasn't been matched yet.
function waitingCard(request) {
  const scheduled = request.status === 'scheduled';
  return h('div', { class: 'card mine' },
    h('div', { class: 'eyebrow' }, scheduled ? 'Request scheduled' : 'Looking for a spot',
      request.priority ? h('span', { class: 'badge', text: 'priority' }) : null),
    h('div', { class: 'when', text: scheduled
      ? `We'll start looking at ${fmtTime(request.activeAt)}, for your arrival around ${fmtTime(request.arriveAt)}.`
      : `${queueText(request)} near ${request.centerLabel}.` }),
    h('div', { class: 'card-actions' },
      button('See progress', 'primary', () => openConnect({ intro: 'resume' })),
      button('Cancel request', '', cancelRequest))
  );
}

// ---------- home: the list ----------

function feedCard(spot) {
  const matchedElsewhere = appState.request && appState.request.status === 'matched';
  const distance = spot.distanceBlocks < 0.5 ? 'right by your pin' : `${blocksText(spot.distanceBlocks)} from your pin`;
  const card = h('div', { class: `card${spot.mode === 'warming' ? ' warming' : ''}${spot.fit === 'too-big' ? ' dim' : ''}` },
    h('div', { class: 'car' }, spot.car, spot.status === 'claimed' ? h('span', { class: 'badge claimed', text: 'taken' }) : null),
    h('div', { class: 'size', text: `${spot.ownerName} ${kudos(spot.ownerKudos)} · ${sizeText(spot)}` }),
    fitBadge(spot),
    h('div', { class: 'when', text: whenText(spot) }),
    h('div', { class: 'loc', text: `${whereText(spot)} · ${distance}` })
  );
  if (spot.status !== 'claimed' && spot.fit !== 'too-big' && !matchedElsewhere) {
    card.append(h('div', { class: 'card-actions' }, button("🚗 I'll take it", 'primary', () => claimSpot(spot))));
  }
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

function renderApp() {
  if (currentView !== 'app' || !me) return;
  renderNotice();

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
    ? `📍 Anywhere in the neighborhood — your pin is on ${me.pinLabel}`
    : `📍 Within ${blocksText(me.radiusBlocks)} of ${me.pinLabel}`;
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

function drawAnnounce() {
  maps.announce.pin = ui.announcePos;
  maps.announce.draw();
  $('#announce-where').textContent = `📍 ${ui.announceLabel}`;
}

function openAnnounce() {
  const form = $('#announce-form');
  form.reset();
  // Most people park near where they live, so start at the saved pin.
  ui.announcePos = me.pin;
  ui.announceLabel = me.pinLabel;
  $('#warming-label').textContent = `🔥 I'm warming up — leaving in about ${config.gracePeriodMinutes} minutes`;
  $('#announce-time').hidden = true;
  $('#announce-size').textContent =
    `Your ${me.vehicle.label} frees a ${classLabel(me.vehicle.sizeClass)} spot (about ${ft(me.vehicle.lengthM)}), so it will be offered to cars that size or smaller.`;
  show('announce');
  maps.announce.onPick = async (raw) => {
    try {
      const { pos, label } = await describe(raw);
      ui.announcePos = pos;
      ui.announceLabel = label;
      drawAnnounce();
    } catch (err) {
      fail(err);
    }
  };
  drawAnnounce();
}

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
      : 'Announced. Neighbors who fit this spot can see it now.');
  } catch (err) {
    fail(err);
  }
});

// ---------- requesting a spot ----------

function drawRequest() {
  const form = $('#request-form').elements;
  const elsewhere = form.where.value === 'other';
  const center = elsewhere ? ui.requestCenter || me.pin : me.pin;
  const label = elsewhere ? ui.requestLabel || me.pinLabel : me.pinLabel;
  const any = form.anyDistance.checked;

  maps.request.pin = center;
  maps.request.radius = any ? Infinity : me.radiusBlocks;
  maps.request.onPick = elsewhere ? pickRequestCenter : null;
  $('#request-map').classList.toggle('pickable', elsewhere);
  maps.request.draw();

  $('#request-pin-label').textContent = `Near my saved pin — ${me.pinLabel}`;
  $('#request-where').textContent = any
    ? `📍 Anywhere in the neighborhood, starting from ${label}`
    : `📍 Within ${blocksText(me.radiusBlocks)} of ${label}`;

  const later = form.when.value === 'later';
  $('#prearrival').hidden = !(later && me.pro);
  $('#pro-upsell').hidden = !(later && !me.pro);
  $('#request-form').querySelector('button[type=submit]').disabled = later && !me.pro;
}

async function pickRequestCenter(raw) {
  try {
    const { pos, label } = await describe(raw);
    ui.requestCenter = pos;
    ui.requestLabel = label;
    drawRequest();
  } catch (err) {
    fail(err);
  }
}

function openRequest() {
  const form = $('#request-form');
  form.reset();
  ui.requestCenter = null;
  ui.requestLabel = '';
  form.elements.anyDistance.checked = me.anyDistance;
  form.elements.arriveIn.replaceChildren(...ARRIVE_OPTIONS.map((m) => new Option(`${m} minutes`, m, m === 15, m === 15)));
  form.elements.lead.replaceChildren(
    new Option('right away', 0),
    ...config.leadMinutesOptions.slice().sort((a, b) => b - a).map((m) => new Option(`when I'm ${m} minutes away`, m))
  );
  show('request');
  drawRequest();
}

$('#request-form').addEventListener('change', drawRequest);

$('#btn-try-pro').addEventListener('click', () => setPro(true));

async function setPro(on) {
  try {
    const { user } = await send('PUT', '/api/me/pro', { pro: on });
    me = user;
    renderHeader();
    if (currentView === 'request') drawRequest();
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
  if (form.where.value === 'other' && ui.requestCenter) payload.center = ui.requestCenter;
  if (form.when.value === 'later') {
    payload.arriveInMinutes = Number(form.arriveIn.value);
    payload.startWhenMinutesAway = Number(form.lead.value);
  }

  // Show the search while the request is being made, not after.
  openConnect({ intro: 'looking', pending: true, center: payload.center || me.pin });
  try {
    await send('POST', '/api/requests', payload);
    await refresh();
    if (ui.connect) ui.connect.pending = false;
    renderConnect();
  } catch (err) {
    ui.connect = null;
    show('request');
    drawRequest();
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
  const banner = ui.connect && ui.connect.noticeId;
  ui.connect = null;
  show('app');
  // A notice that was shown on the connecting screen has been read.
  if (banner && appState.notice && appState.notice.id === banner) dismissNotice();
  renderApp();
}

// intro: 'looking' for a new request, 'rerouting' after losing a spot,
// 'resume' when coming back to a request already in progress.
function openConnect({ intro, banner, pending, center, noticeId }) {
  const request = appState.request;
  ui.connect = {
    intro,
    banner: banner || null,
    noticeId: noticeId || null,
    pending: !!pending,
    revealAt: intro === 'resume' ? 0 : Date.now() + MIN_CONNECT_MS,
  };
  show('connect');

  const pin = center || (request && request.center) || me.pin;
  const map = maps.connect;
  map.setView(pin, CONNECT_SPAN);
  map.pin = pin;
  map.radius = null;
  map.target = null;
  map.startAmbient();

  // Re-render as the status lines change and when the minimum wait is over.
  for (let i = 1; i * 900 < MIN_CONNECT_MS; i++) connectTimers.push(setTimeout(renderConnect, i * 900));
  connectTimers.push(setTimeout(renderConnect, MIN_CONNECT_MS + 40));
  renderConnect();
}

function connectedCard(spot, request) {
  const from = request.usesSavedPin ? 'your pin' : 'where you searched';
  const distance = request.spotDistanceBlocks < 0.5 ? `right by ${from}` : `${blocksText(request.spotDistanceBlocks)} from ${from}`;
  return h('div', { class: `card mine${spot.mode === 'warming' ? ' warming' : ''}` },
    h('div', { class: 'car' }, `Look for: ${spot.car}`),
    h('div', { class: 'size', text: sizeText(spot) }),
    fitBadge(spot),
    h('div', { class: 'when', text: whenText(spot) }),
    h('div', { class: 'loc', text: `${whereText(spot)} · ${distance}` })
  );
}

function renderConnect() {
  if (currentView !== 'connect' || !ui.connect) return;
  const state = ui.connect;
  const request = appState.request;
  const map = maps.connect;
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
  if (spot) {
    if (!map.target || map.target.x !== spot.pos.x || map.target.y !== spot.pos.y) {
      map.target = spot.pos;
      map.flyToShow(map.pin, spot.pos, CONNECT_SPAN);
    }
    title.textContent = request.rerouted ? 'Rerouted — you have a new spot' : 'Connected!';
    sub.textContent = `Your swap buddy is ${spot.ownerName} ${kudos(spot.ownerKudos)}. Head over, and tap “I'm parked” once you're in.`;
    result.hidden = false;
    result.append(connectedCard(spot, request));
    actions.replaceChildren(button('Got it', 'primary', closeConnect));
    return;
  }

  map.target = null;
  if (request.status === 'scheduled') {
    title.textContent = `We'll start looking at ${fmtTime(request.activeAt)}`;
    sub.textContent = `That is when you should be about ${Math.round((request.arriveAt - request.activeAt) / 60000)} minutes away. You don't need to keep this screen open.`;
  } else {
    title.textContent = request.priority ? "You're next — priority" : queueText(request);
    sub.textContent = request.priority
      ? "Nothing that fits is open this minute. Because you lost a spot, you're ahead of everyone else for the next one."
      : `Nothing that fits is open this minute near ${request.centerLabel}. We'll connect you the moment something is.`;
  }
  actions.replaceChildren(keepBrowsing, cancel);
}

// ---------- account ----------

$('#btn-edit-profile').addEventListener('click', () => openProfile(true));

$('#btn-logout').addEventListener('click', async () => {
  try {
    await send('POST', '/api/auth/logout');
  } catch {
    /* signing out locally is what matters */
  }
  signOutLocal();
});

$('#btn-delete').addEventListener('click', async () => {
  if (!confirm('Delete your account? This removes your profile, vehicle, Kudos and anything you have in progress. It cannot be undone.')) {
    return;
  }
  try {
    await api('/api/me', { method: 'DELETE' });
    signOutLocal();
    toast('Your account has been deleted.');
  } catch (err) {
    fail(err);
  }
});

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
  renderCatalogLists();
  buildMaps();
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
