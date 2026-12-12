// Golden Ears: sound, sparks, counters and the typewriter. Everything here is page-side and
// deliberately 1997: square-wave blips, pixel-square particles, no easing a console couldn't do.

const Fx = (() => {
  const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Interface sounds ---------------------------------------------------------------------
  // Quiet, short, and never while the player is judging a frequency.
  class Sfx {
    constructor() {
      this.enabled = true;
      this.ctx = undefined;
      this.out = undefined;
    }

    unlock() {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        this.ctx = new AC();
        this.out = this.ctx.createGain();
        this.out.gain.value = 0.13;
        const comp = this.ctx.createDynamicsCompressor();
        this.out.connect(comp).connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    }

    tone(freq, { at = 0, dur = 0.08, type = 'square', gain = 0.4, glide, attack = 0.002 } = {}) {
      if (!this.enabled || !this.ctx) return;
      const t = this.ctx.currentTime + at;
      const osc = this.ctx.createOscillator();
      const env = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);
      if (glide) osc.frequency.exponentialRampToValueAtTime(glide, t + dur);
      env.gain.setValueAtTime(0, t);
      env.gain.linearRampToValueAtTime(gain, t + attack);
      env.gain.setValueAtTime(gain, t + dur * 0.7);
      env.gain.linearRampToValueAtTime(0, t + dur);
      osc.connect(env).connect(this.out);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    }

    noise({ at = 0, dur = 0.2, gain = 0.3, from = 1200, to = 300, q = 0.8 } = {}) {
      if (!this.enabled || !this.ctx) return;
      const t = this.ctx.currentTime + at;
      const len = Math.ceil(this.ctx.sampleRate * dur);
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = q;
      bp.frequency.setValueAtTime(from, t);
      bp.frequency.exponentialRampToValueAtTime(to, t + dur);
      const env = this.ctx.createGain();
      env.gain.setValueAtTime(gain, t);
      env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(bp).connect(env).connect(this.out);
      src.start(t);
    }

    // Menu
    hover() { this.tone(1760, { dur: 0.025, gain: 0.08 }); }
    tick() { this.tone(1320, { dur: 0.03, gain: 0.14 }); }
    select() { this.tone(880, { dur: 0.05, gain: 0.3 }); this.tone(1320, { at: 0.05, dur: 0.07, gain: 0.3 }); }
    back() { this.tone(660, { dur: 0.05, gain: 0.25 }); this.tone(440, { at: 0.05, dur: 0.08, gain: 0.25 }); }
    toggle(on) { this.tone(on ? 740 : 494, { dur: 0.06, gain: 0.28 }); this.tone(on ? 988 : 370, { at: 0.06, dur: 0.05, gain: 0.2 }); }
    key() { this.noise({ dur: 0.03, gain: 0.12, from: 3000, to: 1500, q: 2 }); }
    place() { this.tone(660, { dur: 0.05, gain: 0.3, glide: 990 }); }
    count() { this.tone(2200, { dur: 0.018, gain: 0.07 }); }

    /** Lock in: the mic "fires". A thump and a rising sweep. */
    fire() {
      this.noise({ dur: 0.25, gain: 0.5, from: 500, to: 80, q: 0.6 });
      this.tone(110, { dur: 0.22, gain: 0.5, type: 'triangle', glide: 40 });
      this.tone(1200, { at: 0.08, dur: 0.18, gain: 0.12, glide: 3200 });
    }

    /** Mic feedback: the squeal when the agent fires. */
    squeal() { this.tone(2800, { dur: 0.09, gain: 0.1, type: 'sine', glide: 1400 }); }

    /** A rubber stamp hitting paper. */
    stamp() {
      this.noise({ dur: 0.12, gain: 0.7, from: 400, to: 120, q: 0.5 });
      this.tone(90, { dur: 0.14, gain: 0.5, type: 'sine', glide: 45 });
    }

    /** Q's gadget: three bleeps up, then a scanner warble. */
    gadget() {
      [660, 880, 1320].forEach((f, i) => this.tone(f, { at: i * 0.07, dur: 0.06, gain: 0.25 }));
      this.tone(1500, { at: 0.26, dur: 0.5, gain: 0.08, glide: 2600 });
    }

    verdict(gradeId) {
      const lines = {
        golden: [[523, 0], [659, 0.08], [784, 0.16], [1047, 0.24], [1319, 0.36]],
        sharp: [[523, 0], [659, 0.08], [784, 0.16], [1047, 0.26]],
        close: [[440, 0], [554, 0.09], [659, 0.18]],
        warm: [[392, 0], [370, 0.14]],
        off: [[294, 0], [262, 0.14], [233, 0.3]],
      };
      for (const [f, at] of lines[gradeId] ?? lines.off) this.tone(f, { at, dur: 0.16, gain: 0.26 });
    }

    /** Mission complete: four brassy stabs and a hold. */
    fanfare() {
      [[392, 0], [523, 0.14], [659, 0.28], [784, 0.42]].forEach(([f, at]) => this.tone(f, { at, dur: 0.14, gain: 0.3, type: 'sawtooth' }));
      this.tone(1047, { at: 0.56, dur: 0.9, gain: 0.22, type: 'sawtooth' });
      this.tone(523, { at: 0.56, dur: 0.9, gain: 0.14, type: 'square' });
    }

    failure() {
      [[330, 0], [311, 0.2], [294, 0.4], [262, 0.6]].forEach(([f, at]) => this.tone(f, { at, dur: 0.2, gain: 0.26, type: 'sawtooth' }));
    }
  }

  // Sparks: square pixels, gravity, no fade curve a console couldn't afford -----------------
  class Sparks {
    constructor(canvas, stage) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.stage = stage; // the element whose coordinate space we draw in
      this.parts = [];
      this.running = false;
      this.canvas.width = stage.offsetWidth;
      this.canvas.height = stage.offsetHeight;
    }

    /** x, y in stage units. */
    burst(x, y, { count = 50, power = 1, colors } = {}) {
      if (reducedMotion()) return;
      const palette = colors ?? ['#fff2c2', '#f6d77a', '#e4bd5a', '#c9952e', '#ffffff'];
      for (let i = 0; i < count; i++) {
        const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.6;
        const v = (3 + Math.random() * 9) * power;
        this.parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 30 + Math.random() * 30, size: 3 + Math.floor(Math.random() * 3) * 2, color: palette[(Math.random() * palette.length) | 0] });
      }
      if (!this.running) {
        this.running = true;
        requestAnimationFrame(() => this.frame());
      }
    }

    frame() {
      const { ctx, canvas } = this;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const p of this.parts) {
        p.vy += 0.45;
        p.x += p.vx;
        p.y += p.vy;
        p.life -= 1;
        if (p.life < 12 && p.life % 2) continue; // flicker out, like a sprite with no alpha
        ctx.fillStyle = p.color;
        ctx.fillRect(Math.round(p.x), Math.round(p.y), p.size, p.size);
      }
      this.parts = this.parts.filter((p) => p.life > 0);
      if (this.parts.length) requestAnimationFrame(() => this.frame());
      else {
        this.running = false;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    }
  }

  // Numbers ------------------------------------------------------------------------------
  const format = (n) => Math.round(n).toLocaleString('en-GB');

  function countUp(el, from, to, { ms = 900, onStep } = {}) {
    if (reducedMotion() || from === to) {
      el.textContent = format(to);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const start = performance.now();
      let lastStep = from;
      const step = (now) => {
        const t = Math.min(1, (now - start) / ms);
        const value = from + (to - from) * t; // linear: a console counter, not a tween
        const text = format(value);
        if (el.textContent !== text) el.textContent = text;
        if (onStep && Math.abs(value - lastStep) >= Math.max(1, Math.abs(to - from) / 12)) {
          onStep();
          lastStep = value;
        }
        if (t < 1) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
  }

  // Typewriter ---------------------------------------------------------------------------
  /**
   * Types `text` into `el`. Returns { done, cancel }. Cancelling finishes the text at once,
   * so a skipped briefing still reads in full.
   */
  function typewriter(el, text, { cps = 46, onKey } = {}) {
    let cancelled = false;
    el.textContent = '';
    if (reducedMotion()) {
      el.textContent = text;
      return { done: Promise.resolve(), cancel() {} };
    }
    let timer;
    let finish;
    const done = new Promise((resolve) => {
      finish = resolve;
      let i = 0;
      const tick = () => {
        if (cancelled) return;
        i += 1;
        el.textContent = text.slice(0, i);
        if (onKey && text[i - 1] !== ' ') onKey();
        if (i >= text.length) {
          cancelled = true;
          resolve();
        } else timer = setTimeout(tick, text[i - 1] === '\n' ? 220 : 1000 / cps);
      };
      tick();
    });
    // Cancelling finishes at once: the old timer is cleared, so it can never write over
    // whatever is typed into the element next.
    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      clearTimeout(timer);
      el.textContent = text;
      finish();
    };
    return { done, cancel };
  }

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  return { Sfx, Sparks, countUp, typewriter, format, reducedMotion, wait };
})();

globalThis.Fx = Fx;
