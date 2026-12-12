// Golden Ears: the scope. A log frequency axis from 20 Hz to 20 kHz drawn like a console
// spectrum analyser: one low-resolution canvas for the grid, the bars, the hint shutters and
// the reveal curve, and DOM for anything with text, so the pixel font stays crisp.

const Field = (() => {
  const G = globalThis.GoldenGame;
  const $ = (id) => document.getElementById(id);

  const INK = {
    bg: '#06100a',
    grid: '#0f2a18',
    gridMajor: '#17402a',
    bar: '#1f6b3a',
    barHot: '#48c070',
    barDim: '#123a21',
    band: '#0b1f12',
    bandHover: '#1a5a30',
    bandPicked: '#8dd89a',
    shutter: 'rgba(3, 8, 5, 0.82)',
    pin: '#f4f4ec',
    truth: '#e4bd5a',
    cut: '#9fc3e6',
    ghost: '#b7c9bd',
    zero: '#2a5a3a',
  };

  class FrequencyField {
    constructor({ onGuess, onHover, onExplore, onExploreEnd }) {
      this.root = $('field');
      this.canvas = $('field-canvas');
      this.ctx = this.canvas.getContext('2d', { alpha: false });
      this.regionsEl = $('field-regions');
      this.axisEl = $('field-axis');
      this.cursor = $('field-cursor');
      this.cursorTag = $('cursor-tag');
      this.pin = $('field-pin');
      this.truth = $('field-truth');
      this.verdict = $('field-verdict');
      this.cb = { onGuess, onHover, onExplore, onExploreEnd };

      this.mode = G.MODES.engineer;
      this.state = 'guess'; // guess | locked | explore
      this.guessHz = undefined;
      this.hoverHz = undefined;
      this.window = null;
      this.round = undefined;
      this.result = undefined;
      this.level = 0;
      this.levelTarget = 0;
      this.t = 0;
      this.lastFrame = 0;
      this.curveProgress = 0;
      this.exploreHz = undefined;
      this.dragging = false;
      this.bars = Array.from({ length: 64 }, () => ({ h: 0, v: 0 }));
      this.rand = G.rng(7);

      this.w = 1;
      this.h = 1;
      this.plotTop = 44;
      this.plotBottom = 34;
      new ResizeObserver(() => this.layout()).observe(this.root);
      this.bindPointer();
      this.bindKeys();
      requestAnimationFrame((now) => this.frame(now));
    }

    // Geometry ---------------------------------------------------------------------------
    get plotH() { return Math.max(1, this.h - this.plotTop - this.plotBottom); }
    xOf(hz) { return G.toUnit(hz) * this.w; }
    hzAt(x) { return G.fromUnit(x / this.w); }
    area() { return this.window ?? G.playArea(this.mode); }

    resolve(hz) {
      const [lo, hi] = this.area();
      let out = Math.min(hi, Math.max(lo, hz));
      if (this.mode.bands) {
        const pool = this.mode.bands.filter((b) => b >= lo && b <= hi);
        out = G.nearestBand(out, pool.length ? pool : this.mode.bands);
      }
      return out;
    }

    layout() {
      const r = this.root.getBoundingClientRect();
      // The stage is scaled by CSS; measure in stage units, not screen pixels.
      const scale = Number(document.documentElement.style.getPropertyValue('--stage-scale')) || 1;
      this.w = Math.max(1, r.width / scale);
      this.h = Math.max(1, r.height / scale);
      // Half resolution: pixels twice the size, like a 320-wide frame buffer blown up.
      this.canvas.width = Math.max(2, Math.round(this.w / 2));
      this.canvas.height = Math.max(2, Math.round(this.h / 2));
      this.drawRegions();
      this.drawAxis();
      this.place(this.pin, this.guessHz);
      if (this.round) this.place(this.truth, this.round.freq);
    }

    place(el, hz) {
      if (hz == null) return;
      el.style.transform = `translateX(${Math.round(this.xOf(hz))}px)`;
    }

    drawRegions() {
      this.regionsEl.replaceChildren();
      this.regionEls = new Map();
      for (const r of G.REGIONS) {
        const el = document.createElement('span');
        el.className = 'region-label';
        el.textContent = r.short.toUpperCase();
        el.style.left = `${Math.round(this.xOf(r.lo) + 6)}px`;
        this.regionsEl.append(el);
        this.regionEls.set(r.id, el);
        // A label wider than its band is hidden rather than crammed against the next one.
        const width = this.xOf(r.hi) - this.xOf(r.lo);
        if (el.offsetWidth + 12 > width) el.style.visibility = 'hidden';
      }
    }

    drawAxis() {
      this.axisEl.replaceChildren();
      const ticks = this.mode.id === 'apprentice' ? this.mode.bands : [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
      for (const hz of ticks) {
        const el = document.createElement('span');
        el.className = 'axis-label';
        el.textContent = G.formatAxis(hz);
        el.style.left = `${Math.round(Math.min(this.w - 14, Math.max(12, this.xOf(hz))))}px`;
        this.axisEl.append(el);
      }
    }

    // State ------------------------------------------------------------------------------
    setMode(mode) {
      this.mode = mode;
      this.drawAxis();
    }

    reset() {
      this.state = 'guess';
      this.guessHz = undefined;
      this.hoverHz = undefined;
      this.window = null;
      this.round = undefined;
      this.result = undefined;
      this.exploreHz = undefined;
      this.curveProgress = 0;
      this.dragging = false;
      this.root.classList.remove('is-locked', 'is-explore', 'is-revealed', 'is-dragging', 'is-cut-round');
      this.pin.classList.remove('is-on');
      this.truth.classList.remove('is-on', 'is-cut');
      this.cursor.classList.remove('is-on');
      this.verdict.classList.remove('is-on');
      this.highlightRegion(undefined);
      this.root.setAttribute('aria-valuetext', 'No guess yet');
      this.root.removeAttribute('aria-valuenow');
    }

    setState(state) {
      this.state = state;
      this.root.classList.toggle('is-locked', state === 'locked');
      this.root.classList.toggle('is-explore', state === 'explore');
      if (state !== 'guess') this.cursor.classList.remove('is-on');
    }

    setGuess(hz, { silent = false } = {}) {
      const snapped = this.resolve(hz);
      const changed = snapped !== this.guessHz;
      this.guessHz = snapped;
      this.pin.classList.add('is-on');
      this.pin.classList.toggle('is-flip', this.xOf(snapped) > this.w - 150);
      this.place(this.pin, snapped);
      $('pin-hz').textContent = G.formatHz(snapped);
      $('pin-region').textContent = G.regionOf(snapped).name.toUpperCase();
      this.root.setAttribute('aria-valuenow', String(Math.round(snapped)));
      this.root.setAttribute('aria-valuetext', `${G.formatHz(snapped)}, ${G.regionOf(snapped).name}`);
      if (changed && !silent) this.cb.onGuess?.(snapped);
    }

    setHover(hz) {
      if (hz == null) {
        this.hoverHz = undefined;
        this.cursor.classList.remove('is-on');
        this.highlightRegion(this.guessHz ? G.regionOf(this.guessHz).id : undefined);
        return;
      }
      const snapped = this.resolve(hz);
      this.cursor.classList.add('is-on');
      this.place(this.cursor, snapped);
      this.cursorTag.textContent = G.formatHz(snapped);
      this.highlightRegion(G.regionOf(snapped).id);
      if (snapped !== this.hoverHz) {
        this.hoverHz = snapped;
        this.cb.onHover?.(snapped);
      }
    }

    highlightRegion(id) {
      if (!this.regionEls) return;
      for (const [rid, el] of this.regionEls) el.classList.toggle('is-hot', rid === id);
    }

    setWindow(win) {
      this.window = win;
      this.shutterAt = performance.now();
      if (this.guessHz != null) {
        const inside = this.resolve(this.guessHz);
        if (inside !== this.guessHz) this.setGuess(inside);
      }
    }

    // Reveal -----------------------------------------------------------------------------
    reveal(round, result) {
      this.round = round;
      this.result = result;
      this.setState('locked');
      this.root.classList.add('is-revealed');
      this.root.classList.toggle('is-cut-round', round.gainDb < 0);
      if (result.guess !== this.guessHz) this.setGuess(result.guess, { silent: true });
      this.truth.classList.toggle('is-cut', round.gainDb < 0);
      $('truth-kicker').textContent = round.gainDb < 0 ? `CUT −${Math.abs(round.gainDb)} dB` : `BOOST +${round.gainDb} dB`;
      $('truth-hz').textContent = G.formatHz(round.freq);
      this.place(this.truth, round.freq);
      this.truth.classList.add('is-on');
      this.curveProgress = 0;
      this.curveStart = performance.now();
      $('pin-region').textContent = 'YOUR CALL';
      this.verdict.dataset.grade = result.grade.id;
      // The stamp lands in the half of the scope away from the answer.
      this.verdict.style.setProperty('--vx', G.toUnit(round.freq) < 0.5 ? '70%' : '30%');
      $('verdict-word').textContent = result.grade.label.toUpperCase();
      $('verdict-sub').textContent = result.error < 0.01 ? 'DEAD ON' : `${result.error.toFixed(2)} OCT ${result.guess > round.freq ? 'HIGH' : 'LOW'}`;
      this.verdict.classList.remove('is-on');
      void this.verdict.offsetWidth;
      this.verdict.classList.add('is-on');
    }

    /** Stage-space point of the answer's peak, for sparks. */
    truthPoint() {
      const scale = Number(document.documentElement.style.getPropertyValue('--stage-scale')) || 1;
      const r = this.root.getBoundingClientRect();
      const stage = document.getElementById('stage').getBoundingClientRect();
      const x = (r.left - stage.left) / scale + this.xOf(this.round?.freq ?? 1000);
      const y = (r.top - stage.top) / scale + this.plotTop + this.plotH * (this.round?.gainDb < 0 ? 0.78 : 0.22);
      return { x, y };
    }

    startExplore() { this.setState('explore'); }

    showExplore(hz) {
      this.exploreHz = hz;
      this.cursor.classList.add('is-on');
      this.place(this.cursor, hz);
      this.cursorTag.textContent = `HEARING ${G.formatHz(hz)}`;
      this.highlightRegion(G.regionOf(hz).id);
    }

    endExplore() {
      this.exploreHz = undefined;
      this.cursor.classList.remove('is-on');
      this.highlightRegion(undefined);
    }

    // Input ------------------------------------------------------------------------------
    pointerHz(e) {
      const r = this.root.getBoundingClientRect();
      return this.hzAt(Math.min(this.w, Math.max(0, ((e.clientX - r.left) / r.width) * this.w)));
    }

    bindPointer() {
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
        if (e.button !== 0 || this.state === 'locked') return;
        this.dragging = true;
        el.classList.add('is-dragging');
        el.setPointerCapture(e.pointerId);
        const hz = this.pointerHz(e);
        if (this.state === 'guess') {
          this.setHover(null);
          this.setGuess(hz);
        } else {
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

    nudge(key, big) {
      const dir = key === 'ArrowLeft' || key === 'ArrowDown' || key === 'PageDown' ? -1 : 1;
      const [lo, hi] = this.area();
      if (key === 'Home' || key === 'End') return this.setGuess(key === 'Home' ? lo : hi);
      if (this.guessHz == null) return this.setGuess(Math.sqrt(lo * hi));
      if (this.mode.bands) {
        const pool = this.mode.bands.filter((b) => b >= lo && b <= hi);
        const i = pool.indexOf(this.guessHz);
        const step = big || key.startsWith('Page') ? 3 : 1;
        this.setGuess(pool[Math.min(pool.length - 1, Math.max(0, (i < 0 ? 0 : i) + dir * step))]);
      } else {
        const step = big || key.startsWith('Page') ? 1 / 3 : 1 / 24;
        this.setGuess(this.guessHz * 2 ** (dir * step));
      }
    }

    // Drawing ----------------------------------------------------------------------------
    setLevel(v) { this.levelTarget = Math.max(0, Math.min(1, v)); }

    frame(now) {
      requestAnimationFrame((n) => this.frame(n));
      if (document.hidden || now - this.lastFrame < 33) return;
      if (this.root.getClientRects().length === 0) return;
      const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
      this.lastFrame = now;
      this.t += dt;
      this.level += (this.levelTarget - this.level) * 0.3;
      const { ctx, canvas } = this;
      const W = canvas.width;
      const H = canvas.height;
      const s = W / this.w;
      const top = Math.round(this.plotTop * s);
      const bottom = Math.round(H - this.plotBottom * s);
      const plotH = bottom - top;
      ctx.fillStyle = INK.bg;
      ctx.fillRect(0, 0, W, H);

      // Grid: a line per decade step, brighter on the decades.
      for (let decade = 10; decade <= 10000; decade *= 10) {
        for (let m = 1; m <= 9; m++) {
          const hz = decade * m;
          if (hz < 20 || hz > 20000) continue;
          const x = Math.round(G.toUnit(hz) * W);
          ctx.fillStyle = m === 1 ? INK.gridMajor : INK.grid;
          ctx.fillRect(x, top, 1, plotH);
        }
      }
      for (let i = 1; i < 6; i++) {
        ctx.fillStyle = INK.grid;
        ctx.fillRect(0, top + Math.round((plotH * i) / 6), W, 1);
      }

      // Band columns in banded modes: the places you can point at.
      const [lo, hi] = this.area();
      if (this.mode.bands) {
        const bands = this.mode.bands;
        bands.forEach((hz, i) => {
          const prev = bands[i - 1] ?? hz / (bands[i + 1] / hz);
          const next = bands[i + 1] ?? hz * (hz / prev);
          const x0 = Math.round(((G.toUnit(hz) + G.toUnit(prev)) / 2) * W) + 1;
          const x1 = Math.round(((G.toUnit(hz) + G.toUnit(next)) / 2) * W) - 1;
          const picked = hz === this.guessHz;
          const hover = hz === this.hoverHz && !picked && this.state === 'guess';
          ctx.fillStyle = picked ? INK.bandPicked : hover ? INK.bandHover : INK.band;
          if (picked || hover) ctx.fillRect(x0, top, x1 - x0, plotH);
          else ctx.fillRect(x0, bottom - 3, x1 - x0, 3);
        });
      }

      // Spectrum bars: tilted like music, pumping with the master meter, settling to a floor.
      const n = this.bars.length;
      const bw = W / n;
      const peakU = this.round ? G.toUnit(this.round.freq) : undefined;
      for (let i = 0; i < n; i++) {
        const u = (i + 0.5) / n;
        const b = this.bars[i];
        const tilt = 0.9 - u * 0.55;
        const noise = 0.5 + 0.5 * Math.sin(this.t * (3 + (i % 7)) + i * 1.3) * Math.sin(this.t * 0.7 + i);
        let target = tilt * (0.12 + this.level * 0.7 * (0.4 + 0.6 * noise));
        if (peakU != null && this.result) target += 0.35 * Math.exp(-(((u - peakU) / 0.03) ** 2)) * (this.round.gainDb > 0 ? 1 : -0.4);
        target = Math.max(0.02, Math.min(0.92, target));
        b.v += (target - b.h) * 0.5;
        b.v *= 0.6;
        b.h += b.v;
        const hpx = Math.round(Math.max(1, b.h * plotH) / 3) * 3; // steps of three pixels: a bar display
        const x = Math.round(i * bw) + 1;
        const w = Math.max(1, Math.round(bw) - 2);
        const hot = this.hoverHz != null && Math.abs(G.toUnit(this.hoverHz) - u) < 1 / n;
        ctx.fillStyle = hot ? INK.barHot : INK.bar;
        for (let y = bottom - 3; y > bottom - hpx; y -= 3) ctx.fillRect(x, y, w, 2);
        // A dim ghost of the bar's own recent peak.
        ctx.fillStyle = INK.barDim;
        ctx.fillRect(x, bottom - hpx - 2, w, 1);
      }

      // Zero line for the curve, only once revealed.
      const zero = top + Math.round(plotH * 0.5);
      if (this.round) {
        ctx.fillStyle = INK.zero;
        for (let x = 0; x < W; x += 4) ctx.fillRect(x, zero, 2, 1);
      }

      // Hint shutters close in from the edges; the soft play-area mask is always there.
      const shut = (fromX, toX, alpha) => {
        ctx.fillStyle = `rgba(3, 8, 5, ${alpha})`;
        ctx.fillRect(fromX, 0, toX - fromX, bottom);
      };
      if (!this.round) {
        const xl = Math.round(G.toUnit(lo) * W);
        const xr = Math.round(G.toUnit(hi) * W);
        const alpha = this.window ? 0.84 : 0.55;
        shut(0, xl, alpha);
        shut(xr, W, alpha);
        // Shutter edges: a bright phosphor line.
        ctx.fillStyle = this.window ? INK.barHot : INK.gridMajor;
        ctx.fillRect(xl, top, 1, plotH);
        ctx.fillRect(xr - 1, top, 1, plotH);
      }

      // The reveal curve, drawn left to right over ~1.1 s, with the miss span behind it.
      if (this.round && this.result) {
        const since = (now - this.curveStart) / 1100;
        this.curveProgress = Math.min(1, Math.max(this.curveProgress, since));
        const xa = Math.round(G.toUnit(Math.min(this.result.guess, this.round.freq)) * W);
        const xb = Math.round(G.toUnit(Math.max(this.result.guess, this.round.freq)) * W);
        if (xb - xa > 1) {
          ctx.fillStyle = 'rgba(228, 189, 90, 0.08)';
          ctx.fillRect(xa, top, xb - xa, plotH);
        }
        const scale = (plotH * 0.42) / 12;
        const color = this.round.gainDb < 0 ? INK.cut : INK.truth;
        const upto = Math.round(W * this.curveProgress);
        let prevY;
        for (let x = 0; x <= upto; x++) {
          const db = G.bellDb(G.fromUnit(x / W), this.round.freq, this.round.gainDb, this.round.q);
          const y = Math.round(zero - db * scale);
          ctx.fillStyle = color;
          if (prevY != null && Math.abs(y - prevY) > 1) {
            const y0 = Math.min(y, prevY);
            ctx.fillRect(x, y0, 1, Math.abs(y - prevY) + 1);
          } else ctx.fillRect(x, y, 1, 2);
          // Fill under the boost / over the cut, dithered.
          if ((x + y) % 2 === 0) {
            ctx.fillStyle = this.round.gainDb < 0 ? 'rgba(159,195,230,0.25)' : 'rgba(228,189,90,0.28)';
            const yFrom = Math.min(y, zero);
            ctx.fillRect(x, yFrom, 1, Math.abs(zero - y));
          }
          prevY = y;
        }
        // Explore ghost: where the boost is being heard right now.
        if (this.exploreHz != null) {
          ctx.fillStyle = INK.ghost;
          for (let x = 0; x < W; x += 2) {
            const db = G.bellDb(G.fromUnit(x / W), this.exploreHz, this.round.gainDb, this.round.q);
            ctx.fillRect(x, Math.round(zero - db * scale), 1, 1);
          }
        }
      }

      // Scanline pass over the scope only: every other row darker.
      ctx.fillStyle = 'rgba(0,0,0,0.18)';
      for (let y = 0; y < H; y += 2) ctx.fillRect(0, y, W, 1);
    }
  }

  return { FrequencyField };
})();

globalThis.Field = Field;
