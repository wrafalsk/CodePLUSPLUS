'use strict';

// A schematic map of the neighborhood grid, drawn on a <canvas>.
//
// Used three ways: as a picker (tap to drop a pin), as a picture of a search
// area, and — with startAmbient() — as the "connecting" animation, in which
// made-up cars pull out of and into parking spots. Those cars are decoration,
// not data: nothing about real drivers is drawn except the pin and the target
// that the app passes in.

const CAR_COLORS = ['#64748b', '#94a3b8', '#b45309', '#0f766e', '#7c3aed', '#be123c', '#2563eb', '#57534e'];

class GridMap {
  // Room around the grid for street names: two rows of avenue names on top,
  // street numbers on the left, and half a name's width on the right.
  static LABEL_PAD = { l: 34, t: 32, r: 18, b: 6 };

  // grid: { size, avenues, streets } from /api/config
  constructor(canvas, grid, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.grid = grid;
    this.labels = options.labels !== false;
    this.streetWidth = options.streetWidth || 0.2; // in blocks
    this.view = { cx: grid.size / 2, cy: grid.size / 2, span: grid.size };
    this.viewGoal = null; // where the view is gliding to, if anywhere

    this.pin = null; // { x, y }
    this.pinColor = options.pinColor || '--primary';
    this.radius = null; // blocks walked; Infinity shades the whole map
    this.target = null; // { x, y } of a spot to highlight
    this.onPick = null; // called with a raw { x, y } when the map is tapped

    this.sim = null;
    this.raf = 0;
    this.clock = 0;

    canvas.addEventListener('click', (e) => {
      if (!this.onPick) return;
      const rect = canvas.getBoundingClientRect();
      this.onPick(this._toGrid(e.clientX - rect.left, e.clientY - rect.top));
    });
    canvas.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: [-0.5, 0], ArrowRight: [0.5, 0], ArrowUp: [0, -0.5], ArrowDown: [0, 0.5] }[e.key];
      if (!step || !this.onPick) return;
      e.preventDefault();
      const from = this.pin || { x: this.view.cx, y: this.view.cy };
      this.onPick({ x: from.x + step[0], y: from.y + step[1] });
    });
  }

  // A view `span` blocks across, centered as near `center` as the map's edges allow.
  _viewFor(center, span) {
    const size = this.grid.size;
    const across = Math.min(size, span);
    const half = across / 2;
    return {
      cx: Math.min(size - half, Math.max(half, center.x)),
      cy: Math.min(size - half, Math.max(half, center.y)),
      span: across,
    };
  }

  setView(center, span) {
    this.view = this._viewFor(center, span);
    this.viewGoal = null;
  }

  // Glides to a view that shows both points, e.g. your pin and your spot.
  flyToShow(a, b, minSpan) {
    const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const span = Math.max(minSpan, Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) + 2.4);
    const goal = this._viewFor(center, span);
    if (this.raf) {
      this.viewGoal = goal;
    } else {
      this.view = goal; // not animating (reduced motion): jump
      this.draw();
    }
  }

  // ---------- geometry ----------

  _layout() {
    const cssWidth = this.canvas.clientWidth || 320;
    const pad = this.labels ? GridMap.LABEL_PAD : { l: 0, t: 0, r: 0, b: 0 };
    const scale = (cssWidth - pad.l - pad.r) / this.view.span;
    const cssHeight = Math.round(pad.t + this.view.span * scale + pad.b);
    const dpr = window.devicePixelRatio || 1;
    const width = Math.round(cssWidth * dpr);
    const height = Math.round(cssHeight * dpr);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
      this.canvas.style.height = `${cssHeight}px`;
    }
    this.L = {
      pad, scale, dpr,
      x0: this.view.cx - this.view.span / 2,
      y0: this.view.cy - this.view.span / 2,
      width: cssWidth,
      height: cssHeight,
    };
  }

  _px(x) { return this.L.pad.l + (x - this.L.x0) * this.L.scale; }
  _py(y) { return this.L.pad.t + (y - this.L.y0) * this.L.scale; }

  _toGrid(cssX, cssY) {
    this._layout();
    const clamp = (n) => Math.min(this.grid.size, Math.max(0, n));
    return {
      x: clamp(this.L.x0 + (cssX - this.L.pad.l) / this.L.scale),
      y: clamp(this.L.y0 + (cssY - this.L.pad.t) / this.L.scale),
    };
  }

  _colors() {
    const css = getComputedStyle(document.documentElement);
    const read = (name) => css.getPropertyValue(name).trim();
    return {
      block: read('--map-block'),
      street: read('--map-street'),
      label: read('--muted'),
      primary: read('--primary'),
      ok: read('--ok'),
      pin: read(this.pinColor),
      amber: '#f59e0b',
    };
  }

  // ---------- drawing ----------

  draw() {
    this._layout();
    const { ctx, L } = this;
    const c = this._colors();
    const s = L.scale;
    const size = this.grid.size;
    ctx.setTransform(L.dpr, 0, 0, L.dpr, 0, 0);
    ctx.clearRect(0, 0, L.width, L.height);

    const left = this._px(Math.max(0, L.x0));
    const top = this._py(Math.max(0, L.y0));
    const right = this._px(Math.min(size, L.x0 + this.view.span));
    const bottom = this._py(Math.min(size, L.y0 + this.view.span));

    ctx.save();
    ctx.beginPath();
    this._roundRect(left, top, right - left, bottom - top, 8);
    ctx.clip();

    // Streets are the background; blocks are drawn on top of them.
    ctx.fillStyle = c.street;
    ctx.fillRect(left, top, right - left, bottom - top);
    ctx.fillStyle = c.block;
    const half = this.streetWidth / 2;
    for (let i = Math.floor(L.x0) - 1; i < L.x0 + this.view.span + 1; i++) {
      for (let j = Math.floor(L.y0) - 1; j < L.y0 + this.view.span + 1; j++) {
        ctx.beginPath();
        this._roundRect(this._px(i + half), this._py(j + half), (1 - 2 * half) * s, (1 - 2 * half) * s, Math.min(5, s * 0.08));
        ctx.fill();
      }
    }

    if (this.pin && this.radius !== null) this._drawRadius(c, left, top, right, bottom);
    if (this.sim) this._drawSim(c);
    if (this.target) this._drawTarget(c);
    if (this.pin) this._drawPin(c);
    ctx.restore();

    if (this.labels) this._drawLabels(c, left, top);
  }

  _roundRect(x, y, w, h, r) {
    const ctx = this.ctx;
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // Everywhere within `radius` blocks on foot. On a grid that is a diamond.
  _drawRadius(c, left, top, right, bottom) {
    const { ctx } = this;
    ctx.save();
    ctx.fillStyle = c.primary;
    ctx.strokeStyle = c.primary;
    ctx.beginPath();
    if (this.radius === Infinity) {
      ctx.rect(left, top, right - left, bottom - top);
    } else {
      const { x, y } = this.pin;
      const r = this.radius;
      ctx.moveTo(this._px(x), this._py(y - r));
      ctx.lineTo(this._px(x + r), this._py(y));
      ctx.lineTo(this._px(x), this._py(y + r));
      ctx.lineTo(this._px(x - r), this._py(y));
      ctx.closePath();
    }
    ctx.globalAlpha = 0.14;
    ctx.fill();
    ctx.globalAlpha = 0.8;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.stroke();
    ctx.restore();
  }

  _drawPin(c) {
    const { ctx } = this;
    const x = this._px(this.pin.x);
    const y = this._py(this.pin.y);
    const r = 8;
    ctx.save();
    ctx.fillStyle = c.pin;
    ctx.beginPath();
    ctx.arc(x, y - r * 1.9, r, Math.PI * 0.85, Math.PI * 0.15);
    ctx.lineTo(x, y);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(x, y - r * 1.9, r * 0.38, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // The spot you've been matched with.
  _drawTarget(c) {
    const { ctx } = this;
    const x = this._px(this.target.x);
    const y = this._py(this.target.y);
    const pulse = (this.clock % 1.4) / 1.4;
    ctx.save();
    ctx.strokeStyle = c.ok;
    ctx.lineWidth = 2;
    ctx.globalAlpha = 1 - pulse;
    ctx.beginPath();
    ctx.arc(x, y, 12 + pulse * 16, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = c.ok;
    ctx.beginPath();
    ctx.arc(x, y, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = '700 13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('P', x, y + 0.5);
    ctx.restore();
  }

  _drawLabels(c, left, top) {
    const { ctx, L } = this;
    ctx.save();
    ctx.fillStyle = c.label;
    ctx.font = '10px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    const first = (from) => Math.max(0, Math.ceil(from - 0.01));
    ctx.textAlign = 'center';
    for (let i = first(L.x0); i <= Math.min(this.grid.size, L.x0 + this.view.span + 0.01); i++) {
      // Two rows, alternating, so neighboring names don't run into each other.
      ctx.fillText(this.grid.avenues[i], this._px(i), top - (i % 2 === 0 ? 21 : 9));
    }
    ctx.textAlign = 'right';
    for (let j = first(L.y0); j <= Math.min(this.grid.size, L.y0 + this.view.span + 0.01); j++) {
      ctx.fillText(this.grid.streets[j], left - 6, this._py(j));
    }
    ctx.restore();
  }

  // ---------- the connecting animation ----------

  startAmbient() {
    if (!this.sim) this.sim = this._newSim();
    if (this.raf) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.draw(); // a still picture instead
      return;
    }
    let last = performance.now();
    const tick = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      this.clock += dt;
      this._step(dt);
      this.draw();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  // Curbside parking slots along every street in the neighborhood, most of
  // them occupied to begin with.
  _newSim() {
    const slots = [];
    const cars = [];
    const curb = this.streetWidth * 0.3; // parked cars sit this far from the street's center line
    const size = this.grid.size;
    for (let line = 0; line <= size; line++) {
      for (let block = 0; block < size; block++) {
        for (const along of [0.3, 0.5, 0.7]) {
          for (const side of [-1, 1]) {
            slots.push({ horizontal: true, line, x: block + along, y: line + side * curb, side });
            slots.push({ horizontal: false, line, x: line + side * curb, y: block + along, side });
          }
        }
      }
    }
    for (const slot of slots) {
      if (Math.random() < 0.72) {
        slot.car = true;
        cars.push({ slot, x: slot.x, y: slot.y, horizontal: slot.horizontal, state: 'parked', t: 0, color: this._carColor() });
      }
    }
    return { slots, cars, rings: [], nextLeave: 0.5, nextArrive: 2.2 };
  }

  _carColor() {
    return CAR_COLORS[Math.floor(Math.random() * CAR_COLORS.length)];
  }

  _visible(point, margin) {
    const half = this.view.span / 2 + margin;
    return Math.abs(point.x - this.view.cx) <= half && Math.abs(point.y - this.view.cy) <= half;
  }

  _step(dt) {
    const sim = this.sim;
    const SPEED = 1.5; // blocks per second
    const PULL = 0.4; // seconds to swing between the curb and the lane

    if (this.viewGoal) {
      const ease = 1 - Math.exp(-dt * 5);
      for (const key of ['cx', 'cy', 'span']) this.view[key] += (this.viewGoal[key] - this.view[key]) * ease;
      if (Math.abs(this.viewGoal.span - this.view.span) < 0.01 && Math.abs(this.viewGoal.cx - this.view.cx) < 0.01 && Math.abs(this.viewGoal.cy - this.view.cy) < 0.01) {
        this.view = this.viewGoal;
        this.viewGoal = null;
      }
    }

    sim.nextLeave -= dt;
    if (sim.nextLeave <= 0) {
      const parked = sim.cars.filter((car) => car.state === 'parked' && this._visible(car, -0.3));
      if (parked.length) {
        const car = parked[Math.floor(Math.random() * parked.length)];
        car.state = 'signal';
        car.t = 0;
      }
      sim.nextLeave = 0.8 + Math.random() * 1.1;
    }

    sim.nextArrive -= dt;
    if (sim.nextArrive <= 0) {
      const open = sim.slots.filter((slot) => !slot.car && this._visible(slot, -0.3));
      if (open.length) {
        const slot = open[Math.floor(Math.random() * open.length)];
        const dir = Math.random() < 0.5 ? 1 : -1;
        const edge = this.view.span / 2 + 0.6;
        slot.car = true;
        sim.cars.push({
          slot, horizontal: slot.horizontal, dir, state: 'arrive', t: 0, color: this._carColor(),
          x: slot.horizontal ? this.view.cx - dir * edge : slot.line,
          y: slot.horizontal ? slot.line : this.view.cy - dir * edge,
        });
      }
      sim.nextArrive = 1.4 + Math.random() * 1.6;
    }

    for (const car of sim.cars) {
      car.t += dt;
      const lane = car.slot.line;
      const curb = car.horizontal ? car.slot.y : car.slot.x;
      const swing = (from, to) => from + (to - from) * Math.min(1, car.t / PULL);

      if (car.state === 'signal' && car.t > 0.9) {
        car.state = 'out';
        car.t = 0;
      } else if (car.state === 'out') {
        if (car.horizontal) car.y = swing(curb, lane);
        else car.x = swing(curb, lane);
        if (car.t >= PULL) {
          car.state = 'drive';
          car.dir = Math.random() < 0.5 ? 1 : -1;
          car.slot.car = false;
          sim.rings.push({ x: car.slot.x, y: car.slot.y, t: 0 });
        }
      } else if (car.state === 'drive') {
        if (car.horizontal) car.x += car.dir * SPEED * dt;
        else car.y += car.dir * SPEED * dt;
        if (!this._visible(car, 1)) car.state = 'gone';
      } else if (car.state === 'arrive') {
        const goal = car.horizontal ? car.slot.x : car.slot.y;
        const here = car.horizontal ? car.x : car.y;
        const next = here + car.dir * SPEED * dt;
        const reached = (goal - next) * car.dir <= 0;
        if (car.horizontal) car.x = reached ? goal : next;
        else car.y = reached ? goal : next;
        if (reached) {
          car.state = 'in';
          car.t = 0;
        }
      } else if (car.state === 'in') {
        if (car.horizontal) car.y = swing(lane, curb);
        else car.x = swing(lane, curb);
        if (car.t >= PULL) car.state = 'parked';
      }
    }
    sim.cars = sim.cars.filter((car) => car.state !== 'gone');

    for (const ring of sim.rings) ring.t += dt;
    sim.rings = sim.rings.filter((ring) => ring.t < 2.6);
  }

  _drawSim(c) {
    const { ctx, L } = this;
    const s = L.scale;
    const length = s * this.streetWidth * 0.62;
    const width = s * this.streetWidth * 0.3;

    // A slow radar sweep out from the pin, to say "searching".
    if (this.pin && !this.target) {
      const sweep = (this.clock % 2.2) / 2.2;
      ctx.save();
      ctx.strokeStyle = c.primary;
      ctx.lineWidth = 2;
      ctx.globalAlpha = 0.5 * (1 - sweep);
      ctx.beginPath();
      ctx.arc(this._px(this.pin.x), this._py(this.pin.y), sweep * s * 2.4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // A spot that just opened up.
    for (const ring of this.sim.rings) {
      const phase = (ring.t % 0.9) / 0.9;
      ctx.save();
      ctx.strokeStyle = c.ok;
      ctx.lineWidth = 1.5;
      ctx.globalAlpha = (1 - phase) * Math.max(0, 1 - ring.t / 2.6);
      ctx.beginPath();
      ctx.arc(this._px(ring.x), this._py(ring.y), length * (0.4 + phase * 0.7), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    for (const car of this.sim.cars) {
      if (!this._visible(car, 0.5)) continue;
      ctx.save();
      ctx.translate(this._px(car.x), this._py(car.y));
      if (!car.horizontal) ctx.rotate(Math.PI / 2);
      ctx.fillStyle = car.color;
      ctx.beginPath();
      this._roundRect(-length / 2, -width / 2, length, width, width * 0.35);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillRect(-length * 0.18, -width * 0.32, length * 0.36, width * 0.64); // roof
      if (car.state === 'signal' && Math.floor(car.t / 0.22) % 2 === 0) {
        // Indicator on the street side. Rotating the canvas for a north-south
        // car flips which way "towards the street" points.
        const streetSide = car.horizontal ? -car.slot.side : car.slot.side;
        ctx.fillStyle = c.amber;
        ctx.fillRect(length / 2 - 2.5, streetSide * (width / 2) - 1.5, 3, 3);
      }
      ctx.restore();
    }
  }
}
