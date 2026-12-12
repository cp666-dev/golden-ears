// Golden Ears: the bits that make it feel alive. Interface sounds (synthesised, quiet, never
// during listening), gold sparks, counting numbers, and the ambient backdrop. No engine here.

const Fx = (() => {
  const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Interface sounds ---------------------------------------------------------------------
  // Played by the page, not the engine, and kept well under the music so they never colour
  // what the player is judging. Each is a few oscillators with an envelope.
  class Sfx {
    constructor() {
      this.enabled = true;
      this.ctx = undefined;
      this.out = undefined;
    }

    /** Browsers start audio only after a gesture; call this from one. */
    unlock() {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        this.ctx = new AC();
        this.out = this.ctx.createGain();
        this.out.gain.value = 0.16;
        const comp = this.ctx.createDynamicsCompressor();
        this.out.connect(comp).connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    }

    tone(freq, { at = 0, dur = 0.12, type = 'sine', gain = 0.5, attack = 0.004, glide, detune = 0 } = {}) {
      if (!this.enabled || !this.ctx) return;
      const t = this.ctx.currentTime + at;
      const osc = this.ctx.createOscillator();
      const env = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);
      osc.detune.value = detune;
      if (glide) osc.frequency.exponentialRampToValueAtTime(glide, t + dur);
      env.gain.setValueAtTime(0, t);
      env.gain.linearRampToValueAtTime(gain, t + attack);
      env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(env).connect(this.out);
      osc.start(t);
      osc.stop(t + dur + 0.05);
    }

    noise({ at = 0, dur = 0.25, gain = 0.25, from = 800, to = 5000, q = 1.2 } = {}) {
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
      env.gain.setValueAtTime(0, t);
      env.gain.linearRampToValueAtTime(gain, t + dur * 0.3);
      env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(bp).connect(env).connect(this.out);
      src.start(t);
    }

    hover() { this.tone(2400, { dur: 0.03, gain: 0.06, type: 'triangle' }); }
    tick() { this.tone(1800, { dur: 0.04, gain: 0.12, type: 'triangle' }); }
    place() {
      this.tone(880, { dur: 0.09, gain: 0.28, type: 'triangle', glide: 1320 });
      this.tone(1760, { at: 0.02, dur: 0.06, gain: 0.08 });
    }
    toggle(on) { this.tone(on ? 660 : 495, { dur: 0.08, gain: 0.22, type: 'triangle' }); }
    lock() {
      this.noise({ dur: 0.35, gain: 0.22, from: 600, to: 6000 });
      this.tone(330, { at: 0.05, dur: 0.25, gain: 0.25, glide: 660 });
    }
    hint() { this.tone(520, { dur: 0.2, gain: 0.2, type: 'triangle', glide: 390 }); }
    count() { this.tone(2600 + Math.random() * 300, { dur: 0.025, gain: 0.05, type: 'triangle' }); }

    /** A chord that gets brighter and fuller with the grade. */
    verdict(gradeId) {
      const chords = {
        golden: [523.25, 659.25, 783.99, 1046.5, 1318.5, 1568],
        sharp: [523.25, 659.25, 783.99, 1046.5],
        close: [440, 554.37, 659.25],
        warm: [392, 466.16],
        off: [293.66, 277.18],
      };
      const notes = chords[gradeId] ?? chords.off;
      notes.forEach((f, i) => this.tone(f, { at: i * 0.055, dur: 0.9 - i * 0.05, gain: 0.22 / Math.sqrt(i + 1), type: i ? 'sine' : 'triangle' }));
      if (gradeId === 'golden') this.noise({ at: 0.12, dur: 0.9, gain: 0.08, from: 6000, to: 12000, q: 0.7 });
    }

    fanfare() {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => this.tone(f, { at: i * 0.12, dur: 0.6, gain: 0.2, type: 'triangle' }));
      this.tone(1568, { at: 0.5, dur: 1.4, gain: 0.12 });
    }
  }

  // Sparks -------------------------------------------------------------------------------
  // One full-screen canvas that only animates while there are particles in flight.
  class Sparks {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.parts = [];
      this.running = false;
      this.resize();
      window.addEventListener('resize', () => this.resize());
    }

    resize() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      this.dpr = dpr;
      this.canvas.width = Math.round(innerWidth * dpr);
      this.canvas.height = Math.round(innerHeight * dpr);
    }

    burst(x, y, { count = 60, power = 1, spread = Math.PI * 2, angle = -Math.PI / 2, colors } = {}) {
      if (reducedMotion()) return;
      const palette = colors ?? ['#fff1cc', '#ffe3a3', '#f0c66b', '#d9a34a', '#fffaf0'];
      for (let i = 0; i < count; i++) {
        const a = angle + (Math.random() - 0.5) * spread;
        const v = (2 + Math.random() * 7) * power;
        this.parts.push({
          x,
          y,
          vx: Math.cos(a) * v,
          vy: Math.sin(a) * v,
          life: 1,
          decay: 0.008 + Math.random() * 0.018,
          size: 1 + Math.random() * 2.6,
          color: palette[(Math.random() * palette.length) | 0],
          twinkle: Math.random() * Math.PI * 2,
        });
      }
      if (!this.running) {
        this.running = true;
        requestAnimationFrame((t) => this.frame(t));
      }
    }

    frame() {
      const { ctx, dpr } = this;
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      ctx.globalCompositeOperation = 'lighter';
      for (const p of this.parts) {
        p.vx *= 0.975;
        p.vy = p.vy * 0.975 + 0.12;
        p.x += p.vx;
        p.y += p.vy;
        p.life -= p.decay;
        p.twinkle += 0.3;
        const alpha = Math.max(0, p.life) * (0.65 + 0.35 * Math.sin(p.twinkle));
        ctx.globalAlpha = alpha;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x * dpr, p.y * dpr, p.size * dpr * (0.6 + p.life * 0.6), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      this.parts = this.parts.filter((p) => p.life > 0);
      if (this.parts.length) requestAnimationFrame((t) => this.frame(t));
      else {
        this.running = false;
        ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      }
    }
  }

  // Numbers ------------------------------------------------------------------------------
  const format = (n) => Math.round(n).toLocaleString('en-GB');

  /** Count an element's number from `from` to `to`, easing out. Resolves when done. */
  function countUp(el, from, to, { ms = 900, onStep } = {}) {
    if (reducedMotion() || from === to) {
      el.textContent = format(to);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const start = performance.now();
      let last = from;
      const step = (now) => {
        const t = Math.min(1, (now - start) / ms);
        const eased = 1 - (1 - t) ** 4;
        const value = from + (to - from) * eased;
        const text = format(value);
        if (el.textContent !== text) el.textContent = text;
        if (onStep && Math.abs(value - last) >= Math.max(1, Math.abs(to - from) / 14)) {
          onStep();
          last = value;
        }
        if (t < 1) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
  }

  // Ambient backdrop ---------------------------------------------------------------------
  // Slow warm light behind everything, drawn small and blurred by CSS, so it costs almost
  // nothing. It swells with the music's level while a round plays.
  class Ambient {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.level = 0;
      this.target = 0;
      this.focus = 0.5;
      this.focusTarget = 0.5;
      this.t = Math.random() * 100;
      this.last = 0;
      this.resize();
      window.addEventListener('resize', () => this.resize());
      requestAnimationFrame((now) => this.frame(now));
    }

    resize() {
      // A quarter of the window is plenty: the CSS blur hides every pixel.
      this.canvas.width = Math.max(64, Math.round(innerWidth / 4));
      this.canvas.height = Math.max(48, Math.round(innerHeight / 4));
    }

    setLevel(v) { this.target = Math.max(0, Math.min(1, v)); }
    setFocus(u) { this.focusTarget = u; }

    frame(now) {
      requestAnimationFrame((n) => this.frame(n));
      if (document.hidden || now - this.last < 33) return; // 30 fps is plenty for light this soft
      const dt = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      this.t += dt * (reducedMotion() ? 0 : 1);
      this.level += (this.target - this.level) * 0.12;
      this.focus += (this.focusTarget - this.focus) * 0.04;
      const { ctx, canvas } = this;
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);
      const blob = (x, y, r, color, alpha) => {
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, color.replace('A', alpha.toFixed(3)));
        g.addColorStop(1, color.replace('A', '0'));
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      };
      const t = this.t;
      const lv = this.level;
      blob(w * (0.25 + 0.08 * Math.sin(t * 0.13)), h * (0.18 + 0.06 * Math.cos(t * 0.11)), w * 0.55, 'rgba(240,180,90,A)', 0.16 + lv * 0.08);
      blob(w * (0.82 + 0.06 * Math.cos(t * 0.09)), h * (0.86 + 0.05 * Math.sin(t * 0.15)), w * 0.5, 'rgba(190,110,60,A)', 0.12 + lv * 0.06);
      blob(w * this.focus, h * (0.55 + 0.03 * Math.sin(t * 0.7)), w * (0.22 + lv * 0.12), 'rgba(255,214,140,A)', 0.04 + lv * 0.16);
    }
  }

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  return { Sfx, Sparks, Ambient, countUp, format, reducedMotion, wait };
})();

globalThis.Fx = Fx;
