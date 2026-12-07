'use strict';

// The "connecting" animation: a made-up patch of street grid in which cars
// pull out of parking spots and other cars pull in, with a radar sweep from
// the middle to say "searching".
//
// It is an illustration and nothing else. It is deliberately not drawn on the
// real map: invented cars on real streets would look like real information.

const CAR_COLORS = ['#64748b', '#94a3b8', '#b45309', '#0f766e', '#7c3aed', '#be123c', '#2563eb', '#57534e'];

class ConnectingAnimation {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.size = 10; // blocks along each side of the invented neighborhood
    this.span = 4.6; // how many of them are in view
    this.center = this.size / 2;
    this.streetWidth = 0.3; // in blocks
    this.sim = null;
    this.raf = 0;
    this.clock = 0;
  }

  start() {
    if (!this.sim) this.sim = this._newSim();
    if (this.raf) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.draw(); // a still picture instead
      return;
    }
    let last = performance.now();
    const tick = (now) => {
      // A frame's timestamp can be slightly earlier than the moment start() was
      // called, so the first step must not be allowed to run time backwards.
      const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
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

  // ---------- geometry ----------

  _layout() {
    const cssSize = this.canvas.clientWidth || 320;
    const dpr = window.devicePixelRatio || 1;
    const pixels = Math.round(cssSize * dpr);
    if (this.canvas.width !== pixels || this.canvas.height !== pixels) {
      this.canvas.width = pixels;
      this.canvas.height = pixels;
      this.canvas.style.height = `${cssSize}px`;
    }
    this.L = { scale: cssSize / this.span, dpr, origin: this.center - this.span / 2, cssSize };
  }

  _px(blocks) {
    return (blocks - this.L.origin) * this.L.scale;
  }

  _visible(point, margin) {
    const half = this.span / 2 + margin;
    return Math.abs(point.x - this.center) <= half && Math.abs(point.y - this.center) <= half;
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

  // ---------- the simulation ----------

  // Curbside parking slots along every street, most of them occupied to begin with.
  _newSim() {
    const slots = [];
    const cars = [];
    const curb = this.streetWidth * 0.3; // parked cars sit this far from the street's center line
    for (let line = 0; line <= this.size; line++) {
      for (let block = 0; block < this.size; block++) {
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

  _step(dt) {
    const sim = this.sim;
    const SPEED = 1.5; // blocks per second
    const PULL = 0.4; // seconds to swing between the curb and the lane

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
        const edge = this.span / 2 + 0.6;
        slot.car = true;
        sim.cars.push({
          slot, horizontal: slot.horizontal, dir, state: 'arrive', t: 0, color: this._carColor(),
          x: slot.horizontal ? this.center - dir * edge : slot.line,
          y: slot.horizontal ? slot.line : this.center - dir * edge,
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

  // ---------- drawing ----------

  draw() {
    this._layout();
    const { ctx, L } = this;
    const css = getComputedStyle(document.documentElement);
    const color = (name) => css.getPropertyValue(name).trim();
    const s = L.scale;

    ctx.setTransform(L.dpr, 0, 0, L.dpr, 0, 0);
    ctx.clearRect(0, 0, L.cssSize, L.cssSize);
    ctx.save();
    ctx.beginPath();
    this._roundRect(0, 0, L.cssSize, L.cssSize, 8);
    ctx.clip();

    // Streets are the background; blocks are drawn on top of them.
    ctx.fillStyle = color('--map-street');
    ctx.fillRect(0, 0, L.cssSize, L.cssSize);
    ctx.fillStyle = color('--map-block');
    const half = this.streetWidth / 2;
    for (let i = Math.floor(L.origin) - 1; i < L.origin + this.span + 1; i++) {
      for (let j = Math.floor(L.origin) - 1; j < L.origin + this.span + 1; j++) {
        ctx.beginPath();
        this._roundRect(this._px(i + half), this._px(j + half), (1 - 2 * half) * s, (1 - 2 * half) * s, Math.min(5, s * 0.08));
        ctx.fill();
      }
    }

    const middle = this._px(this.center);
    const length = s * this.streetWidth * 0.62;
    const width = s * this.streetWidth * 0.3;

    // A slow radar sweep, to say "searching".
    const sweep = (this.clock % 2.2) / 2.2;
    ctx.save();
    ctx.strokeStyle = color('--primary');
    ctx.lineWidth = 2;
    ctx.globalAlpha = 0.5 * (1 - sweep);
    ctx.beginPath();
    ctx.arc(middle, middle, sweep * s * 2.4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    if (this.sim) {
      // A spot that just opened up.
      for (const ring of this.sim.rings) {
        const phase = (ring.t % 0.9) / 0.9;
        ctx.save();
        ctx.strokeStyle = color('--ok');
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = (1 - phase) * Math.max(0, 1 - ring.t / 2.6);
        ctx.beginPath();
        ctx.arc(this._px(ring.x), this._px(ring.y), length * (0.4 + phase * 0.7), 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      for (const car of this.sim.cars) {
        if (!this._visible(car, 0.5)) continue;
        ctx.save();
        ctx.translate(this._px(car.x), this._px(car.y));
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
          ctx.fillStyle = '#f59e0b';
          ctx.fillRect(length / 2 - 2.5, streetSide * (width / 2) - 1.5, 3, 3);
        }
        ctx.restore();
      }
    }

    // You, in the middle of it.
    const r = 8;
    ctx.fillStyle = color('--primary');
    ctx.beginPath();
    ctx.arc(middle, middle - r * 1.9, r, Math.PI * 0.85, Math.PI * 0.15);
    ctx.lineTo(middle, middle);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(middle, middle - r * 1.9, r * 0.38, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}
