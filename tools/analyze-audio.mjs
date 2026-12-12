#!/usr/bin/env node
// Golden Ears audio analyzer.
//
//   node tools/analyze-audio.mjs            (run from the golden-ears folder)
//
// For every song in audio/songs.json: format, sample peak, RMS, approximate integrated loudness
// (BS.1770-style K-weighting and gating), octave-band energy from an averaged Hann-windowed FFT,
// DC offset, loop-seam continuity and click statistics. Exits non-zero if any check fails.

import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const AUDIO_DIR = join(HERE, '..', 'audio');
const BANDS = [63, 125, 250, 500, 1000, 2000, 4000, 8000, 12500];
const BAND_LABEL = ['63', '125', '250', '500', '1k', '2k', '4k', '8k', '12.5k'];

const db = (x) => 20 * Math.log10(Math.max(x, 1e-12));

function readWav(path) {
  const b = readFileSync(path);
  const fail = (m) => { throw new Error(`${path}: ${m}`); };
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') fail('not RIFF/WAVE');
  if (b.toString('ascii', 12, 16) !== 'fmt ' || b.readUInt32LE(16) !== 16) fail('fmt chunk is not a plain 16-byte PCM chunk');
  const fmt = { format: b.readUInt16LE(20), channels: b.readUInt16LE(22), rate: b.readUInt32LE(24), bits: b.readUInt16LE(34) };
  if (b.toString('ascii', 36, 40) !== 'data') fail('data chunk does not start at byte 36 (header is not 44 bytes)');
  const dataBytes = b.readUInt32LE(40);
  if (44 + dataBytes !== b.length) fail('data size does not match file size');
  if (b.readUInt32LE(4) !== 36 + dataBytes) fail('RIFF size wrong');
  const N = dataBytes / 4;
  const L = new Float64Array(N), R = new Float64Array(N);
  for (let n = 0; n < N; n++) { L[n] = b.readInt16LE(44 + n * 4) / 32768; R[n] = b.readInt16LE(46 + n * 4) / 32768; }
  return { fmt, L, R, N, bytes: b.length };
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

// Averaged power spectrum (Hann, 50% overlap, mean of L and R power).
function spectrum(L, R, rate, size = 8192) {
  const win = new Float64Array(size);
  for (let i = 0; i < size; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1));
  const pow = new Float64Array(size / 2 + 1);
  let frames = 0;
  for (let s = 0; s + size <= L.length; s += size / 2) {
    for (const ch of [L, R]) {
      const re = new Float64Array(size), im = new Float64Array(size);
      for (let i = 0; i < size; i++) re[i] = ch[s + i] * win[i];
      fft(re, im);
      for (let k = 0; k <= size / 2; k++) pow[k] += re[k] * re[k] + im[k] * im[k];
    }
    frames++;
  }
  for (let k = 0; k < pow.length; k++) pow[k] /= frames * 2;
  const binHz = rate / size;
  return BANDS.map((fc) => {
    const lo = fc / Math.SQRT2, hi = fc * Math.SQRT2;
    let e = 0;
    for (let k = Math.ceil(lo / binHz); k <= Math.floor(hi / binHz) && k < pow.length; k++) e += pow[k];
    return e;
  });
}

function biquad(b0, b1, b2, a1, a2) {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x) => { const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x; y2 = y1; y1 = y; return y; };
}
// BS.1770 K-weighting re-derived for the file's sample rate (RBJ high shelf + high pass).
function kWeight(rate) {
  const shelf = (() => {
    const f = 1681.974, g = 3.99984, q = 0.7071752, A = Math.pow(10, g / 40), w = (2 * Math.PI * f) / rate;
    const cw = Math.cos(w), al = Math.sin(w) / (2 * q), s = 2 * Math.sqrt(A) * al;
    const a0 = A + 1 - (A - 1) * cw + s;
    return biquad(A * (A + 1 + (A - 1) * cw + s) / a0, -2 * A * (A - 1 + (A + 1) * cw) / a0, A * (A + 1 + (A - 1) * cw - s) / a0,
      2 * (A - 1 - (A + 1) * cw) / a0, (A + 1 - (A - 1) * cw - s) / a0);
  })();
  const hp = (() => {
    const f = 38.13547, q = 0.5003270, w = (2 * Math.PI * f) / rate, cw = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
    return biquad((1 + cw) / 2 / a0, -(1 + cw) / a0, (1 + cw) / 2 / a0, -2 * cw / a0, (1 - al) / a0);
  })();
  return (x) => hp(shelf(x));
}

function loudness(L, R, rate) {
  const kl = kWeight(rate), kr = kWeight(rate), N = L.length;
  const sq = new Float64Array(N);
  for (let n = 0; n < N; n++) { const l = kl(L[n]), r = kr(R[n]); sq[n] = l * l + r * r; }
  const block = Math.round(0.4 * rate), hop = Math.round(0.1 * rate);
  const blocks = [];
  for (let s = 0; s + block <= N; s += hop) { let a = 0; for (let i = s; i < s + block; i++) a += sq[i]; blocks.push(a / block); }
  const lk = (z) => -0.691 + 10 * Math.log10(z);
  const abs = blocks.filter((z) => lk(z) > -70);
  const rel = lk(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
  const gated = abs.filter((z) => lk(z) > rel);
  return lk(gated.reduce((a, b) => a + b, 0) / gated.length);
}

function analyze(song) {
  const path = join(AUDIO_DIR, song.file);
  const w = readWav(path);
  const { L, R, N, fmt } = w;
  const fails = [];
  const check = (ok, msg) => { if (!ok) fails.push(msg); };

  check(fmt.format === 1 && fmt.channels === 2 && fmt.rate === 44100 && fmt.bits === 16, `format ${JSON.stringify(fmt)}`);
  let peak = 0, sum = 0, meanL = 0, meanR = 0;
  for (let n = 0; n < N; n++) {
    peak = Math.max(peak, Math.abs(L[n]), Math.abs(R[n]));
    sum += L[n] * L[n] + R[n] * R[n];
    meanL += L[n]; meanR += R[n];
  }
  meanL /= N; meanR /= N;
  const peakDb = db(peak), rmsDb = db(Math.sqrt(sum / (2 * N)));
  const lufs = loudness(L, R, fmt.rate);
  check(peakDb >= -7 && peakDb <= -5, `sample peak ${peakDb.toFixed(2)} dBFS outside -7..-5`);
  check(rmsDb >= -22 && rmsDb <= -17, `RMS ${rmsDb.toFixed(2)} dBFS outside -22..-17`);
  check(Math.abs(meanL) < 0.001 && Math.abs(meanR) < 0.001, `DC offset ${meanL.toExponential(2)} / ${meanR.toExponential(2)}`);
  const mb = w.bytes / 1e6;
  check(mb >= 2.5 && mb <= 4.5, `file size ${mb.toFixed(2)} MB outside 2.5..4.5`);
  const seconds = N / fmt.rate;
  check(Math.abs(seconds - song.seconds) < 0.01, `songs.json seconds ${song.seconds} != ${seconds.toFixed(3)}`);
  const expect = (song.bars * 4 * 60) / song.bpm;
  check(Math.abs(seconds - expect) < 0.001, `duration ${seconds.toFixed(4)} s != ${song.bars} bars at ${song.bpm} bpm (${expect.toFixed(4)} s)`);

  const bands = spectrum(L, R, fmt.rate);
  const maxBand = Math.max(...bands);
  const rel = bands.map((e) => 10 * Math.log10(e / maxBand));
  rel.forEach((r, i) => {
    const lim = BANDS[i] === 12500 ? -30 : -24;
    check(r >= lim, `${BAND_LABEL[i]} Hz band ${r.toFixed(1)} dB (limit ${lim})`);
  });

  // Loop seam: the jump from the last sample back to the first must be smaller than the typical
  // (mean absolute) sample-to-sample step of that channel. Also collect click statistics.
  const seam = [], clicks = [];
  for (const [name, ch] of [['L', L], ['R', R]]) {
    let stepSum = 0, maxStep = 0, maxAt = 0, big = 0;
    for (let n = 1; n < N; n++) {
      const d = Math.abs(ch[n] - ch[n - 1]);
      stepSum += d;
      if (d > maxStep) { maxStep = d; maxAt = n; }
      if (d > 0.5) big++;
    }
    const typical = stepSum / (N - 1), jump = Math.abs(ch[0] - ch[N - 1]);
    // Report-only: 95th percentile of the steps within 20 ms either side of the seam.
    const W = Math.round(0.02 * fmt.rate), near = [];
    for (let i = 1; i < W; i++) near.push(Math.abs(ch[N - i] - ch[N - i - 1]), Math.abs(ch[i] - ch[i - 1]));
    near.sort((a, b) => a - b);
    const local = near[Math.floor(near.length * 0.95)];
    seam.push({ name, jump, typical, local });
    clicks.push({ name, maxStep, maxAt: maxAt / fmt.rate, big });
    check(jump < typical, `loop seam ${name}: jump ${jump.toFixed(5)} >= typical step ${typical.toFixed(5)}`);
    check(big === 0, `${name}: ${big} sample-to-sample jumps above 0.5`);
  }

  return { song, peakDb, rmsDb, lufs, meanL, meanR, mb, seconds, rel, seam, clicks, fails };
}

function main() {
  const songs = JSON.parse(readFileSync(join(AUDIO_DIR, 'songs.json'), 'utf8'));
  let failed = 0;
  for (const s of songs) {
    for (const k of ['id', 'title', 'genre', 'bpm', 'key', 'bars', 'seconds', 'file']) if (s[k] == null) throw new Error(`songs.json: ${s.id} missing ${k}`);
    const r = analyze(s);
    const size = statSync(join(AUDIO_DIR, s.file)).size;
    console.log(`\n${s.title}  [${s.id}]  ${s.genre}, ${s.bpm} bpm, ${s.key}`);
    console.log(`  file        ${s.file}  ${(size / 1e6).toFixed(2)} MB  ${r.seconds.toFixed(3)} s`);
    console.log(`  peak        ${r.peakDb.toFixed(2)} dBFS`);
    console.log(`  RMS         ${r.rmsDb.toFixed(2)} dBFS`);
    console.log(`  loudness    ${r.lufs.toFixed(1)} LUFS (approx.)`);
    console.log(`  DC          L ${r.meanL.toExponential(1)}  R ${r.meanR.toExponential(1)}`);
    console.log(`  bands (dB)  ${BAND_LABEL.map((l, i) => `${l}:${r.rel[i].toFixed(1)}`).join('  ')}`);
    console.log(`  loop seam   ${r.seam.map((x) => `${x.name} jump ${x.jump.toFixed(4)} (typical ${x.typical.toFixed(4)}, local p95 ${x.local.toFixed(4)})`).join('   ')}`);
    console.log(`  max step    ${r.clicks.map((x) => `${x.name} ${x.maxStep.toFixed(3)} @ ${x.maxAt.toFixed(3)} s`).join('   ')}`);
    if (r.fails.length) { failed++; for (const f of r.fails) console.log(`  FAIL        ${f}`); }
    else console.log('  OK');
  }
  console.log(failed ? `\n${failed} song(s) failed` : '\nall songs pass');
  process.exit(failed ? 1 : 0);
}

main();
