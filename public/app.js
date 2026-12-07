'use strict';

// The session token is the only thing kept on the device. The standalone demo
// swaps in sessionStorage so that each browser tab can be a different person.
const sessionStore = window.SPOTSWAP_SESSION_STORAGE || window.localStorage;
const TOKEN_KEY = 'spotswap.token';
const HIDE_KEY = 'spotswap.hideTooSmall';
// The live stream delivers changes instantly; polling is a fallback and keeps
// the countdowns fresh.
const POLL_MS = 30 * 1000;
const FT_PER_M = 3.28084;

const $ = (sel) => document.querySelector(sel);

let token = sessionStore.getItem(TOKEN_KEY);
let me = null;
let config = { gracePeriodMinutes: 15, spotMarginM: 0.4, sizeClasses: [] };
let catalog = [];
let pendingEmail = '';
let pollTimer = null;
let stream = null;
let streamRetry = null;
let lookupTimer = null;

// ---------- helpers ----------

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

function toast(message) {
  document.getElementById('toast')?.remove();
  const el = document.createElement('div');
  el.id = 'toast';
  el.textContent = message;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

function escapeHtml(s) {
  const div = document.createElement('div');
  div.textContent = s ?? '';
  return div.innerHTML;
}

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

function fmtCountdown(ts) {
  const mins = Math.max(0, Math.round((ts - Date.now()) / 60000));
  return mins <= 1 ? 'about a minute' : `~${mins} min`;
}

function show(view) {
  for (const name of ['auth', 'profile', 'app']) {
    $(`#view-${name}`).hidden = name !== view;
  }
  $('#me-label').hidden = view !== 'app';
}

function stopLive() {
  clearInterval(pollTimer);
  clearTimeout(streamRetry);
  stream?.close();
  stream = null;
}

function signOutLocal() {
  sessionStore.removeItem(TOKEN_KEY);
  token = null;
  me = null;
  pendingEmail = '';
  stopLive();
  $('#email-form').reset(); // don't leave the address behind on a shared device
  showEmailStep();
  show('auth');
}

function route() {
  if (!me) {
    showEmailStep();
    show('auth');
  } else if (!me.profileComplete) {
    openProfile(false);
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
    const { devCode } = await api('/api/auth/request', { method: 'POST', body: JSON.stringify({ email }) });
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
    toast(capitalize(err.message));
  }
});

$('#code-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = new FormData(e.target).get('code').trim();
  try {
    const result = await api('/api/auth/verify', {
      method: 'POST',
      body: JSON.stringify({ email: pendingEmail, code }),
    });
    token = result.token;
    sessionStore.setItem(TOKEN_KEY, token);
    me = result.user;
    route();
  } catch (err) {
    toast(capitalize(err.message));
  }
});

$('#btn-change-email').addEventListener('click', showEmailStep);

// ---------- profile & vehicle ----------

function renderCatalogLists() {
  const makes = [...new Set(catalog.map((v) => v.make))].sort();
  $('#make-list').replaceChildren(...makes.map((make) => new Option(make)));

  $('#size-options').replaceChildren(...config.sizeClasses.map((cls) => {
    const label = document.createElement('label');
    label.className = 'check';
    const range = cls.maxLengthM ? `up to ${ft(cls.maxLengthM)}` : 'longer than that';
    label.innerHTML =
      `<input type="radio" name="sizeClass" value="${cls.id}">` +
      `<span><strong>${escapeHtml(cls.label)}</strong> — ${range}<br>` +
      `<span class="muted small">${escapeHtml(cls.examples)}</span></span>`;
    return label;
  }));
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
    const query = new URLSearchParams({ make, model });
    const { match } = await api(`/api/vehicles/lookup?${query}`);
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

function scheduleVehicleCheck() {
  clearTimeout(lookupTimer);
  lookupTimer = setTimeout(checkVehicle, 250);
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
  stopLive();
  show('profile');
  checkVehicle();
}

$('#profile-form').elements.make.addEventListener('input', () => {
  renderModelList();
  scheduleVehicleCheck();
});
$('#profile-form').elements.model.addEventListener('input', scheduleVehicleCheck);

$('#profile-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target));
  try {
    const { user } = await api('/api/me', {
      method: 'PUT',
      body: JSON.stringify({
        name: data.name,
        neighborhood: data.neighborhood,
        vehicle: { make: data.make, model: data.model, color: data.color, sizeClass: data.sizeClass || '' },
      }),
    });
    me = user;
    route();
  } catch (err) {
    if (err.code === 'UNKNOWN_VEHICLE') {
      $('#size-picker').hidden = false;
      $('#size-picker').scrollIntoView({ block: 'center' });
    }
    toast(capitalize(err.message));
  }
});

$('#btn-profile-cancel').addEventListener('click', route);

// ---------- spots ----------

function fitBadge(spot) {
  if (spot.isMine || !spot.fit) return '';
  const longer = ft(Math.abs(spot.extraM));
  if (spot.fit === 'fits') return '<span class="fit fits">✓ Your car fits</span>';
  if (spot.fit === 'tight') return `<span class="fit tight">Tight — your car is ${longer} longer</span>`;
  return `<span class="fit toobig">Too small — your car is ${longer} longer</span>`;
}

function button(label, cls, onClick) {
  const b = document.createElement('button');
  b.textContent = label;
  if (cls) b.className = cls;
  b.addEventListener('click', onClick);
  return b;
}

function spotCard(spot) {
  const card = document.createElement('div');
  card.className =
    'card' +
    (spot.mode === 'warming' ? ' warming' : '') +
    (spot.isMine ? ' mine' : '') +
    (spot.fit === 'too-big' ? ' dim' : '');

  const when = spot.mode === 'warming'
    ? `🔥 Warming up — leaving in ${fmtCountdown(spot.leavingAt)}`
    : `🕐 Leaving at ${fmtTime(spot.leavingAt)}`;
  const size = `${classLabel(spot.sizeClass)} spot · fits cars up to about ${ft(spot.vehicleLengthM)}`;

  card.innerHTML = `
    <div class="car">${escapeHtml(spot.car)}
      ${spot.status === 'claimed' ? '<span class="badge claimed">claimed</span>' : ''}
      ${spot.isMine ? '<span class="badge">your spot</span>' : ''}
    </div>
    <div class="size">${escapeHtml(size)}</div>
    ${fitBadge(spot)}
    <div class="when">${when}</div>
    ${spot.locationText ? `<div class="loc">📍 ${escapeHtml(spot.locationText)}</div>` : ''}
    ${spot.claimerName ? `<div class="loc">🚗 ${escapeHtml(spot.claimerName)} is heading there</div>` : ''}
    <div class="card-actions"></div>
  `;

  const actions = card.querySelector('.card-actions');
  if (spot.isMine) {
    actions.append(
      button("✅ I've left — handoff done", 'primary', () => act(`/api/spots/${spot.id}/complete`)),
      button('Cancel', '', () => act(`/api/spots/${spot.id}/cancel`))
    );
  } else if (spot.claimedByMe) {
    actions.append(document.createTextNode('You claimed this spot — good luck!'));
  } else if (!spot.claimerName && spot.fit !== 'too-big') {
    actions.append(button("🚗 I'm heading there", 'primary', () => act(`/api/spots/${spot.id}/claim`)));
  }
  if (!actions.hasChildNodes()) actions.remove();
  return card;
}

async function act(path) {
  try {
    await api(path, { method: 'POST' });
    await refresh();
  } catch (err) {
    toast(capitalize(err.message));
  }
}

async function refresh() {
  if (!me) return;
  try {
    const { spots } = await api('/api/spots');
    const mine = spots.find((s) => s.isMine);
    const others = spots.filter((s) => !s.isMine);

    const myCard = $('#my-spot-card');
    myCard.hidden = !mine;
    myCard.replaceChildren();
    if (mine) myCard.appendChild(spotCard(mine));
    $('#announce-panel').hidden = !!mine;

    const hideTooSmall = $('#hide-too-small').checked;
    const visible = others.filter((s) => !(hideTooSmall && s.fit === 'too-big'));
    const hiddenCount = others.length - visible.length;

    const list = $('#spot-list');
    list.replaceChildren();
    if (!visible.length) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = hiddenCount
        ? 'No spots that fit your car right now.'
        : 'No spots opening right now. Announcements appear here live.';
      list.appendChild(p);
    } else {
      visible.forEach((s) => list.appendChild(spotCard(s)));
    }

    const hiddenNote = $('#hidden-note');
    hiddenNote.hidden = !hiddenCount;
    hiddenNote.textContent =
      `${hiddenCount} spot${hiddenCount === 1 ? '' : 's'} hidden — too small for your ${me.vehicle.make} ${me.vehicle.model}.`;
  } catch (err) {
    if (me) toast(capitalize(err.message));
  }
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
    const { ticket } = await api('/api/stream-ticket', { method: 'POST' });
    stream = new EventSource(`/api/stream?ticket=${encodeURIComponent(ticket)}`);
    stream.addEventListener('update', refresh);
    stream.onerror = retry;
  } catch {
    retry();
  }
}

$('#btn-warming').addEventListener('click', () => {
  $('#warming-form').hidden = false;
  $('#schedule-form').hidden = true;
});

$('#btn-schedule').addEventListener('click', () => {
  $('#schedule-form').hidden = false;
  $('#warming-form').hidden = true;
});

$('#warming-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const { locationText } = Object.fromEntries(new FormData(e.target));
  try {
    await api('/api/spots', { method: 'POST', body: JSON.stringify({ mode: 'warming', locationText }) });
    e.target.reset();
    e.target.hidden = true;
    await refresh();
  } catch (err) {
    toast(capitalize(err.message));
  }
});

$('#schedule-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const { time, locationText } = Object.fromEntries(new FormData(e.target));
  const [h, m] = time.split(':').map(Number);
  const leaving = new Date();
  leaving.setHours(h, m, 0, 0);
  if (leaving.getTime() <= Date.now()) leaving.setDate(leaving.getDate() + 1);
  try {
    await api('/api/spots', {
      method: 'POST',
      body: JSON.stringify({ mode: 'scheduled', leavingAt: leaving.getTime(), locationText }),
    });
    e.target.reset();
    e.target.hidden = true;
    await refresh();
  } catch (err) {
    toast(capitalize(err.message));
  }
});

$('#hide-too-small').addEventListener('change', (e) => {
  localStorage.setItem(HIDE_KEY, e.target.checked ? '1' : '0');
  refresh();
});

// ---------- account ----------

$('#btn-edit-profile').addEventListener('click', () => openProfile(true));

$('#btn-logout').addEventListener('click', async () => {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch {
    /* signing out locally is what matters */
  }
  signOutLocal();
});

$('#btn-delete').addEventListener('click', async () => {
  if (!confirm('Delete your account? This removes your profile, vehicle and any spot you have announced. It cannot be undone.')) {
    return;
  }
  try {
    await api('/api/me', { method: 'DELETE' });
    signOutLocal();
    toast('Your account has been deleted.');
  } catch (err) {
    toast(capitalize(err.message));
  }
});

// ---------- startup ----------

async function enterApp() {
  show('app');
  const v = me.vehicle;
  $('#me-label').textContent =
    `${me.name} · ${v.label} (${classLabel(v.sizeClass)}, ${ft(v.lengthM)}) · #${me.neighborhood}`;
  $('#grace-note').textContent =
    `"Warming up" gives you a ${config.gracePeriodMinutes}-minute window; announcements delete themselves when they expire.`;
  $('#btn-warming').textContent = `🔥 Warming up now (${config.gracePeriodMinutes} min)`;
  $('#hide-too-small').checked = localStorage.getItem(HIDE_KEY) !== '0';
  await refresh();
  connectStream();
  clearInterval(pollTimer);
  pollTimer = setInterval(refresh, POLL_MS);
}

async function boot() {
  try {
    config = await api('/api/config');
    catalog = (await api('/api/vehicles')).vehicles;
  } catch {
    /* defaults stand; the profile form still works without suggestions */
  }
  renderCatalogLists();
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
