#!/usr/bin/env node
// Golden Ears offline music renderer.
//
// Renders four original 8-bar loops to 44.1 kHz / 16-bit stereo WAV files plus audio/songs.json.
// Plain Node, no dependencies, fully deterministic (seeded PRNG only).
//
//   node tools/render-music.mjs            (run from the golden-ears folder)
//   DEBUG=1 node tools/render-music.mjs    (also prints per-track levels)
//
// Seamless looping: every event list is scheduled for three consecutive passes of the loop and the
// whole chain (sends, reverb, delay, bus compressor, limiter) runs over the lot. Only the second
// pass is kept, so reverb/delay tails from the end of the loop are present at its start, and the
// limiter's look-ahead at the end of the kept pass already sees the next downbeat.

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SR = 44100;
const TAU = Math.PI * 2;
const HERE = dirname(fileURLToPath(import.meta.url));
const AUDIO_DIR = join(HERE, '..', 'audio');
const DEBUG = !!process.env.DEBUG;

// ------------------------------------------------------------------------------------ utilities

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashStr(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h;
}

const NOTE_IDX = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
function midi(name) {
  if (typeof name === 'number') return name;
  const m = /^([A-G])([#b]?)(-?\d)$/.exec(name);
  if (!m) throw new Error(`bad note ${name}`);
  return NOTE_IDX[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + (parseInt(m[3], 10) + 1) * 12;
}
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const dB = (x) => Math.pow(10, x / 20);
const cents = (c) => Math.pow(2, c / 1200);

function panGains(p) {
  const a = (Math.max(-1, Math.min(1, p)) + 1) * Math.PI / 4;
  return [Math.cos(a) * Math.SQRT2, Math.sin(a) * Math.SQRT2];
}

// Raised-cosine fade over the last `fn` samples of an `n`-sample voice. Every voice ends on this,
// so nothing is ever cut off abruptly.
function fadeOut(i, n, fn) {
  if (i < n - fn) return 1;
  const x = (n - i) / fn;
  return x <= 0 ? 0 : 0.5 - 0.5 * Math.cos(Math.PI * x);
}

// Attack / exponential decay to sustain / release after the gate, quadratic release ending at 0.
function adsr(t, a, d, s, gate, r) {
  const pre = (tt) => (tt < a ? tt / a : s + (1 - s) * Math.exp(-(tt - a) / d));
  if (t < gate) return pre(t);
  const x = (t - gate) / r;
  if (x >= 1) return 0;
  return pre(gate) * (1 - x) * (1 - x);
}

const smoothstep = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

// ------------------------------------------------------------------------- RBJ cookbook biquad

class Biquad {
  constructor(type, f, q = Math.SQRT1_2, gainDb = 0) {
    this.x1 = this.x2 = this.y1 = this.y2 = 0;
    this.set(type, f, q, gainDb);
  }
  set(type, f, q = Math.SQRT1_2, gainDb = 0) {
    f = Math.max(5, Math.min(f, SR * 0.47));
    const w0 = (TAU * f) / SR, cw = Math.cos(w0), sw = Math.sin(w0), alpha = sw / (2 * q);
    const A = Math.pow(10, gainDb / 40);
    let b0, b1, b2, a0, a1, a2;
    switch (type) {
      case 'lp': b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
      case 'hp': b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
      case 'bp': b0 = alpha; b1 = 0; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
      case 'peak': b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A; break;
      case 'lowshelf': {
        const s = 2 * Math.sqrt(A) * alpha;
        b0 = A * (A + 1 - (A - 1) * cw + s); b1 = 2 * A * (A - 1 - (A + 1) * cw); b2 = A * (A + 1 - (A - 1) * cw - s);
        a0 = A + 1 + (A - 1) * cw + s; a1 = -2 * (A - 1 + (A + 1) * cw); a2 = A + 1 + (A - 1) * cw - s; break;
      }
      case 'highshelf': {
        const s = 2 * Math.sqrt(A) * alpha;
        b0 = A * (A + 1 + (A - 1) * cw + s); b1 = -2 * A * (A - 1 + (A + 1) * cw); b2 = A * (A + 1 + (A - 1) * cw - s);
        a0 = A + 1 - (A - 1) * cw + s; a1 = 2 * (A - 1 - (A + 1) * cw); a2 = A + 1 - (A - 1) * cw - s; break;
      }
      default: throw new Error(type);
    }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
  }
  process(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

// --------------------------------------------------------------------------- PolyBLEP oscillators

function blep(t, dt) {
  if (t < dt) { t /= dt; return t + t - t * t - 1; }
  if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
  return 0;
}
const sawAt = (ph, dt) => 2 * ph - 1 - blep(ph, dt);
function sqrAt(ph, dt) {
  let v = ph < 0.5 ? 1 : -1;
  v += blep(ph, dt);
  let p2 = ph + 0.5; if (p2 >= 1) p2 -= 1;
  return v - blep(p2, dt);
}

// ------------------------------------------------------------------------------------- tracks

function writer(tr, s0, pan) {
  const [gl, gr] = panGains(pan ?? 0);
  const L = tr.L, R = tr.R, n = tr.n;
  return (i, v) => { const k = s0 + i; if (k >= 0 && k < n) { L[k] += v * gl; R[k] += v * gr; } };
}
function writer2(tr, s0) {
  const L = tr.L, R = tr.R, n = tr.n;
  return (i, l, r) => { const k = s0 + i; if (k >= 0 && k < n) { L[k] += l; R[k] += r; } };
}

// ----------------------------------------------------------------------------------- drums

function kick(tr, s0, e) {
  const vel = e.vel, f0 = e.f0 ?? 165, f1 = e.f1 ?? 48, pd = e.pd ?? 0.032, ad = e.ad ?? 0.3;
  const click = e.click ?? 0.3, drive = e.drive ?? 1.6, td = Math.tanh(drive);
  const n = Math.round(ad * 5 * SR), fn = Math.round(n * 0.35);
  const rng = mulberry32(e.seed), out = writer(tr, s0, e.pan);
  const hp = new Biquad('hp', 2500, 0.7), lp = new Biquad('lp', e.clickLp ?? 9000, 0.7);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph += (f1 + (f0 - f1) * Math.exp(-t / pd)) / SR;
    if (ph >= 1) ph -= 1;
    const env = Math.exp(-t / ad) * Math.min(1, t / 0.0007) * fadeOut(i, n, fn);
    let v = Math.tanh(drive * Math.sin(TAU * ph) * env) / td;
    v += lp.process(hp.process(rng() * 2 - 1)) * click * Math.exp(-t / 0.0025) * Math.min(1, t / 0.0003);
    out(i, v * vel);
  }
}

function snare(tr, s0, e) {
  const vel = e.vel, tone = e.tone ?? 190, decay = e.decay ?? 0.15, bodyDecay = e.bodyDecay ?? 0.06;
  const toneAmt = e.toneAmt ?? 0.55, noiseAmt = e.noiseAmt ?? 0.75;
  const n = Math.round(Math.max(decay, bodyDecay) * 6 * SR), fn = Math.round(n * 0.4);
  const rng = mulberry32(e.seed), out = writer(tr, s0, e.pan);
  const hp = new Biquad('hp', e.hp ?? 1100, 0.7), lp = new Biquad('lp', e.lp ?? 11000, 0.7);
  const snap = new Biquad('peak', 4500, 1.2, 5);
  let p1 = 0, p2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR, bend = 1 + 0.45 * Math.exp(-t / 0.009);
    p1 += (tone * bend) / SR; p2 += (tone * 1.78 * bend) / SR;
    const body = (Math.sin(TAU * p1) * 0.65 + Math.sin(TAU * p2) * 0.35) * Math.exp(-t / bodyDecay);
    const nz = snap.process(lp.process(hp.process(rng() * 2 - 1))) * Math.exp(-t / decay);
    const a = Math.min(1, t / 0.0005) * fadeOut(i, n, fn);
    out(i, (body * toneAmt + nz * noiseAmt) * a * vel);
  }
}

function clap(tr, s0, e) {
  const vel = e.vel, tail = e.tail ?? 0.13;
  const n = Math.round((0.03 + tail * 6) * SR), fn = Math.round(n * 0.4);
  const rng = mulberry32(e.seed), out = writer(tr, s0, e.pan);
  const bp = new Biquad('bp', e.freq ?? 1300, 1.1), hp = new Biquad('hp', 700, 0.7), air = new Biquad('peak', 6000, 0.8, 4);
  const bursts = [0, 0.0095, 0.019, 0.029];
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let env = 0;
    for (let b = 0; b < bursts.length; b++) {
      const dt = t - bursts[b];
      if (dt >= 0) env += (b === 3 ? 1 : 0.8) * Math.exp(-dt / (b === 3 ? tail : 0.0045)) * Math.min(1, dt / 0.0004);
    }
    const v = air.process(hp.process(bp.process(rng() * 2 - 1))) * 2.2;
    out(i, v * env * fadeOut(i, n, fn) * vel);
  }
}

// 808-style metallic bank of six PolyBLEP squares plus high-passed noise.
const METAL = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0];
function metal(tr, s0, e, opts) {
  const vel = e.vel, decay = e.decay ?? opts.decay, mul = opts.mul ?? 1;
  const n = Math.round((decay * 6 + 0.005) * SR), fn = Math.round(n * 0.4);
  const rng = mulberry32(e.seed), out = writer(tr, s0, e.pan);
  const bp = new Biquad('bp', opts.bp ?? 10000, opts.bpq ?? 0.9), hp1 = new Biquad('hp', opts.hp ?? 7000, 0.7);
  const hp2 = new Biquad('hp', opts.noiseHp ?? 8000, 0.7), lp = new Biquad('lp', opts.lp ?? 17000, 0.7);
  const ph = METAL.map(() => rng()), dts = METAL.map((f) => (f * mul) / SR);
  const metalAmt = opts.metal ?? 0.55, noiseAmt = opts.noise ?? 0.6;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let m = 0;
    for (let k = 0; k < 6; k++) {
      m += sqrAt(ph[k], dts[k]);
      ph[k] += dts[k]; if (ph[k] >= 1) ph[k] -= 1;
    }
    const mt = hp1.process(bp.process(m / 6));
    const nz = hp2.process(rng() * 2 - 1);
    const env = Math.exp(-t / decay) * Math.min(1, t / (opts.attack ?? 0.0004)) * fadeOut(i, n, fn);
    out(i, lp.process(mt * metalAmt + nz * noiseAmt) * env * vel);
  }
}
const hat = (tr, s0, e) => metal(tr, s0, e, { decay: 0.045, mul: e.mul ?? 1.0, metal: 0.6, noise: 0.55 });
const ride = (tr, s0, e) => metal(tr, s0, e, { decay: 0.7, mul: 2.17, bp: 7500, bpq: 0.5, hp: 4000, noiseHp: 9000, metal: 0.8, noise: 0.25 });
const crash = (tr, s0, e) => metal(tr, s0, e, { decay: 1.2, mul: 1.63, bp: 6500, bpq: 0.4, hp: 3500, noiseHp: 4500, metal: 0.45, noise: 0.7, attack: 0.001 });

function shaker(tr, s0, e) {
  const vel = e.vel, att = e.att ?? 0.009, dec = e.dec ?? 0.045;
  const n = Math.round((att + dec * 6) * SR), fn = Math.round(n * 0.4);
  const rng = mulberry32(e.seed), out = writer(tr, s0, e.pan);
  const bp = new Biquad('bp', e.freq ?? 7500, 0.8), hp = new Biquad('hp', 4500, 0.7);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const env = t < att ? (t / att) * (t / att) : Math.exp(-(t - att) / dec);
    out(i, hp.process(bp.process(rng() * 2 - 1)) * 1.6 * env * fadeOut(i, n, fn) * vel);
  }
}

function tom(tr, s0, e) {
  const vel = e.vel, f = e.freq, ad = e.ad ?? 0.28;
  const n = Math.round(ad * 5 * SR), fn = Math.round(n * 0.4);
  const rng = mulberry32(e.seed), out = writer(tr, s0, e.pan);
  const bp = new Biquad('bp', f * 3, 1.5);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph += (f * (1 + 0.6 * Math.exp(-t / 0.035))) / SR;
    const env = Math.exp(-t / ad) * Math.min(1, t / 0.0008) * fadeOut(i, n, fn);
    const nz = bp.process(rng() * 2 - 1) * Math.exp(-t / 0.03) * 0.5;
    out(i, (Math.tanh(1.4 * Math.sin(TAU * ph)) * 0.9 + nz) * env * vel);
  }
}

function rim(tr, s0, e) {
  const vel = e.vel, n = Math.round(0.12 * SR), fn = Math.round(n * 0.5);
  const rng = mulberry32(e.seed), out = writer(tr, s0, e.pan);
  const bp = new Biquad('bp', 2600, 1.4);
  let p1 = 0, p2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    p1 += 1720 / SR; p2 += 480 / SR;
    const v = Math.sin(TAU * p1) * 0.5 * Math.exp(-t / 0.012) + Math.sin(TAU * p2) * 0.45 * Math.exp(-t / 0.022)
      + bp.process(rng() * 2 - 1) * 0.9 * Math.exp(-t / 0.008);
    out(i, v * Math.min(1, t / 0.0003) * fadeOut(i, n, fn) * vel);
  }
}

// Brush: a soft-attack noise "tap" or a longer swish whose band sweeps upward.
function brush(tr, s0, e) {
  const vel = e.vel, swish = e.len ?? 0;
  const att = swish ? swish * 0.6 : 0.004, dec = swish ? swish * 0.5 : (e.dec ?? 0.11);
  const n = Math.round((att + dec * 5) * SR), fn = Math.round(n * 0.4);
  const rng = mulberry32(e.seed), out = writer(tr, s0, e.pan);
  const bp = new Biquad('bp', 3000, 0.6), hp = new Biquad('hp', 1400, 0.7);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    if (swish && (i & 31) === 0) bp.set('bp', 2200 + 3800 * Math.min(1, t / (att + dec)), 0.6);
    const env = t < att ? smoothstep(t / att) : Math.exp(-(t - att) / dec);
    out(i, hp.process(bp.process(rng() * 2 - 1)) * 1.4 * env * fadeOut(i, n, fn) * vel);
  }
}

function tambourine(tr, s0, e) {
  const vel = e.vel, dec = e.dec ?? 0.11;
  const n = Math.round((0.02 + dec * 6) * SR), fn = Math.round(n * 0.4);
  const rng = mulberry32(e.seed), out = writer(tr, s0, e.pan);
  const bp = new Biquad('bp', 8200, 1.2), hp = new Biquad('hp', 5500, 0.7);
  const parts = [5300, 6950, 8800, 10900, 12700].map((f) => f * (1 + (rng() - 0.5) * 0.02));
  const ph = parts.map(() => rng());
  const hits = [0, 0.0045, 0.011];
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let env = 0;
    for (let h = 0; h < 3; h++) { const dt = t - hits[h]; if (dt >= 0) env += [1, 0.6, 0.45][h] * Math.exp(-dt / dec) * Math.min(1, dt / 0.0004); }
    let ring = 0;
    for (let k = 0; k < parts.length; k++) { ph[k] += parts[k] / SR; ring += Math.sin(TAU * ph[k]); }
    const v = hp.process(bp.process(rng() * 2 - 1)) * 1.3 + ring * 0.06 * Math.exp(-t / (dec * 1.4));
    out(i, v * env * 0.6 * fadeOut(i, n, fn) * vel);
  }
}

// ---------------------------------------------------------------------------------- pitched

function sawBass(tr, s0, e) {
  const f = mtof(e.note), vel = e.vel, gate = e.len, rel = 0.03;
  const n = Math.round((gate + rel) * SR), out = writer(tr, s0, e.pan);
  const rng = mulberry32(e.seed);
  const lp = new Biquad('lp', 400, 1.1);
  const d1 = (f * cents(-6)) / SR, d2 = (f * cents(6)) / SR;
  let p1 = rng(), p2 = rng(), ps = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    if ((i & 15) === 0) lp.set('lp', 240 + 2200 * vel * Math.exp(-t / 0.07), 1.1);
    const s = (sawAt(p1, d1) + sawAt(p2, d2)) * 0.5;
    p1 += d1; if (p1 >= 1) p1 -= 1;
    p2 += d2; if (p2 >= 1) p2 -= 1;
    ps += f / SR;
    const v = lp.process(s) * 0.8 + Math.sin(TAU * ps) * 0.55;
    out(i, v * adsr(t, 0.002, 0.15, 0.7, gate, rel) * vel);
  }
}

// Lush detuned-saw pad / string section: stereo spread of detuned PolyBLEP saws through LP biquads.
function sawPad(tr, s0, e) {
  const f = mtof(e.note), vel = e.vel, gate = e.len;
  const a = e.a ?? 0.45, r = e.r ?? 0.9, voices = e.voices ?? 5, det = e.detune ?? 14, spread = e.spread ?? 0.85;
  const vib = e.vib ?? 0;
  const n = Math.round((gate + r) * SR);
  const rng = mulberry32(e.seed), out = writer2(tr, s0);
  const lpL = new Biquad('lp', e.cutoff ?? 2400, 0.6), lpR = new Biquad('lp', e.cutoff ?? 2400, 0.6);
  const osc = [];
  for (let k = 0; k < voices; k++) {
    const x = voices === 1 ? 0 : (k / (voices - 1)) * 2 - 1;
    const [gl, gr] = panGains(x * spread);
    osc.push({ dt: (f * cents(x * det + (rng() - 0.5) * 3)) / SR, ph: rng(), gl, gr, vp: rng() * TAU, vr: 4.6 + rng() * 1.2 });
  }
  const norm = 1 / Math.sqrt(voices);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let l = 0, rr = 0;
    for (let k = 0; k < voices; k++) {
      const o = osc[k];
      const dt = vib ? o.dt * (1 + vib * Math.sin(o.vp + TAU * o.vr * t) * Math.min(1, t / 0.6)) : o.dt;
      const s = sawAt(o.ph, dt);
      o.ph += dt; if (o.ph >= 1) o.ph -= 1;
      l += s * o.gl; rr += s * o.gr;
    }
    const env = adsr(t, a, 1.5, e.s ?? 0.8, gate, r) * vel * norm;
    out(i, lpL.process(l) * env, lpR.process(rr) * env);
  }
}

function pluckLead(tr, s0, e) {
  const f = mtof(e.note), vel = e.vel, gate = e.len, rel = 0.12;
  const n = Math.round((gate + rel) * SR), out = writer(tr, s0, e.pan);
  const rng = mulberry32(e.seed);
  const lp = new Biquad('lp', 3000, 1.6);
  const d1 = f / SR, d2 = (f * cents(7)) / SR;
  let p1 = rng(), p2 = rng(), p3 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    if ((i & 15) === 0) lp.set('lp', 900 + 7000 * (0.4 + 0.6 * vel) * Math.exp(-t / 0.14), 1.6);
    const vib = 1 + 0.0035 * Math.sin(TAU * 5.5 * t) * Math.min(1, Math.max(0, t - 0.2) / 0.3);
    const s = sawAt(p1, d1 * vib) * 0.6 + sqrAt(p2, d2 * vib) * 0.4;
    p1 += d1 * vib; if (p1 >= 1) p1 -= 1;
    p2 += d2 * vib; if (p2 >= 1) p2 -= 1;
    p3 += (2 * f * vib) / SR;
    const v = lp.process(s) + Math.sin(TAU * p3) * 0.18 * Math.exp(-t / 0.3);
    out(i, v * adsr(t, 0.002, 0.28, 0.32, gate, rel) * vel);
  }
}

// Two-operator FM electric piano: 1:1 body pair with decaying index, plus a fast 14:1 "tine" bark.
function fmEP(tr, s0, e) {
  const f = mtof(e.note), vel = e.vel, gate = e.len, rel = 0.16;
  const n = Math.round((gate + rel) * SR), out = writer(tr, s0, e.pan);
  const dec = 1.7 * Math.pow(261.6 / f, 0.35);
  for (let i = 0; i < n; i++) {
    const t = i / SR, w = TAU * f * t;
    const i1 = (0.5 + 1.6 * vel) * Math.exp(-t / 0.4) + 0.25;
    const i2 = (0.4 + 1.4 * vel) * Math.min(1, 400 / f) * Math.exp(-t / 0.025);
    const body = Math.sin(w + i1 * Math.sin(w));
    const tine = Math.sin(w + i2 * Math.sin(14 * w)) * Math.exp(-t / 0.5);
    const amp = Math.min(1, t / 0.0015) * (0.15 + 0.85 * Math.exp(-t / dec)) * adsr(t, 0.0001, 1, 1, gate, rel);
    out(i, (body * 0.75 + tine * 0.3) * amp * Math.pow(vel, 1.3));
  }
}

// Celesta / music-box bell: FM ratio 3 with a decaying index plus a faint 4th partial.
function bell(tr, s0, e) {
  const f = mtof(e.note), vel = e.vel, gate = e.len, rel = 0.25;
  const n = Math.round((gate + rel) * SR), out = writer(tr, s0, e.pan);
  const dec = e.dec ?? 1.0;
  for (let i = 0; i < n; i++) {
    const t = i / SR, w = TAU * f * t;
    const idx = 1.3 * vel * Math.exp(-t / 0.07) + 0.25;
    const v = Math.sin(w + idx * Math.sin(3 * w)) + 0.18 * Math.sin(4.0 * w + 0.3) * Math.exp(-t / 0.15);
    const amp = Math.min(1, t / 0.001) * Math.exp(-t / dec) * adsr(t, 0.0001, 1, 1, gate, rel);
    out(i, v * amp * vel);
  }
}

// M1-style house organ: additive harmonics, upper partials brighter on the attack, chorused pair.
const ORGAN_H = [[1, 1], [2, 0.75], [3, 0.5], [4, 0.38], [5, 0.12], [6, 0.22], [8, 0.12]];
function organ(tr, s0, e) {
  const f = mtof(e.note), vel = e.vel, gate = e.len, rel = 0.07;
  const n = Math.round((gate + rel) * SR), out = writer2(tr, s0);
  const rng = mulberry32(e.seed);
  const [gl1, gr1] = panGains(-0.35), [gl2, gr2] = panGains(0.35);
  const ph0 = rng() * TAU;
  const lp = new Biquad('lp', 5200, 0.7), lp2 = new Biquad('lp', 5200, 0.7);
  const fB = f * cents(5);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let a = 0, b = 0;
    const bright = 1 + 1.2 * Math.exp(-t / 0.03);
    for (let h = 0; h < ORGAN_H.length; h++) {
      const [m, amp] = ORGAN_H[h];
      if (f * m > 16000) continue;
      const g = m >= 4 ? amp * bright : amp;
      a += g * Math.sin(TAU * f * m * t + ph0 * m);
      b += g * Math.sin(TAU * fB * m * t + ph0 * m * 1.7);
    }
    const env = adsr(t, 0.002, 0.16, 0.35, gate, rel) * vel * 0.32;
    const A = lp.process(a) * env, B = lp2.process(b) * env;
    out(i, A * gl1 + B * gl2 * 0.7, A * gr1 + B * gr2 * 0.7);
  }
}

function houseBass(tr, s0, e) {
  const f = mtof(e.note), vel = e.vel, gate = e.len, rel = 0.03;
  const n = Math.round((gate + rel) * SR), out = writer(tr, s0, e.pan);
  const lp = new Biquad('lp', 300, 1.3);
  const dt = f / SR;
  let p = 0.5, ps = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    if ((i & 15) === 0) lp.set('lp', 170 + 1100 * vel * Math.exp(-t / 0.05), 1.3);
    const s = lp.process(sawAt(p, dt));
    p += dt; if (p >= 1) p -= 1;
    ps += dt;
    const v = Math.tanh(1.5 * (s * 0.7 + Math.sin(TAU * ps) * 0.7)) * 0.8;
    out(i, v * adsr(t, 0.003, 0.2, 0.75, gate, rel) * vel);
  }
}

function subBass(tr, s0, e) {
  const f = mtof(e.note), vel = e.vel, gate = e.len, rel = 0.09;
  const n = Math.round((gate + rel) * SR), out = writer(tr, s0, e.pan);
  let p = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    p += f / SR;
    const s = Math.sin(TAU * p) + 0.22 * Math.sin(2 * TAU * p) + 0.06 * Math.sin(3 * TAU * p);
    out(i, Math.tanh(1.3 * s) * adsr(t, 0.012, 0.6, 0.8, gate, rel) * vel);
  }
}

function folkBass(tr, s0, e) {
  const f = mtof(e.note), vel = e.vel, gate = e.len, rel = 0.08;
  const n = Math.round((gate + rel) * SR), out = writer(tr, s0, e.pan);
  const lp = new Biquad('lp', 700, 0.9);
  const dt = f / SR;
  let p = 0.5, ps = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    if ((i & 15) === 0) lp.set('lp', 380 + 900 * vel * Math.exp(-t / 0.08), 0.9);
    const s = lp.process(sawAt(p, dt));
    p += dt; if (p >= 1) p -= 1;
    ps += dt;
    out(i, (s * 0.55 + Math.sin(TAU * ps) * 0.75) * adsr(t, 0.004, 0.45, 0.45, gate, rel) * vel);
  }
}

// Karplus-Strong string: noise-filled delay line, averaging loss filter, allpass fractional tuning,
// pluck-position comb on the excitation. Damped by a release ramp at the end of the gate.
function ksGuitar(tr, s0, e) {
  const f = mtof(e.note) * cents(e.detune ?? 0), vel = e.vel, gate = e.len, rel = 0.09;
  const n = Math.round((gate + rel) * SR), out = writer(tr, s0, e.pan);
  const rng = mulberry32(e.seed);
  let D = SR / f - 0.5, Di = Math.floor(D), fr = D - Di;
  if (fr < 0.2) { Di -= 1; fr += 1; }
  const C = (1 - fr) / (1 + fr);
  const buf = new Float64Array(Di);
  // Excitation: two-pole low-passed noise (softer for quieter plucks), pluck-position comb,
  // DC removed and normalised so every pluck starts at the same peak level.
  const bright = 0.18 + 0.3 * vel;
  let s1 = 0, s2 = 0;
  const raw = new Float64Array(Di);
  for (let w = 0; w < 2; w++) for (let k = 0; k < Di; k++) { s1 += bright * ((rng() * 2 - 1) - s1); s2 += bright * (s1 - s2); if (w) raw[k] = s2; }
  const pp = Math.max(1, Math.round(Di * (e.pos ?? 0.14)));
  let mean = 0, pk = 1e-9;
  for (let k = 0; k < Di; k++) { buf[k] = raw[k] - (k >= pp ? raw[k - pp] : 0); mean += buf[k]; }
  mean /= Di;
  for (let k = 0; k < Di; k++) { buf[k] -= mean; pk = Math.max(pk, Math.abs(buf[k])); }
  for (let k = 0; k < Di; k++) buf[k] /= pk;
  const t60 = e.t60 ?? 3.2;
  const rho = Math.pow(10, -3 / (t60 * f));
  let idx = 0, prev = 0, apx = 0, apy = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const o = buf[idx];
    const avg = 0.5 * (o + prev); prev = o;
    const ap = C * avg + apx - C * apy; apx = avg; apy = ap;
    buf[idx] = rho * ap;
    if (++idx >= Di) idx = 0;
    out(i, avg * adsr(t, 0.001, 10, 1, gate, rel) * vel);
  }
}

// Breathy whistle / flute lead: sine with delayed vibrato, a little 2nd/3rd harmonic and breath noise.
function whistle(tr, s0, e) {
  const f = mtof(e.note), vel = e.vel, gate = e.len, rel = 0.12;
  const n = Math.round((gate + rel) * SR), out = writer(tr, s0, e.pan);
  const rng = mulberry32(e.seed);
  const bp = new Biquad('bp', f * 2, 6), hp = new Biquad('hp', 3000, 0.7);
  let p = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const vib = 1 + 0.004 * Math.sin(TAU * 5.3 * t) * smoothstep((t - 0.18) / 0.35);
    const scoop = 1 - 0.012 * Math.exp(-t / 0.03);
    p += (f * vib * scoop) / SR;
    const s = Math.sin(TAU * p) + 0.1 * Math.sin(2 * TAU * p) + 0.04 * Math.sin(3 * TAU * p);
    const breath = bp.process(rng() * 2 - 1) * 0.25 + hp.process(rng() * 2 - 1) * 0.05 * Math.exp(-t / 0.08);
    out(i, (s + breath) * adsr(t, 0.035, 0.25, 0.8, gate, rel) * vel);
  }
}

// ------------------------------------------------------------------------- effects / processors

const COMBS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASSES = [556, 441, 341, 225];
// Freeverb (Jezar) with pre-delay and band-limited input.
function freeverb(inL, inR, o) {
  const N = inL.length, size = o.size ?? 1, fb = (o.room ?? 0.8) * 0.28 + 0.7, damp = (o.damp ?? 0.5) * 0.4;
  const width = o.width ?? 1, wet1 = width / 2 + 0.5, wet2 = (1 - width) / 2;
  const mk = (len) => ({ b: new Float64Array(Math.max(1, Math.round(len * size))), i: 0, s: 0 });
  const cL = COMBS.map((c) => mk(c)), cR = COMBS.map((c) => mk(c + 23));
  const aL = ALLPASSES.map((c) => mk(c)), aR = ALLPASSES.map((c) => mk(c + 23));
  const pd = Math.max(1, Math.round((o.predelay ?? 0.015) * SR)), pbuf = new Float64Array(pd);
  let pi = 0;
  const hp = new Biquad('hp', o.hp ?? 250, 0.7), lp = new Biquad('lp', o.lp ?? 8000, 0.7);
  const outL = new Float32Array(N), outR = new Float32Array(N);
  const comb = (c, x) => {
    const y = c.b[c.i];
    c.s = y * (1 - damp) + c.s * damp;
    c.b[c.i] = x + c.s * fb;
    if (++c.i >= c.b.length) c.i = 0;
    return y;
  };
  const ap = (a, x) => {
    const y = a.b[a.i];
    a.b[a.i] = x + y * 0.5;
    if (++a.i >= a.b.length) a.i = 0;
    return y - x;
  };
  for (let n = 0; n < N; n++) {
    const x0 = lp.process(hp.process((inL[n] + inR[n]) * 0.5));
    const x = pbuf[pi] * 0.03 + (n & 1 ? 1e-20 : -1e-20);
    pbuf[pi] = x0; if (++pi >= pd) pi = 0;
    let l = 0, r = 0;
    for (let k = 0; k < 8; k++) { l += comb(cL[k], x); r += comb(cR[k], x); }
    for (let k = 0; k < 4; k++) { l = ap(aL[k], l); r = ap(aR[k], r); }
    outL[n] = l * wet1 + r * wet2;
    outR[n] = r * wet1 + l * wet2;
  }
  return [outL, outR];
}

// Tempo-synced ping-pong delay with band-limited, slightly saturating feedback.
function pingPong(inL, inR, o) {
  const N = inL.length, d = Math.round(o.time * SR), fb = o.fb ?? 0.4;
  const bL = new Float64Array(d), bR = new Float64Array(d);
  const hpL = new Biquad('hp', o.hp ?? 300, 0.7), lpL = new Biquad('lp', o.lp ?? 5000, 0.7);
  const hpR = new Biquad('hp', o.hp ?? 300, 0.7), lpR = new Biquad('lp', o.lp ?? 5000, 0.7);
  const outL = new Float32Array(N), outR = new Float32Array(N);
  let i = 0;
  for (let n = 0; n < N; n++) {
    const oL = bL[i], oR = bR[i];
    bL[i] = lpL.process(hpL.process((inL[n] + inR[n]) * 0.5 + Math.tanh(fb * oR)));
    bR[i] = lpR.process(hpR.process(Math.tanh(fb * oL)));
    if (++i >= d) i = 0;
    outL[n] = oL; outR[n] = oR;
  }
  return [outL, outR];
}

function eqFx(bands) {
  return (tr) => {
    for (const ch of [tr.L, tr.R]) {
      const fs = bands.map(([type, f, q, g]) => new Biquad(type, f, q, g));
      for (let n = 0; n < ch.length; n++) { let x = ch[n]; for (const b of fs) x = b.process(x); ch[n] = x; }
    }
  };
}
function satFx(drive) {
  const td = Math.tanh(drive);
  return (tr) => { for (const ch of [tr.L, tr.R]) for (let n = 0; n < ch.length; n++) ch[n] = Math.tanh(drive * ch[n]) / td; };
}

// ------------------------------------------------------------------------------- song context

function makeCtx(song) {
  const spb = 60 / song.bpm;
  const loopN = Math.round(song.bars * 4 * spb * SR);
  const N = 2 * loopN + Math.round(1.2 * SR);
  const loopBeats = song.bars * 4;
  const tracks = [];
  const ctx = {
    spb, loopN, N, loopBeats, tracks,
    rng: (name) => mulberry32(hashStr(`${song.id}:${name}`)),
    // Sample index of beat position b in pass p.
    at: (b, p) => p * loopN + Math.round(b * spb * SR),
    track(name, opts = {}) {
      const t = { name, L: new Float32Array(N), R: new Float32Array(N), n: N, gain: dB(opts.gain ?? 0),
        rev: opts.rev ?? 0, dly: opts.dly ?? 0, gated: opts.gated ?? 0, fx: opts.fx ?? [], events: [] };
      tracks.push(t);
      return t;
    },
    // Humanised event list for a track: timing jitter (ms) and velocity variation, seeded per track.
    seq(tr, inst, h = {}) {
      const rng = ctx.rng(`seq:${tr.name}:${tr.events.length}`);
      const tj = h.timeMs ?? 4, vj = h.vel ?? 0.08;
      return (t, props = {}) => {
        const ev = { vel: 1, pan: 0, ...h.defaults, ...props };
        let tt = t + ((rng() - rng()) * tj) / 1000 / spb;
        if (props.exact) tt = t;
        ev.t = Math.min(loopBeats - 1e-6, Math.max(0, tt));
        ev.vel = Math.max(0.05, ev.vel * (1 + (rng() - rng()) * vj));
        ev.seed = (rng() * 4294967296) >>> 0;
        if (ev.dur != null) ev.len = ev.dur * spb;
        if (typeof ev.note === 'string') ev.note = midi(ev.note);
        tr.events.push({ inst, ev });
        return ev;
      };
    },
  };
  return ctx;
}

// Duck a track against kick hits (sidechain pump): fast dip, smooth recovery.
function duckFx(ctx, beats, depth, relS) {
  return (tr) => {
    const g = new Float32Array(ctx.N).fill(1);
    const attN = Math.round(0.004 * SR), relN = Math.round(relS * SR);
    for (let p = 0; p < 3; p++) for (const b of beats) {
      const s0 = ctx.at(b, p);
      for (let i = 0; i < attN + relN; i++) {
        const k = s0 + i; if (k >= ctx.N) break;
        const dip = i < attN ? i / attN : 1 - smoothstep((i - attN) / relN);
        const v = 1 - depth * dip;
        if (v < g[k]) g[k] = v;
      }
    }
    for (let n = 0; n < ctx.N; n++) { tr.L[n] *= g[n]; tr.R[n] *= g[n]; }
  };
}

// Stereo tremolo (autopan), phase locked to the loop so it repeats exactly.
function tremoloFx(ctx, cyclesPerBeat, depth) {
  return (tr) => {
    const w = (TAU * cyclesPerBeat) / (ctx.spb * SR);
    for (let n = 0; n < ctx.N; n++) {
      const ph = w * (n % ctx.loopN);
      tr.L[n] *= 1 - depth * (0.5 + 0.5 * Math.sin(ph));
      tr.R[n] *= 1 - depth * (0.5 - 0.5 * Math.sin(ph));
    }
  };
}

// ------------------------------------------------------------------------------- master chain

function compress(L, R, o) {
  const aA = Math.exp(-1 / (o.att * SR)), aR = Math.exp(-1 / (o.rel * SR));
  const thr = o.thr, ratio = o.ratio, knee = o.knee ?? 6, slope = 1 / ratio - 1;
  let env = 0;
  for (let n = 0; n < L.length; n++) {
    const x = Math.max(Math.abs(L[n]), Math.abs(R[n]));
    const over = 20 * Math.log10(x + 1e-12) - thr;
    let gr;
    if (2 * over < -knee) gr = 0;
    else if (2 * Math.abs(over) <= knee) gr = (slope * (over + knee / 2) ** 2) / (2 * knee);
    else gr = slope * over;
    env = gr < env ? aA * env + (1 - aA) * gr : aR * env + (1 - aR) * gr;
    const g = Math.pow(10, env / 20);
    L[n] *= g; R[n] *= g;
  }
}

function softClip(L, R, knee) {
  const k = knee, span = 1 - knee;
  const f = (x) => { const a = Math.abs(x); return a <= k ? x : Math.sign(x) * (k + span * Math.tanh((a - k) / span)); };
  for (let n = 0; n < L.length; n++) { L[n] = f(L[n]); R[n] = f(R[n]); }
}

// Look-ahead peak limiter: sliding-minimum gain over the look-ahead window, release, then a
// moving average of the same window so the gain is smooth yet never exceeds the requirement.
function limit(L, R, ceiling, lookS = 0.003, relS = 0.12) {
  const N = L.length, W = Math.round(lookS * SR);
  const req = new Float64Array(N);
  for (let n = 0; n < N; n++) { const p = Math.max(Math.abs(L[n]), Math.abs(R[n])); req[n] = p > ceiling ? ceiling / p : 1; }
  const m = new Float64Array(N), dq = new Int32Array(N);
  let h = 0, t = 0;
  for (let n = N - 1; n >= 0; n--) {
    while (t > h && req[dq[t - 1]] >= req[n]) t--;
    dq[t++] = n;
    while (dq[h] > n + W) h++;
    m[n] = req[dq[h]];
  }
  const a = Math.exp(-1 / (relS * SR));
  let g = 1;
  for (let n = 0; n < N; n++) { g = Math.min(m[n], a * g + (1 - a)); m[n] = g; }
  let acc = 0;
  const win = new Float64Array(W).fill(1);
  acc = W;
  for (let n = 0; n < N; n++) {
    acc += m[n] - win[n % W]; win[n % W] = m[n];
    const gg = acc / W;
    L[n] *= gg; R[n] *= gg;
  }
}

const rmsOf = (L, R, a = 0, b = L.length) => {
  let s = 0;
  for (let n = a; n < b; n++) s += L[n] * L[n] + R[n] * R[n];
  return Math.sqrt(s / (2 * (b - a)));
};

function masterChain(L, R, ctx, m) {
  // DC / subsonic clean-up plus optional gentle tone shaping.
  const eq = [['hp', 24, 0.7, 0], ...(m.eq ?? [])];
  for (const ch of [L, R]) {
    const fs = eq.map(([type, f, q, g]) => new Biquad(type, f, q, g));
    for (let n = 0; n < ch.length; n++) { let x = ch[n]; for (const b of fs) x = b.process(x); ch[n] = x; }
  }
  const k0 = ctx.loopN, k1 = 2 * ctx.loopN;
  let g = dB(-20) / rmsOf(L, R, k0, k1);
  for (let n = 0; n < L.length; n++) { L[n] *= g; R[n] *= g; }
  compress(L, R, { thr: -17, ratio: 2, att: 0.012, rel: 0.16, knee: 6 });
  g = dB(m.level ?? -13.5) / rmsOf(L, R, k0, k1);
  for (let n = 0; n < L.length; n++) { L[n] *= g; R[n] *= g; }
  const pre = DEBUG ? [L.slice(k0, k1), R.slice(k0, k1)] : null;
  softClip(L, R, m.clipKnee ?? 0.8);
  if (DEBUG) {
    let clipped = 0, maxRed = 0;
    for (let n = 0; n < pre[0].length; n++) {
      const a = Math.max(Math.abs(pre[0][n]), Math.abs(pre[1][n])), b = Math.max(Math.abs(L[k0 + n]), Math.abs(R[k0 + n]));
      if (a > (m.clipKnee ?? 0.8)) clipped++;
      if (a > 0) maxRed = Math.max(maxRed, 20 * Math.log10(a / Math.max(b, 1e-9)));
    }
    console.log(`  soft clip: ${(100 * clipped / pre[0].length).toFixed(3)}% of samples above knee, max ${maxRed.toFixed(2)} dB`);
  }
  const preLim = DEBUG ? [L.slice(k0, k1), R.slice(k0, k1)] : null;
  limit(L, R, dB(-1));
  if (DEBUG) {
    let maxRed = 0, red1 = 0;
    for (let n = 0; n < preLim[0].length; n++) {
      const a = Math.max(Math.abs(preLim[0][n]), Math.abs(preLim[1][n])), b = Math.max(Math.abs(L[k0 + n]), Math.abs(R[k0 + n]));
      if (a > 1e-4) { const r = 20 * Math.log10(a / Math.max(b, 1e-9)); maxRed = Math.max(maxRed, r); if (r > 1) red1++; }
    }
    console.log(`  limiter: max ${maxRed.toFixed(2)} dB, ${(100 * red1 / preLim[0].length).toFixed(2)}% of samples reduced > 1 dB`);
  }
  if (DEBUG) {
    // Periodicity check: the start of pass 3 (rendered in the tail) must match the start of the
    // kept pass 2, which proves the seam is continuous rather than merely small.
    let d = 0, pk = 0;
    for (let i = 0; i < Math.round(0.5 * SR); i++) {
      d = Math.max(d, Math.abs(L[k1 + i] - L[k0 + i]), Math.abs(R[k1 + i] - R[k0 + i]));
      pk = Math.max(pk, Math.abs(L[k0 + i]));
    }
    console.log(`  periodicity: max |pass3 - pass2| over first 0.5 s = ${(20 * Math.log10(d / pk + 1e-12)).toFixed(1)} dB re peak`);
  }
  const outL = L.slice(k0, k1), outR = R.slice(k0, k1);
  let peak = 0;
  for (let n = 0; n < outL.length; n++) peak = Math.max(peak, Math.abs(outL[n]), Math.abs(outR[n]));
  g = dB(-6) / peak;
  for (let n = 0; n < outL.length; n++) { outL[n] *= g; outR[n] *= g; }
  return [outL, outR];
}

function writeWav(path, L, R, seed) {
  const N = L.length, dataBytes = N * 4, buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataBytes, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(dataBytes, 40);
  const rng = mulberry32(seed);
  let o = 44;
  for (let n = 0; n < N; n++) {
    for (const x of [L[n], R[n]]) {
      const v = Math.round(x * 32767 + (rng() - rng())); // TPDF dither, +/-1 LSB
      buf.writeInt16LE(Math.max(-32768, Math.min(32767, v)), o); o += 2;
    }
  }
  writeFileSync(path, buf);
}

function renderSong(song) {
  const ctx = makeCtx(song);
  song.build(ctx);
  const N = ctx.N;
  const mL = new Float32Array(N), mR = new Float32Array(N);
  const rvL = new Float32Array(N), rvR = new Float32Array(N);
  const dlL = new Float32Array(N), dlR = new Float32Array(N);
  const gtL = new Float32Array(N), gtR = new Float32Array(N);
  const levels = [];
  for (const tr of ctx.tracks) {
    for (let p = 0; p < 3; p++) {
      for (const { inst, ev } of tr.events) {
        const s0 = ctx.at(ev.t, p);
        if (s0 < N) inst(tr, s0, ev);
      }
    }
    for (const fx of tr.fx) fx(tr);
    const g = tr.gain;
    for (let n = 0; n < N; n++) {
      const l = tr.L[n] * g, r = tr.R[n] * g;
      mL[n] += l; mR[n] += r;
      if (tr.rev) { rvL[n] += l * tr.rev; rvR[n] += r * tr.rev; }
      if (tr.dly) { dlL[n] += l * tr.dly; dlR[n] += r * tr.dly; }
      if (tr.gated) { gtL[n] += l * tr.gated; gtR[n] += r * tr.gated; }
    }
    if (DEBUG) {
      let pk = 0, st = 0;
      for (let n = ctx.loopN; n < 2 * ctx.loopN; n++) {
        pk = Math.max(pk, Math.abs(tr.L[n]), Math.abs(tr.R[n]));
        st = Math.max(st, Math.abs(tr.L[n] - tr.L[n - 1]), Math.abs(tr.R[n] - tr.R[n - 1]));
      }
      levels.push([tr.name, rmsOf(tr.L, tr.R, ctx.loopN, 2 * ctx.loopN) * g, pk * g, st * g]);
    }
    tr.L = tr.R = null;
  }
  const fxm = song.fx;
  const [dL, dR] = pingPong(dlL, dlR, { ...fxm.delay, time: fxm.delay.beats * ctx.spb });
  for (let n = 0; n < N; n++) {
    mL[n] += dL[n] * fxm.delay.ret; mR[n] += dR[n] * fxm.delay.ret;
    rvL[n] += dL[n] * (fxm.delay.toRev ?? 0.2); rvR[n] += dR[n] * (fxm.delay.toRev ?? 0.2);
  }
  const [vL, vR] = freeverb(rvL, rvR, fxm.reverb);
  for (let n = 0; n < N; n++) { mL[n] += vL[n] * fxm.reverb.ret; mR[n] += vR[n] * fxm.reverb.ret; }
  if (fxm.gated) {
    // Gated reverb (snare): big dense room whose output is cut by a gate keyed to the snare hits.
    const [gL, gR] = freeverb(gtL, gtR, fxm.gated);
    const gate = new Float32Array(N);
    const hold = Math.round(fxm.gated.hold * SR), close = Math.round(0.035 * SR), open = Math.round(0.002 * SR);
    for (let p = 0; p < 3; p++) for (const b of fxm.gated.beats) {
      const s0 = ctx.at(b, p);
      for (let i = 0; i < hold + close; i++) {
        const k = s0 + i; if (k >= N) break;
        const v = i < open ? i / open : i < hold ? 1 : 0.5 + 0.5 * Math.cos((Math.PI * (i - hold)) / close);
        if (v > gate[k]) gate[k] = v;
      }
    }
    let ge = 0, se = 0;
    for (let n = 0; n < N; n++) {
      const l = gL[n] * gate[n] * fxm.gated.ret, r = gR[n] * gate[n] * fxm.gated.ret;
      if (DEBUG && n >= ctx.loopN && n < 2 * ctx.loopN) { ge += l * l + r * r; se += gtL[n] ** 2 + gtR[n] ** 2; }
      mL[n] += l; mR[n] += r;
    }
    if (DEBUG) console.log(`  gated reverb return vs its dry send: ${(10 * Math.log10(ge / se + 1e-20)).toFixed(1)} dB`);
  }
  if (DEBUG) {
    const ref = rmsOf(mL, mR, ctx.loopN, 2 * ctx.loopN);
    const rel = (x) => (20 * Math.log10(x / ref + 1e-12)).toFixed(1);
    const k0 = ctx.loopN, k1 = 2 * ctx.loopN;
    console.log(`  returns (dB re mix): reverb ${rel(rmsOf(vL, vR, k0, k1) * fxm.reverb.ret)}  delay ${rel(rmsOf(dL, dR, k0, k1) * fxm.delay.ret)}`);
    console.log(`  ${song.id} track levels (dB re mix):`);
    const l20 = (x) => (20 * Math.log10(x / ref + 1e-12)).toFixed(1).padStart(6);
    console.log('    track        rms   peak  maxstep (dB re mix RMS)');
    for (const [name, r, pk, st] of levels) console.log(`    ${name.padEnd(10)} ${l20(r)} ${l20(pk)} ${l20(st)}`);
  }
  return masterChain(mL, mR, ctx, song.master ?? {});
}

// ----------------------------------------------------------------------------------- helpers

// Swung 16th grid position (in beats) for step k of a bar; swing = fraction of the 8th taken by
// the first 16th (0.5 = straight).
const step = (k, swing = 0.5) => Math.floor(k / 2) * 0.5 + (k % 2) * swing * 0.5;
// [beat, durBeats, note, vel?] lists, placed at bar b.
const phrase = (b, list) => list.map(([t, d, note, v]) => ({ t: b * 4 + t, dur: d, note, vel: v ?? 1 }));

// ==================================================================================== SONGS

// ----------------------------------------------------------------- 1. Midnight Drive (synthwave)
const midnightDrive = {
  id: 'midnight-drive', title: 'Midnight Drive', genre: 'Synthwave', bpm: 100, key: 'A minor', bars: 8,
  fx: {
    reverb: { room: 0.86, damp: 0.45, size: 1.15, predelay: 0.03, hp: 300, lp: 7000, ret: 0.9 },
    delay: { beats: 0.75, fb: 0.42, hp: 350, lp: 4500, ret: 0.85, toRev: 0.25 },
    gated: { room: 0.95, damp: 0.2, size: 1.3, predelay: 0.004, hp: 400, lp: 10000, hold: 0.2, ret: 2.4, beats: [] },
  },
  master: { level: -13, eq: [['highshelf', 9000, 0.7, 1.5]] },
  build(c) {
    const chords = [
      ['A3', 'C4', 'E4', 'B4'], ['F3', 'A3', 'C4', 'E4'], ['G3', 'C4', 'E4', 'D5'], ['G3', 'B3', 'D4', 'G4'],
      ['A3', 'C4', 'E4', 'B4'], ['F3', 'A3', 'C4', 'E4'], ['A3', 'C4', 'D4', 'F4'], ['G#3', 'B3', 'E4', 'G#4'],
    ];
    const roots = ['A1', 'F1', 'C2', 'G1', 'A1', 'F1', 'D2', 'E2'];

    const kickT = c.track('kick', { gain: -2 });
    const snareT = c.track('snare', { gain: -6, gated: 0.5, rev: 0.05 });
    const clapT = c.track('clap', { gain: -11, gated: 0.3, rev: 0.05 });
    const hatT = c.track('hats', { gain: -15, rev: 0.06 });
    const shakT = c.track('shaker', { gain: -17, rev: 0.08 });
    const cymT = c.track('cymbals', { gain: -16, rev: 0.12 });
    const tomT = c.track('toms', { gain: -6, rev: 0.15 });
    const bassT = c.track('bass', { gain: -9 });
    const padT = c.track('pad', { gain: -16.5, rev: 0.35, fx: [eqFx([['hp', 180, 0.7, 0], ['peak', 3500, 0.8, 2]])] });
    const leadT = c.track('lead', { gain: -11.5, rev: 0.25, dly: 0.35, fx: [eqFx([['hp', 250, 0.7, 0]])] });

    const K = c.seq(kickT, kick, { timeMs: 0, vel: 0.04, defaults: { f0: 170, f1: 47, ad: 0.3, click: 0.35 } });
    const S = c.seq(snareT, snare, { timeMs: 3, vel: 0.06, defaults: { tone: 185, decay: 0.17 } });
    const CL = c.seq(clapT, clap, { timeMs: 3, vel: 0.06 });
    const H = c.seq(hatT, hat, { timeMs: 4, vel: 0.12 });
    const SH = c.seq(shakT, shaker, { timeMs: 5, vel: 0.15 });
    const CY = c.seq(cymT, crash, { timeMs: 0, vel: 0.05 });
    const TM = c.seq(tomT, tom, { timeMs: 3, vel: 0.06 });
    const snareBeats = [];
    for (let b = 0; b < 8; b++) {
      const o = b * 4;
      K(o, { exact: true }); K(o + 2, { exact: true });
      if (b % 2 === 1 && b !== 7) K(o + step(11), { vel: 0.7 });
      const last = b === 7;
      for (const s of [4, 12]) { S(o + step(s)); CL(o + step(s), { pan: 0.1 }); snareBeats.push(o + step(s)); }
      for (let k = 0; k < 16; k++) {
        if (last && k >= 12) break;
        const acc = [1, 0.45, 0.7, 0.45][k % 4];
        if (k === 14 && b % 2 === 1) H(o + step(k), { vel: 0.8, decay: 0.28, pan: -0.25 });
        else H(o + step(k), { vel: acc, pan: -0.25, decay: k % 4 === 2 ? 0.06 : 0.04 });
        SH(o + step(k), { vel: k % 2 ? 0.9 : 0.5, pan: 0.45 });
      }
    }
    // Bar-8 turnaround: snare pickups into a descending tom run.
    S(28 + step(10), { vel: 0.55 }); S(28 + step(11), { vel: 0.7 }); snareBeats.push(28 + step(10), 28 + step(11));
    TM(28 + step(12), { freq: 196, vel: 0.9, pan: -0.35 }); TM(28 + step(13), { freq: 165, vel: 0.85, pan: -0.1 });
    TM(28 + step(14), { freq: 131, vel: 0.9, pan: 0.15 }); TM(28 + step(15), { freq: 98, vel: 1, pan: 0.35 });
    SH(28 + step(12), { vel: 0.6, pan: 0.45 }); SH(28 + step(14), { vel: 0.6, pan: 0.45 });
    this.fx.gated.beats = snareBeats;
    CY(0, { vel: 0.9, pan: 0.3, exact: true });
    CY(16, { vel: 0.55, pan: -0.3 });

    const B = c.seq(bassT, sawBass, { timeMs: 2, vel: 0.08 });
    const bassPat = [0, 0, 12, 0, 0, 0, 12, 0, 0, 0, 12, 0, 7, 0, 12, 0];
    for (let b = 0; b < 8; b++) {
      for (let k = 0; k < 16; k++) {
        const note = midi(roots[b]) + bassPat[k];
        B(b * 4 + step(k), { note, dur: 0.2, vel: k % 4 === 0 ? 1 : k % 2 ? 0.62 : 0.78 });
      }
    }

    const P = c.seq(padT, sawPad, { timeMs: 0, vel: 0.03, defaults: { a: 0.35, r: 0.9, voices: 5, detune: 16, cutoff: 2600 } });
    chords.forEach((ch, b) => ch.forEach((nt) => P(b * 4, { note: nt, dur: 4, vel: 0.8 })));

    const call = [[0, 0.5, 'E5'], [0.5, 0.5, 'A5'], [1, 0.5, 'B5'], [1.5, 1.25, 'C6', 1.1], [3, 0.5, 'B5'], [3.5, 0.5, 'A5']];
    const mel = [
      ...phrase(0, call),
      ...phrase(1, [[0, 1, 'A5'], [1, 0.5, 'G5', 0.85], [1.5, 1.5, 'E5', 0.95]]),
      ...phrase(2, [[0.5, 0.5, 'G5', 0.85], [1, 0.5, 'E5'], [1.5, 0.5, 'G5'], [2, 1, 'C6', 1.1], [3, 0.5, 'B5', 0.85], [3.5, 0.5, 'G5']]),
      ...phrase(3, [[0, 1.5, 'D6', 1.1], [1.5, 0.5, 'B5', 0.85], [2, 1.5, 'G5', 0.95]]),
      ...phrase(4, [[0, 0.5, 'E5'], [0.5, 0.5, 'A5'], [1, 0.5, 'B5'], [1.5, 1.25, 'C6', 1.1], [3, 0.5, 'B5'], [3.5, 0.5, 'C6']]),
      ...phrase(5, [[0, 0.75, 'D6', 1.1], [0.75, 0.75, 'C6'], [1.5, 1, 'A5'], [2.5, 0.5, 'G5', 0.85], [3, 1, 'A5']]),
      ...phrase(6, [[0, 0.5, 'F5'], [0.5, 0.5, 'A5'], [1, 1, 'D6', 1.1], [2, 0.5, 'C6'], [2.5, 0.5, 'A5', 0.9], [3, 1, 'F5']]),
      ...phrase(7, [[0, 0.5, 'E5'], [0.5, 0.5, 'G#5'], [1, 0.5, 'B5'], [1.5, 0.5, 'D6'], [2, 1, 'E6', 1.15], [3, 0.25, 'D6', 0.8], [3.25, 0.25, 'C6', 0.8], [3.5, 0.25, 'B5', 0.9]]),
    ];
    const L = c.seq(leadT, pluckLead, { timeMs: 5, vel: 0.08 });
    for (const m of mel) L(m.t, { note: m.note, dur: m.dur * 0.92, vel: m.vel, pan: 0.05 });
  },
};

// ------------------------------------------------------------------- 2. Velvet Hours (lo-fi)
const velvetHours = {
  id: 'velvet-hours', title: 'Velvet Hours', genre: 'Lo-fi hip hop', bpm: 84, key: 'F major', bars: 8,
  fx: {
    reverb: { room: 0.8, damp: 0.55, size: 1.0, predelay: 0.02, hp: 250, lp: 6500, ret: 0.8 },
    delay: { beats: 0.75, fb: 0.38, hp: 400, lp: 3200, ret: 0.5, toRev: 0.3 },
  },
  master: { level: -14, eq: [['highshelf', 10000, 0.7, 1]] },
  build(c) {
    const SW = 0.58;
    const kickT = c.track('kick', { gain: -3, fx: [eqFx([['lp', 6000, 0.7, 0]])] });
    const snareT = c.track('snare', { gain: -5, rev: 0.18, fx: [eqFx([['lp', 9000, 0.7, 0]]), satFx(1.4)] });
    const hatT = c.track('hats', { gain: -12, rev: 0.06, fx: [eqFx([['lp', 14000, 0.7, 0]])] });
    const shakT = c.track('shaker', { gain: -20, rev: 0.1 });
    const epT = c.track('keys', { gain: -10, rev: 0.25, dly: 0.06,
      fx: [tremoloFx(c, 3, 0.45), eqFx([['hp', 120, 0.7, 0], ['peak', 450, 0.9, -1.5], ['lp', 7000, 0.6, 0]]), satFx(1.3)] });
    const bassT = c.track('bass', { gain: -8 });
    const bellT = c.track('bell', { gain: -15, rev: 0.35, dly: 0.3, fx: [eqFx([['hp', 400, 0.7, 0], ['lp', 9000, 0.7, 0]])] });
    const vinylT = c.track('vinyl', { gain: -31 });

    const K = c.seq(kickT, kick, { timeMs: 0, vel: 0.05, defaults: { f0: 120, f1: 50, pd: 0.03, ad: 0.33, click: 0.15, drive: 1.3, clickLp: 5000 } });
    const S = c.seq(snareT, snare, { timeMs: 6, vel: 0.08, defaults: { tone: 175, decay: 0.12, bodyDecay: 0.05, toneAmt: 0.6, noiseAmt: 0.6, hp: 900, lp: 8000 } });
    const H = c.seq(hatT, hat, { timeMs: 7, vel: 0.15, defaults: { mul: 0.92 } });
    const SH = c.seq(shakT, shaker, { timeMs: 8, vel: 0.2, defaults: { freq: 6500, dec: 0.05 } });
    for (let b = 0; b < 8; b++) {
      const o = b * 4, last = b === 7;
      const kicks = b % 2 ? [0, 7, 10] : [0, 3, 10];
      if (last) kicks.splice(0, 3, 0, 3, 10, 13);
      for (const k of kicks) K(o + step(k, SW), { vel: k === 0 ? 1 : 0.78, exact: k === 0 });
      S(o + step(4, SW)); S(o + step(12, SW));
      if (b % 4 === 3 && !last) S(o + step(15, SW), { vel: 0.25 });
      if (last) { S(o + step(14, SW), { vel: 0.35 }); S(o + step(15, SW), { vel: 0.5 }); }
      for (let k = 0; k < 16; k++) {
        if (k % 2 === 0) H(o + step(k, SW), { vel: k % 4 === 0 ? 0.85 : 0.6, decay: k === 6 && b % 2 ? 0.16 : 0.035, pan: -0.2 });
        else if (k === 3 || k === 11 || (b % 2 && k === 15)) H(o + step(k, SW), { vel: 0.28, decay: 0.03, pan: -0.2 });
        if (k % 2 === 1) SH(o + step(k, SW), { vel: 0.7, pan: 0.4 });
      }
    }

    const chords = {
      Fmaj7: ['F3', 'C4', 'E4', 'A4'], Em7: ['E3', 'D4', 'G4', 'B4'], Dm9: ['D3', 'C4', 'F4', 'A4', 'E5'],
      Cmaj7: ['C3', 'B3', 'E4', 'G4', 'D5'], Gm9: ['G3', 'F4', 'Bb4', 'D5', 'A4'], C13: ['C3', 'Bb3', 'E4', 'A4'],
    };
    const prog = ['Fmaj7', 'Em7', 'Dm9', 'Cmaj7', 'Fmaj7', 'Em7', 'Dm9'];
    const E = c.seq(epT, fmEP, { timeMs: 6, vel: 0.08 });
    const strum = (t, name, dur, vel) => {
      chords[name].slice().sort((a, b) => midi(a) - midi(b)).forEach((nt, i) =>
        E(t + (i * 0.014) / c.spb, { note: nt, dur, vel: vel * (i === chords[name].length - 1 ? 1.05 : 0.9), pan: -0.1 + i * 0.05 }));
    };
    prog.forEach((name, b) => {
      const o = b * 4;
      if (b % 2 === 0) { strum(o, name, 2.3, 0.75); strum(o + step(11, SW), name, 1.0, 0.55); }
      else { strum(o, name, 1.4, 0.7); strum(o + step(7, SW), name, 0.6, 0.5); strum(o + 2.5, name, 1.3, 0.6); }
    });
    strum(28, 'Gm9', 1.9, 0.72); strum(30, 'C13', 1.6, 0.7);

    const bassLine = [
      [[0, 1.6, 'F2'], [2.5, 0.8, 'C2'], [3.5, 0.45, 'D2']],
      [[0, 1.6, 'E2'], [2.5, 0.8, 'B1'], [3.5, 0.45, 'C#2']],
      [[0, 1.6, 'D2'], [2.5, 0.8, 'A1'], [3.5, 0.45, 'B1']],
      [[0, 1.6, 'C2'], [2.5, 0.8, 'G1'], [3.5, 0.45, 'E2']],
      [[0, 1.6, 'F2'], [2.5, 0.8, 'C2'], [3.5, 0.45, 'D2']],
      [[0, 1.6, 'E2'], [2.5, 0.8, 'B1'], [3.5, 0.45, 'C#2']],
      [[0, 1.6, 'D2'], [2.5, 0.8, 'A1'], [3.5, 0.45, 'F#1']],
      [[0, 1.4, 'G1'], [1.5, 0.4, 'D2'], [2, 1.4, 'C2'], [3.5, 0.45, 'E2']],
    ];
    const BS = c.seq(bassT, subBass, { timeMs: 5, vel: 0.06 });
    bassLine.forEach((bar, b) => phrase(b, bar).forEach((m) => BS(m.t, { note: m.note, dur: m.dur, vel: m.vel })));

    const mel = [
      ...phrase(0, [[1, 0.5, 'A5', 0.8], [1.5, 0.5, 'C6', 0.85], [2, 1.5, 'E6']]),
      ...phrase(1, [[0, 0.5, 'D6', 0.85], [0.5, 1.5, 'B5'], [2, 1, 'G5', 0.8]]),
      ...phrase(2, [[1, 0.5, 'A5', 0.8], [1.5, 0.5, 'C6', 0.85], [2, 1, 'E6'], [3, 0.5, 'C6', 0.8]]),
      ...phrase(3, [[0, 1.5, 'B5'], [1.5, 0.5, 'G5', 0.75], [2, 2, 'E5', 0.85]]),
      ...phrase(4, [[1, 0.5, 'A5', 0.8], [1.5, 0.5, 'C6', 0.85], [2, 1, 'E6'], [3, 0.5, 'G6', 0.9], [3.5, 0.5, 'F6', 0.8]]),
      ...phrase(5, [[0, 1, 'E6'], [1, 0.5, 'D6', 0.8], [1.5, 0.5, 'B5', 0.8], [2, 1.5, 'D6', 0.9]]),
      ...phrase(6, [[0, 1.5, 'A5'], [1.5, 0.5, 'C6', 0.8], [2, 0.5, 'E6', 0.9], [2.5, 0.5, 'D6', 0.8], [3, 1, 'C6']]),
      ...phrase(7, [[0, 1, 'Bb5', 0.9], [1, 0.5, 'A5', 0.8], [1.5, 0.5, 'G5', 0.8], [2, 0.5, 'E5', 0.75], [2.5, 0.5, 'G5', 0.8], [3, 1, 'A5', 0.9]]),
    ];
    const BL = c.seq(bellT, bell, { timeMs: 8, vel: 0.1 });
    for (const m of mel) BL(m.t, { note: m.note, dur: m.dur, vel: m.vel, pan: 0.2 });

    // Vinyl: continuous filtered hiss plus seeded crackle impulses, identical every pass.
    const hissRng = c.rng('hiss'), crackRng = c.rng('crackle');
    const crackles = [];
    for (let t = 0; t < c.loopN;) { t += Math.round((-Math.log(1 - crackRng()) / 9) * SR); crackles.push([t, (crackRng() ** 3) * (crackRng() < 0.5 ? -1 : 1), crackRng()]); }
    const hiss = new Float32Array(c.loopN);
    for (let n = 0; n < c.loopN; n++) hiss[n] = hissRng() * 2 - 1;
    vinylT.fx.push((tr) => {
      const hp = [new Biquad('hp', 2500, 0.7), new Biquad('hp', 2500, 0.7)], lp = [new Biquad('lp', 13000, 0.7), new Biquad('lp', 13000, 0.7)];
      const cr = [new Biquad('hp', 900, 0.7), new Biquad('hp', 900, 0.7)];
      const imp = new Float32Array(c.loopN);
      for (const [t, a, w] of crackles) if (t < c.loopN - 4) { imp[t] += a * 4; imp[t + 1] -= a * 1.5 * w; }
      for (let n = 0; n < tr.n; n++) {
        const k = n % c.loopN;
        const x = hiss[k], y = hiss[(k + 7919) % c.loopN];
        tr.L[n] = lp[0].process(hp[0].process(x)) + cr[0].process(imp[k]);
        tr.R[n] = lp[1].process(hp[1].process(0.6 * x + 0.8 * y)) + cr[1].process(imp[k]) * 0.8;
      }
    });
  },
};

// ------------------------------------------------------------------ 3. Glasshouse (deep house)
const glasshouse = {
  id: 'glasshouse', title: 'Glasshouse', genre: 'Deep house', bpm: 122, key: 'D minor', bars: 8,
  fx: {
    reverb: { room: 0.82, damp: 0.45, size: 1.1, predelay: 0.025, hp: 300, lp: 8500, ret: 0.85 },
    delay: { beats: 0.75, fb: 0.45, hp: 400, lp: 4200, ret: 0.8, toRev: 0.25 },
  },
  master: { level: -13, eq: [['highshelf', 10000, 0.7, 1]] },
  build(c) {
    const kickBeats = [];
    for (let b = 0; b < 32; b++) if (b !== 31) kickBeats.push(b);
    const kickT = c.track('kick', { gain: -1 });
    const clapT = c.track('clap', { gain: -7, rev: 0.18 });
    const hatT = c.track('hats', { gain: -13, rev: 0.05 });
    const ohT = c.track('openhat', { gain: -13, rev: 0.06 });
    const shakT = c.track('shaker', { gain: -17, rev: 0.1 });
    const rideT = c.track('ride', { gain: -15, rev: 0.12 });
    const stabT = c.track('stabs', { gain: -10, rev: 0.3, dly: 0.22, fx: [eqFx([['hp', 180, 0.7, 0]]), duckFx(c, kickBeats, 0.65, 0.22)] });
    const padT = c.track('pad', { gain: -22, rev: 0.3, fx: [eqFx([['hp', 250, 0.7, 0]]), duckFx(c, kickBeats, 0.5, 0.25)] });
    const bassT = c.track('bass', { gain: -7, fx: [duckFx(c, kickBeats, 0.35, 0.12)] });
    const leadT = c.track('lead', { gain: -14, rev: 0.3, dly: 0.4, fx: [eqFx([['hp', 300, 0.7, 0]])] });

    const K = c.seq(kickT, kick, { timeMs: 0, vel: 0.03, defaults: { f0: 180, f1: 50, pd: 0.028, ad: 0.27, click: 0.32 } });
    const CL = c.seq(clapT, clap, { timeMs: 3, vel: 0.07 });
    const H = c.seq(hatT, hat, { timeMs: 3, vel: 0.12, defaults: { mul: 1.1 } });
    const OH = c.seq(ohT, hat, { timeMs: 2, vel: 0.06, defaults: { mul: 1.05, decay: 0.12 } });
    const SH = c.seq(shakT, shaker, { timeMs: 4, vel: 0.15, defaults: { freq: 8000, dec: 0.04 } });
    const RD = c.seq(rideT, ride, { timeMs: 2, vel: 0.08 });
    for (const b of kickBeats) K(b, { exact: true });
    for (let b = 0; b < 8; b++) {
      const o = b * 4, last = b === 7;
      CL(o + 1, { pan: 0.05 }); CL(o + 3, { pan: 0.05 });
      for (let q = 0; q < 4; q++) {
        // Bar 8: the hats drop out under the clap roll and come back on the downbeat.
        if (!(last && q === 3)) OH(o + q + 0.5, { pan: 0.2, vel: 0.9 });
        RD(o + q, { vel: q % 2 ? 0.6 : 0.85, pan: 0.35 });
      }
      for (let k = 0; k < 16; k++) {
        if (k % 4 !== 2 && !(last && k >= 12)) H(o + step(k), { vel: k % 2 ? 0.55 : 0.8, pan: -0.3 });
        SH(o + step(k), { vel: k % 2 ? 0.85 : 0.5, pan: 0.5 });
      }
      if (last) for (const [k, v] of [[13, 0.4], [14, 0.6], [15, 0.85]]) CL(o + step(k), { vel: v, pan: -0.1 });
    }

    const chords = [
      ['F3', 'A3', 'C4', 'E4'], ['F3', 'A3', 'C4', 'E4'], ['F3', 'A3', 'C4', 'D4'], ['F3', 'A3', 'C4', 'D4'],
      ['Bb3', 'D4', 'F4', 'A4'], ['Bb3', 'D4', 'F4', 'A4'], ['G3', 'C4', 'E4', 'A4'], ['G3', 'C#4', 'E4', 'A4'],
    ];
    const roots = ['D2', 'D2', 'Bb1', 'Bb1', 'G1', 'G1', 'A1', 'A1'];
    const ST = c.seq(stabT, organ, { timeMs: 3, vel: 0.07 });
    const stabA = [[3, 0.35], [6, 0.35], [10, 0.35], [14, 0.4]], stabB = [[2, 0.35], [6, 0.35], [9, 0.35], [12, 0.9]];
    chords.forEach((ch, b) => {
      (b % 2 ? stabB : stabA).forEach(([k, d], j) => ch.forEach((nt) => ST(b * 4 + step(k), { note: nt, dur: d, vel: j === 0 ? 1 : 0.85 })));
    });
    const P = c.seq(padT, sawPad, { timeMs: 0, vel: 0.03, defaults: { a: 0.6, r: 1.0, voices: 4, detune: 12, cutoff: 1800 } });
    for (let b = 0; b < 8; b += 2) chords[b].forEach((nt) => P(b * 4, { note: midi(nt) + 12, dur: 8, vel: 0.6 }));

    const B = c.seq(bassT, houseBass, { timeMs: 2, vel: 0.08 });
    const bassPat = [[2, 0, 1], [3, 0, 0.6], [6, 0, 0.95], [7, 12, 0.6], [10, 0, 1], [11, 0, 0.6], [14, 7, 0.9], [15, 0, 0.6]];
    roots.forEach((r, b) => bassPat.forEach(([k, iv, v]) => B(b * 4 + step(k), { note: midi(r) + iv, dur: 0.2, vel: v })));

    const mel = [
      ...phrase(0, [[0.5, 0.5, 'A5'], [1, 0.5, 'C6'], [1.75, 0.75, 'D6', 1.1], [3, 0.5, 'C6', 0.85], [3.5, 0.5, 'A5', 0.8]]),
      ...phrase(1, [[0.5, 0.5, 'F5', 0.85], [1, 1, 'G5'], [2.5, 1, 'A5', 0.9]]),
      ...phrase(2, [[0.5, 0.5, 'F5'], [1, 0.5, 'A5'], [1.75, 0.75, 'C6', 1.1], [3, 1, 'A5', 0.85]]),
      ...phrase(3, [[0.5, 0.5, 'G5', 0.85], [1, 1.5, 'F5'], [3, 0.5, 'D5', 0.7]]),
      ...phrase(4, [[0.5, 0.5, 'Bb5'], [1, 0.5, 'A5'], [1.75, 0.75, 'D6', 1.1], [3, 0.5, 'C6', 0.85], [3.5, 0.5, 'Bb5', 0.8]]),
      ...phrase(5, [[0.5, 0.5, 'A5', 0.85], [1, 1, 'G5'], [2.5, 1, 'F5', 0.9]]),
      ...phrase(6, [[0.5, 0.5, 'E5'], [1, 0.5, 'G5'], [1.75, 0.75, 'A5', 1.05], [3, 0.5, 'C6', 0.9], [3.5, 0.5, 'E6']]),
      ...phrase(7, [[0.5, 0.5, 'E6', 1.05], [1, 0.5, 'C#6'], [1.75, 0.75, 'A5'], [2.5, 0.5, 'G5', 0.85], [3, 1, 'E5', 0.8]]),
    ];
    const LD = c.seq(leadT, bell, { timeMs: 4, vel: 0.08, defaults: { dec: 0.6 } });
    for (const m of mel) LD(m.t, { note: m.note, dur: m.dur, vel: m.vel, pan: -0.15 });
  },
};

// -------------------------------------------------------------------- 4. Pale Fire (indie folk)
const paleFire = {
  id: 'pale-fire', title: 'Pale Fire', genre: 'Indie folk', bpm: 96, key: 'G major', bars: 8,
  fx: {
    reverb: { room: 0.78, damp: 0.5, size: 1.05, predelay: 0.02, hp: 220, lp: 7500, ret: 0.75 },
    delay: { beats: 0.75, fb: 0.32, hp: 400, lp: 3800, ret: 0.4, toRev: 0.3 },
  },
  master: { level: -14, eq: [['highshelf', 9500, 0.7, 1.5]] },
  build(c) {
    // Travis-picked open chords: thumb alternates bass strings, fingers pick the top three.
    const G = { A: 'G2', B: 'D3', m: 'G3', h1: 'B3', h2: 'G4' };
    const DF = { A: 'F#2', B: 'D3', m: 'A3', h1: 'D4', h2: 'F#4' };
    const Em = { A: 'E2', B: 'E3', m: 'G3', h1: 'D4', h2: 'G4' };
    const C9 = { A: 'C3', B: 'E3', m: 'G3', h1: 'D4', h2: 'G4' };
    const Ds = { A: 'D3', B: 'A2', m: 'A3', h1: 'D4', h2: 'G4' };
    const D = { A: 'D3', B: 'A2', m: 'A3', h1: 'D4', h2: 'F#4' };
    const prog = [G, DF, Em, C9, G, DF, C9, Ds];
    const pattern = [[0, 'A'], [0, 'h2'], [0.5, 'h1'], [1, 'B'], [1.5, 'm'], [2, 'A'], [2.5, 'h2'], [3, 'B'], [3, 'h1'], [3.5, 'm']];

    const gtrL = c.track('guitarL', { gain: -9, rev: 0.22, fx: [eqFx([['hp', 75, 0.7, 0], ['peak', 120, 1.2, 2.5], ['peak', 240, 1.4, 1.5], ['peak', 2800, 1, 2], ['highshelf', 7000, 0.7, 3]])] });
    const gtrR = c.track('guitarR', { gain: -9, rev: 0.22, fx: [eqFx([['hp', 75, 0.7, 0], ['peak', 130, 1.2, 2.5], ['peak', 260, 1.4, 1.5], ['peak', 3100, 1, 2], ['highshelf', 7000, 0.7, 3]])] });
    const kickT = c.track('kick', { gain: -4 });
    const rimT = c.track('rim', { gain: -14, rev: 0.25 });
    const brushT = c.track('brush', { gain: -16, rev: 0.15 });
    const tambT = c.track('tamb', { gain: -16, rev: 0.12 });
    const bassT = c.track('bass', { gain: -11 });
    const strT = c.track('strings', { gain: -19, rev: 0.4, fx: [eqFx([['hp', 160, 0.7, 0], ['peak', 1200, 0.8, -2]])] });
    const whT = c.track('whistle', { gain: -17, rev: 0.35, dly: 0.25, fx: [eqFx([['hp', 300, 0.7, 0]])] });

    const guitar = (tr, pan, detune, lagMs, name) => {
      const GT = c.seq(tr, ksGuitar, { timeMs: 7, vel: 0.1, defaults: { pan, detune } });
      prog.forEach((ch, b) => {
        for (const [t, s] of pattern) {
          let chord = ch;
          if (b === 7 && t >= 2) chord = D;
          const isBass = s === 'A' || s === 'B';
          GT(b * 4 + t + lagMs / 1000 / c.spb, { note: chord[s], dur: isBass ? 1.8 : 1.4, vel: isBass ? 0.85 : t % 1 ? 0.62 : 0.75, t60: isBass ? 3.5 : 2.6 });
        }
      });
      // Turnaround: hammered walk-up on the last beat.
      if (name === 'L') { GT(31.5, { note: 'E3', dur: 0.25, vel: 0.7 }); GT(31.75, { note: 'F#3', dur: 0.3, vel: 0.75 }); }
    };
    guitar(gtrL, -0.65, -4, 0, 'L');
    guitar(gtrR, 0.65, 5, 11, 'R');

    const K = c.seq(kickT, kick, { timeMs: 0, vel: 0.06, defaults: { f0: 110, f1: 52, pd: 0.035, ad: 0.25, click: 0.1, drive: 1.2, clickLp: 4000 } });
    const RM = c.seq(rimT, rim, { timeMs: 6, vel: 0.08 });
    const BR = c.seq(brushT, brush, { timeMs: 8, vel: 0.15 });
    const TB = c.seq(tambT, tambourine, { timeMs: 6, vel: 0.12 });
    for (let b = 0; b < 8; b++) {
      const o = b * 4, last = b === 7;
      K(o, { exact: true, vel: 0.95 }); K(o + 2.5, { vel: 0.7 });
      if (b % 2) K(o + 1.75, { vel: 0.45 });
      RM(o + 1, { pan: 0.15 }); RM(o + 3, { pan: 0.15 });
      for (let q = 0; q < 4; q++) BR(o + q, { len: 0.22, vel: 0.5, pan: -0.25 });
      for (let k = 0; k < 8; k++) {
        if (last && k >= 6) break;
        BR(o + k * 0.5 + 0.25, { vel: 0.35, dec: 0.06, pan: -0.25 });
        TB(o + k * 0.5, { vel: k === 2 || k === 6 ? 1 : k % 2 ? 0.75 : 0.45, pan: 0.45 });
      }
      if (last) {
        for (const [t, v] of [[3, 0.5], [3.25, 0.6], [3.5, 0.75], [3.75, 0.9]]) BR(o + t, { vel: v, dec: 0.09, pan: -0.1 });
        K(o + 3.5, { vel: 0.6 });
        TB(o + 3, { vel: 0.9, pan: 0.45 }); TB(o + 3.5, { vel: 1, pan: 0.45 }); TB(o + 3.75, { vel: 0.6, pan: 0.45 });
      }
    }

    const bassLine = [
      [[0, 1.5, 'G1'], [1.5, 0.5, 'G1', 0.7], [2, 1.5, 'D2', 0.9], [3.5, 0.5, 'G1', 0.75]],
      [[0, 1.5, 'F#1'], [1.5, 0.5, 'F#1', 0.7], [2, 1.5, 'A1', 0.9], [3.5, 0.5, 'F#1', 0.75]],
      [[0, 1.5, 'E1'], [1.5, 0.5, 'E1', 0.7], [2, 1.5, 'B1', 0.9], [3.5, 0.5, 'D2', 0.75]],
      [[0, 1.5, 'C2'], [1.5, 0.5, 'C2', 0.7], [2, 1.5, 'G1', 0.9], [3.5, 0.5, 'A1', 0.8]],
      [[0, 1.5, 'G1'], [1.5, 0.5, 'G1', 0.7], [2, 1.5, 'D2', 0.9], [3.5, 0.5, 'G1', 0.75]],
      [[0, 1.5, 'F#1'], [1.5, 0.5, 'F#1', 0.7], [2, 1.5, 'A1', 0.9], [3.5, 0.5, 'B1', 0.75]],
      [[0, 1.5, 'C2'], [1.5, 0.5, 'C2', 0.7], [2, 1.5, 'G1', 0.9], [3.5, 0.5, 'B1', 0.8]],
      [[0, 1.5, 'D2'], [1.5, 0.5, 'D2', 0.7], [2, 1, 'A1', 0.9], [3, 0.5, 'C2', 0.8], [3.5, 0.5, 'F#1', 0.85]],
    ];
    const BS = c.seq(bassT, folkBass, { timeMs: 6, vel: 0.06 });
    bassLine.forEach((bar, b) => phrase(b, bar).forEach((m) => BS(m.t, { note: m.note, dur: m.dur * 0.95, vel: m.vel })));

    const pads = [['G3', 'B3', 'D4'], ['F#3', 'A3', 'D4'], ['E3', 'G3', 'B3', 'D4'], ['G3', 'C4', 'D4', 'E4'],
      ['G3', 'B3', 'D4'], ['F#3', 'A3', 'D4'], ['G3', 'C4', 'D4', 'E4'], ['A3', 'D4', 'G4']];
    const STR = c.seq(strT, sawPad, { timeMs: 0, vel: 0.03, defaults: { a: 0.7, r: 1.0, voices: 3, detune: 9, cutoff: 1900, spread: 0.7, vib: 0.0025 } });
    pads.forEach((ch, b) => ch.forEach((nt) => STR(b * 4, { note: nt, dur: b === 7 ? 2 : 4, vel: 0.75 })));
    ['A3', 'D4', 'F#4'].forEach((nt) => STR(30, { note: nt, dur: 2, vel: 0.75 }));

    const mel = [
      ...phrase(0, [[0.5, 0.5, 'D5', 0.8], [1, 0.5, 'G5'], [1.5, 0.5, 'A5', 0.9], [2, 1.5, 'B5'], [3.5, 0.5, 'A5', 0.8]]),
      ...phrase(1, [[0, 0.5, 'A5', 0.85], [0.5, 1.5, 'F#5'], [2, 0.5, 'E5', 0.8], [2.5, 1.5, 'D5', 0.85]]),
      ...phrase(2, [[0.5, 0.5, 'E5', 0.8], [1, 0.5, 'G5'], [1.5, 0.5, 'B5'], [2, 1, 'D6'], [3, 0.5, 'B5', 0.85], [3.5, 0.5, 'A5', 0.8]]),
      ...phrase(3, [[0, 2, 'G5'], [2, 0.5, 'E5', 0.8], [2.5, 1.5, 'D5', 0.85]]),
      ...phrase(4, [[0.5, 0.5, 'D5', 0.8], [1, 0.5, 'G5'], [1.5, 0.5, 'A5', 0.9], [2, 1.5, 'B5'], [3.5, 0.5, 'C6', 0.85]]),
      ...phrase(5, [[0, 1, 'D6'], [1, 0.5, 'C6', 0.85], [1.5, 0.5, 'B5', 0.85], [2, 2, 'A5']]),
      ...phrase(6, [[0.5, 0.5, 'G5', 0.8], [1, 0.5, 'E5', 0.8], [1.5, 0.5, 'G5'], [2, 1, 'E5', 0.9], [3, 0.5, 'D5', 0.8], [3.5, 0.5, 'E5', 0.85]]),
      ...phrase(7, [[0, 1, 'G5'], [1, 1, 'A5', 0.9], [2, 1.5, 'F#5'], [3.5, 0.5, 'D5', 0.75]]),
    ];
    const W = c.seq(whT, whistle, { timeMs: 10, vel: 0.08 });
    for (const m of mel) W(m.t, { note: m.note, dur: m.dur * 0.95, vel: m.vel, pan: 0.1 });
  },
};

// =================================================================================== main

const SONGS = [midnightDrive, velvetHours, glasshouse, paleFire];

function main() {
  mkdirSync(AUDIO_DIR, { recursive: true });
  const meta = [];
  const t0 = Date.now();
  for (const song of SONGS) {
    const ts = Date.now();
    const [L, R] = renderSong(song);
    const file = `${song.id}.wav`;
    writeWav(join(AUDIO_DIR, file), L, R, hashStr(`${song.id}:dither`));
    const seconds = Math.round((L.length / SR) * 1000) / 1000;
    meta.push({ id: song.id, title: song.title, genre: song.genre, bpm: song.bpm, key: song.key, bars: song.bars, seconds, file });
    console.log(`rendered ${file}  ${seconds.toFixed(3)} s  (${((Date.now() - ts) / 1000).toFixed(1)} s)`);
  }
  writeFileSync(join(AUDIO_DIR, 'songs.json'), JSON.stringify(meta, null, 2) + '\n');
  console.log(`wrote audio/songs.json  total ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

main();
