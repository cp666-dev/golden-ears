// Golden Ears: the frequency field. A log axis from 20 Hz to 20 kHz the player points at.
// Crisp parts (grid, bands, markers) are DOM and SVG moved by transform; only the soft
// energy behind them is a canvas, drawn small, at 30 fps (docs/DRAWING.md).

const Field = (() => {
  const G = globalThis.GoldenGame;
  const SVG = 'http://www.w3.org/2000/svg';
  const $ = (id) => document.getElementById(id);
  const svgEl = (name, attrs = {}) => {
    const el = document.createElementNS(SVG, name);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  };

  // Smooth 1D value noise for the energy terrain.
  function makeNoise(seed) {
    const rand = G.rng(seed);
    const table = Array.from({ length: 256 }, () => rand());
    return (x) => {
      const i = Math.floor(x);
      const f = x - i;
      const a = table[i & 255];
      const b = table[(i + 1) & 255];
      const s = f * f * (3 - 2 * f);
      return a + (b - a) * s;
    };
  }

  class FrequencyField {
    constructor({ onGuess, onHover, onExplore, onExploreEnd }) {
      this.root = $('field');
      this.energy = $('field-energy');
      this.ectx = this.energy.getContext('2d');
      this.grid = $('field-grid');
      this.bandsEl = $('field-bands');
      this.regionsEl = $('field-regions');
      this.axisEl = $('field-axis');
      this.curve = $('field-curve');
      this.cursor = $('field-cursor');
      this.cursorTag = $('cursor-tag');
      this.pin = $('field-pin');
      this.truth = $('field-truth');
      this.verdict = $('field-verdict');
      this.maskL = $('mask-left');
      this.maskR = $('mask-right');
      this.cb = { onGuess, onHover, onExplore, onExploreEnd };

      this.mode = G.MODES.engineer;
      this.state = 'guess'; // guess | locked | explore
      this.guessHz = undefined;
      this.hoverHz = undefined;
      this.window = null;
      this.round = undefined;
      this.level = 0;
      this.levelTarget = 0;
      this.noises = [makeNoise(11), makeNoise(23), makeNoise(37)];
      this.t = 0;
      this.lastFrame = 0;
      this.peak = null; // { u, amount } glow at the answer after the reveal
      this.lastHoverBand = undefined;

      this.w = 1;
      this.h = 1;
      this.plotTop = 56;
      this.plotBottom = 44;
      new ResizeObserver(() => this.layout()).observe(this.root);
      this.bindPointer();
      this.bindKeys();
      requestAnimationFrame((now) => this.frame(now));
    }

    // Geometry ---------------------------------------------------------------------------
    get plotH() { return Math.max(1, this.h - this.plotTop - this.plotBottom); }
    xOf(hz) { return G.toUnit(hz) * this.w; }
    hzAt(x) { return G.fromUnit(x / this.w); }

    /** Where a pointer at `hz` lands: snapped to a band, kept inside the hint window. */
    resolve(hz) {
      const [lo, hi] = this.area();
      let out = Math.min(hi, Math.max(lo, hz));
      if (this.mode.bands) {
        const pool = this.mode.bands.filter((b) => b >= lo && b <= hi);
        out = G.nearestBand(out, pool.length ? pool : this.mode.bands);
      }
      return out;
    }

    /** Where the answer can be: the hint window, else the mode's play area. */
    area() {
      return this.window ?? G.playArea(this.mode);
    }

    layout() {
      const r = this.root.getBoundingClientRect();
      this.w = Math.max(1, r.width);
      this.h = Math.max(1, r.height);
      const css = getComputedStyle(this.root);
      this.plotTop = parseFloat(css.getPropertyValue('--plot-top')) || 56;
      this.plotBottom = parseFloat(css.getPropertyValue('--plot-bottom')) || 44;
      const scale = 0.5;
      this.energy.width = Math.max(2, Math.round(this.w * scale));
      this.energy.height = Math.max(2, Math.round(this.h * scale));
      this.drawGrid();
      this.drawBands();
      this.drawRegions();
      this.drawAxis();
      this.place(this.pin, this.guessHz);
      if (this.round && this.root.classList.contains('is-revealed')) this.drawReveal(false);
      this.applyWindow(false);
    }

    place(el, hz) {
      if (hz == null) return;
      el.style.transform = `translateX(${this.xOf(hz).toFixed(2)}px)`;
    }

    // Static drawing ---------------------------------------------------------------------
    drawGrid() {
      const g = this.grid;
      g.replaceChildren();
      g.setAttribute('viewBox', `0 0 ${this.w} ${this.h}`);
      const top = this.plotTop;
      const bottom = this.h - this.plotBottom;
      for (let decade = 10; decade <= 10000; decade *= 10) {
        for (let m = 1; m <= 9; m++) {
          const hz = decade * m;
          if (hz < 20 || hz > 20000) continue;
          const x = Math.round(this.xOf(hz)) + 0.5;
          g.append(svgEl('line', { x1: x, x2: x, y1: top, y2: bottom, class: m === 1 ? 'g-major' : 'g-minor' }));
        }
      }
      const zero = Math.round(top + this.plotH * 0.62) + 0.5;
      g.append(svgEl('line', { x1: 0, x2: this.w, y1: zero, y2: zero, class: 'g-zero' }));
    }

    drawBands() {
      this.bandsEl.replaceChildren();
      this.bandEls = new Map();
      const bands = this.mode.bands;
      if (!bands) return;
      bands.forEach((hz, i) => {
        const prev = bands[i - 1] ?? hz / (bands[i + 1] / hz);
        const next = bands[i + 1] ?? hz * (hz / prev);
        const width = ((this.xOf(next) - this.xOf(prev)) / 2) * 0.84;
        const el = document.createElement('span');
        el.className = 'band';
        el.style.left = `${this.xOf(hz)}px`;
        el.style.setProperty('--w', `${Math.max(10, width)}px`);
        this.bandsEl.append(el);
        this.bandEls.set(hz, el);
      });
      this.paintBands();
    }

    paintBands() {
      if (!this.bandEls) return;
      for (const [hz, el] of this.bandEls) {
        el.classList.toggle('is-picked', hz === this.guessHz && this.state !== 'explore');
        el.classList.toggle('is-hover', hz === this.hoverHz && hz !== this.guessHz && this.state === 'guess');
        const [lo, hi] = this.area();
        el.classList.toggle('is-out', hz < lo || hz > hi);
      }
    }

    drawRegions() {
      this.regionsEl.replaceChildren();
      this.regionEls = new Map();
      for (const r of G.REGIONS.slice(1)) {
        const sep = document.createElement('span');
        sep.className = 'region-sep';
        sep.style.left = `${this.xOf(r.lo)}px`;
        this.regionsEl.append(sep);
      }
      const placed = [];
      for (const r of G.REGIONS) {
        const el = document.createElement('span');
        el.className = 'region-label';
        el.textContent = r.name;
        this.regionsEl.append(el);
        placed.push({ el, center: this.xOf(Math.sqrt(r.lo * r.hi)), width: el.offsetWidth });
        this.regionEls.set(r.id, el);
      }
      // Nudge labels apart where narrow regions crowd them, then back inside the field.
      const gap = 6;
      let right = -Infinity;
      for (const p of placed) {
        p.x = Math.max(p.center, right + gap + p.width / 2);
        right = p.x + p.width / 2;
      }
      let limit = this.w - 8;
      for (let i = placed.length - 1; i >= 0; i--) {
        const p = placed[i];
        p.x = Math.min(p.x, limit - p.width / 2);
        limit = p.x - p.width / 2 - gap;
      }
      for (const p of placed) {
        p.el.style.left = `${Math.max(p.width / 2 + 8, p.x)}px`;
      }
    }

    drawAxis() {
      this.axisEl.replaceChildren();
      const ticks = this.mode.id === 'apprentice' ? this.mode.bands : [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
      for (const hz of ticks) {
        const el = document.createElement('span');
        el.className = 'axis-label';
        el.textContent = G.formatAxis(hz);
        const x = this.xOf(hz);
        el.style.left = `${Math.min(this.w - 18, Math.max(16, x))}px`;
        this.axisEl.append(el);
      }
    }

    // Modes and state --------------------------------------------------------------------
    setMode(mode) {
      this.mode = mode;
      this.drawBands();
      this.drawAxis();
      this.applyWindow();
    }

    reset() {
      this.state = 'guess';
      this.guessHz = undefined;
      this.hoverHz = undefined;
      this.window = null;
      this.round = undefined;
      this.peak = null;
      this.root.classList.remove('is-locked', 'is-explore', 'is-revealed');
      this.pin.classList.remove('is-on', 'is-glide');
      this.truth.classList.remove('is-on', 'is-cut');
      this.cursor.classList.remove('is-on');
      this.verdict.classList.remove('is-on');
      this.curve.classList.remove('is-shown');
      this.curve.replaceChildren();
      this.applyWindow(false);
      this.paintBands();
      this.highlightRegion(undefined);
      this.root.setAttribute('aria-valuetext', 'No guess yet');
      this.root.removeAttribute('aria-valuenow');
      this.dragging = false;
      this.root.classList.remove('is-dragging');
    }

    setState(state) {
      this.state = state;
      this.root.classList.toggle('is-locked', state === 'locked');
      this.root.classList.toggle('is-explore', state === 'explore');
      if (state !== 'guess') this.cursor.classList.remove('is-on');
      this.paintBands();
    }

    setGuess(hz, { glide = false, silent = false } = {}) {
      const snapped = this.resolve(hz);
      const changed = snapped !== this.guessHz;
      this.guessHz = snapped;
      this.pin.classList.toggle('is-glide', glide);
      this.pin.classList.add('is-on');
      this.pin.classList.toggle('is-flip', this.xOf(snapped) > this.w - 170);
      this.place(this.pin, snapped);
      $('pin-hz').textContent = G.formatHz(snapped);
      $('pin-region').textContent = G.regionOf(snapped).name;
      this.root.setAttribute('aria-valuenow', String(Math.round(snapped)));
      this.root.setAttribute('aria-valuetext', `${G.formatHz(snapped)}, ${G.regionOf(snapped).name}`);
      this.paintBands();
      if (changed && !silent) this.cb.onGuess?.(snapped);
    }

    setHover(hz) {
      if (hz == null) {
        this.hoverHz = undefined;
        this.cursor.classList.remove('is-on');
        this.highlightRegion(this.guessHz ? G.regionOf(this.guessHz).id : undefined);
        this.paintBands();
        return;
      }
      const snapped = this.resolve(hz);
      this.cursor.classList.add('is-on');
      this.place(this.cursor, snapped);
      this.cursorTag.textContent = G.formatHz(snapped);
      this.highlightRegion(G.regionOf(snapped).id);
      if (snapped !== this.hoverHz) {
        this.hoverHz = snapped;
        this.paintBands();
        this.cb.onHover?.(snapped);
      }
    }

    highlightRegion(id) {
      if (!this.regionEls) return;
      for (const [rid, el] of this.regionEls) el.classList.toggle('is-hot', rid === id);
    }

    /** The hint window as [lo, hi] Hz, or null for the whole field. */
    setWindow(win) {
      this.window = win;
      this.applyWindow(true);
      if (this.guessHz != null) {
        const inside = this.resolve(this.guessHz);
        if (inside !== this.guessHz) this.setGuess(inside, { glide: true });
      }
      this.paintBands();
    }

    applyWindow() {
      const hinted = !!this.window;
      for (const mask of [this.maskL, this.maskR]) {
        mask.classList.toggle('is-on', hinted);
        mask.classList.toggle('is-soft', !hinted);
      }
      const [a, b] = this.area();
      const lo = this.xOf(a);
      const hi = this.xOf(b);
      this.maskL.style.transform = `scaleX(${(lo / this.w).toFixed(4)})`;
      this.maskR.style.transform = `scaleX(${((this.w - hi) / this.w).toFixed(4)})`;
    }

    // Reveal -----------------------------------------------------------------------------
    /** Show the answer: the truth line, the EQ curve drawing itself, the miss, the verdict. */
    reveal(round, result) {
      this.round = round;
      this.result = result;
      this.setState('locked');
      this.root.classList.add('is-revealed');
      if (result.guess !== this.guessHz) this.setGuess(result.guess, { glide: true, silent: true });
      this.truth.classList.toggle('is-cut', round.gainDb < 0);
      $('truth-kicker').textContent = round.gainDb < 0 ? `Cut \u2212${Math.abs(round.gainDb)} dB` : `Boost +${round.gainDb} dB`;
      this.root.classList.toggle('is-cut-round', round.gainDb < 0);
      $('truth-hz').textContent = G.formatHz(round.freq);
      this.place(this.truth, round.freq);
      this.truth.classList.add('is-on');
      this.peak = { u: G.toUnit(round.freq), amount: 0, target: round.gainDb < 0 ? 0 : 1 };
      this.drawReveal(true);
      const off = result.error;
      this.verdict.dataset.grade = result.grade.id;
      // The verdict sits in the half of the field away from the answer, clear of the curve.
      this.verdict.style.setProperty('--vx', G.toUnit(round.freq) < 0.5 ? '72%' : '28%');
      $('verdict-word').textContent = result.grade.label;
      $('verdict-sub').textContent = off < 0.01 ? 'Dead on' : `${off.toFixed(2)} octaves ${result.guess > round.freq ? 'high' : 'low'}`;
      this.verdict.classList.remove('is-on');
      void this.verdict.offsetWidth;
      this.verdict.classList.add('is-on');
      $('pin-region').textContent = 'Your guess';
    }

    /** Screen point of the answer's peak, for sparks. */
    truthPoint() {
      const r = this.root.getBoundingClientRect();
      const y = this.plotTop + this.plotH * (this.round?.gainDb < 0 ? 0.62 + 0.25 : 0.62 - 0.4);
      return { x: r.left + this.xOf(this.round?.freq ?? 1000), y: r.top + y };
    }

    curvePath(f0, gainDb, q) {
      const zero = this.plotH * 0.62;
      const scale = (this.plotH * 0.5) / 12;
      const pts = [];
      const n = Math.max(120, Math.round(this.w / 4));
      for (let i = 0; i <= n; i++) {
        const x = (i / n) * this.w;
        const db = G.bellDb(this.hzAt(x), f0, gainDb, q);
        pts.push([x, zero - db * scale]);
      }
      const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
      const area = `${line}L${this.w} ${zero}L0 ${zero}Z`;
      return { line, area };
    }

    drawReveal(animate) {
      const { round, result } = this;
      const svg = this.curve;
      svg.replaceChildren();
      svg.setAttribute('viewBox', `0 0 ${this.w} ${this.plotH}`);
      const xa = this.xOf(Math.min(result.guess, round.freq));
      const xb = this.xOf(Math.max(result.guess, round.freq));
      if (xb - xa > 2) {
        svg.append(svgEl('rect', { x: xa, y: 0, width: xb - xa, height: this.plotH, class: 'miss-span' }));
      }
      const { line, area } = this.curvePath(round.freq, round.gainDb, round.q);
      svg.append(svgEl('path', { d: area, class: 'curve-area', fill: round.gainDb < 0 ? 'url(#cut-fill)' : 'url(#gold-fill)' }));
      const path = svgEl('path', { d: line, class: `curve-line${round.gainDb < 0 ? ' is-cut' : ''}` });
      svg.append(path);
      this.ghost = svgEl('path', { class: 'curve-ghost', d: '' });
      svg.append(this.ghost);
      requestAnimationFrame(() => svg.classList.add('is-shown'));
      if (animate && !Fx.reducedMotion()) {
        const len = path.getTotalLength();
        path.style.strokeDasharray = `${len}`;
        path.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration: 1200, easing: 'cubic-bezier(0.65, 0, 0.35, 1)', fill: 'both' });
      }
    }

    /** After the reveal: drag to move the boost and hear it anywhere. */
    startExplore() {
      this.setState('explore');
    }

    showExplore(hz) {
      if (!this.round || !this.ghost) return;
      const { line } = this.curvePath(hz, this.round.gainDb, this.round.q);
      this.ghost.setAttribute('d', line);
      this.cursor.classList.add('is-on');
      this.place(this.cursor, hz);
      this.cursorTag.innerHTML = '<span class="cursor-kicker">Hearing</span><b></b>';
      this.cursorTag.querySelector('b').textContent = G.formatHz(hz);
      this.highlightRegion(G.regionOf(hz).id);
    }

    endExplore() {
      if (this.ghost) this.ghost.setAttribute('d', '');
      this.cursor.classList.remove('is-on');
      this.highlightRegion(undefined);
    }

    // Input ------------------------------------------------------------------------------
    pointerHz(e) {
      const r = this.root.getBoundingClientRect();
      return this.hzAt(Math.min(r.width, Math.max(0, e.clientX - r.left)));
    }

    bindPointer() {
      this.dragging = false;
      const el = this.root;
      el.addEventListener('pointermove', (e) => {
        const hz = this.pointerHz(e);
        if (this.state === 'guess') {
          if (this.dragging) this.setGuess(hz);
          else this.setHover(hz);
        } else if (this.state === 'explore' && this.dragging) {
          const clamped = Math.min(16000, Math.max(30, hz));
          this.showExplore(clamped);
          this.cb.onExplore?.(clamped);
        }
      });
      el.addEventListener('pointerleave', () => {
        if (this.state === 'guess' && !this.dragging) this.setHover(null);
      });
      el.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        if (this.state === 'locked') return;
        this.dragging = true;
        el.classList.add('is-dragging');
        el.setPointerCapture(e.pointerId);
        const hz = this.pointerHz(e);
        if (this.state === 'guess') {
          this.setHover(null);
          this.setGuess(hz);
        } else if (this.state === 'explore') {
          const clamped = Math.min(16000, Math.max(30, hz));
          this.showExplore(clamped);
          this.cb.onExplore?.(clamped);
        }
      });
      const end = (e) => {
        if (!this.dragging) return;
        this.dragging = false;
        el.classList.remove('is-dragging');
        if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
        if (this.state === 'explore') {
          this.endExplore();
          this.cb.onExploreEnd?.();
        }
      };
      el.addEventListener('pointerup', end);
      el.addEventListener('pointercancel', end);
    }

    bindKeys() {
      this.root.addEventListener('keydown', (e) => {
        if (this.state !== 'guess') return;
        const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'];
        if (!keys.includes(e.key)) return;
        e.preventDefault();
        this.nudge(e.key, e.shiftKey);
      });
    }

    /** Arrow keys: one band at a time in banded modes, else a 24th of an octave (a third with Shift). */
    nudge(key, big) {
      const dir = key === 'ArrowLeft' || key === 'ArrowDown' || key === 'PageDown' ? -1 : 1;
      const start = this.guessHz ?? (this.window ? Math.sqrt(this.window[0] * this.window[1]) : 1000);
      if (key === 'Home' || key === 'End') {
        const lo = this.window?.[0] ?? G.MIN_HZ;
        const hi = this.window?.[1] ?? G.MAX_HZ;
        this.setGuess(key === 'Home' ? lo : hi);
        return;
      }
      if (this.guessHz == null) {
        this.setGuess(start);
        return;
      }
      if (this.mode.bands) {
        const pool = this.window ? this.mode.bands.filter((b) => b >= this.window[0] && b <= this.window[1]) : this.mode.bands;
        const i = pool.indexOf(this.guessHz);
        const step = big || key.startsWith('Page') ? 3 : 1;
        const next = pool[Math.min(pool.length - 1, Math.max(0, (i < 0 ? 0 : i) + dir * step))];
        this.setGuess(next);
      } else {
        const step = big || key.startsWith('Page') ? 1 / 3 : 1 / 24;
        this.setGuess(Math.min(G.MAX_HZ, Math.max(G.MIN_HZ, this.guessHz * 2 ** (dir * step))));
      }
    }

    // Energy -----------------------------------------------------------------------------
    setLevel(v) { this.levelTarget = Math.max(0, Math.min(1, v)); }

    frame(now) {
      requestAnimationFrame((n) => this.frame(n));
      if (document.hidden || now - this.lastFrame < 33) return;
      if (!this.root.offsetParent && this.root.getClientRects().length === 0) return;
      const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
      this.lastFrame = now;
      const still = Fx.reducedMotion();
      this.t += still ? 0 : dt;
      this.level += (this.levelTarget - this.level) * 0.22;
      if (this.peak) this.peak.amount += (this.peak.target - this.peak.amount) * 0.08;

      const { ectx: ctx, energy } = this;
      const W = energy.width;
      const H = energy.height;
      const s = W / this.w;
      const top = this.plotTop * s;
      const base = H - this.plotBottom * s;
      const span = base - top;
      ctx.clearRect(0, 0, W, H);
      const layers = [
        { n: this.noises[0], freq: 3.2, speed: 0.07, amp: 1.05, alpha: 0.2 },
        { n: this.noises[1], freq: 6.5, speed: -0.11, amp: 0.78, alpha: 0.15 },
        { n: this.noises[2], freq: 12, speed: 0.17, amp: 0.5, alpha: 0.11 },
      ];
      const lv = 0.22 + this.level * 0.78;
      const smooth = (e) => e * e * (3 - 2 * e);
      for (const layer of layers) {
        ctx.beginPath();
        ctx.moveTo(0, base);
        for (let x = 0; x <= W; x += 3) {
          const u = x / W;
          // Music carries more energy low than high: tilt the terrain like a pink spectrum.
          const tilt = 0.85 - u * 0.45;
          const wobble = layer.n(u * layer.freq + this.t * layer.speed);
          const ripple = 0.5 + 0.5 * Math.sin(u * 40 + this.t * 1.7 + layer.freq);
          let v = tilt * (0.25 + wobble * 0.65 + ripple * 0.1) * layer.amp * lv;
          if (this.peak) v += this.peak.amount * 0.6 * Math.exp(-(((u - this.peak.u) / 0.03) ** 2));
          const edge = smooth(Math.min(1, u * 5, (1 - u) * 5));
          ctx.lineTo(x, base - v * span * edge);
        }
        ctx.lineTo(W, base);
        ctx.closePath();
        const g = ctx.createLinearGradient(0, top, 0, base);
        g.addColorStop(0, `rgba(255, 224, 160, ${layer.alpha * 1.5})`);
        g.addColorStop(0.55, `rgba(240, 182, 96, ${layer.alpha * 0.7})`);
        g.addColorStop(1, 'rgba(240, 182, 96, 0.02)');
        ctx.fillStyle = g;
        ctx.fill();
      }
    }
  }

  return { FrequencyField };
})();

globalThis.Field = Field;
