// Golden Ears: the rules of the game. Pure functions, no engine and no DOM, so they run the
// same in the page, in LUNA and in the tests.

const GoldenGame = (() => {
  const MIN_HZ = 20;
  const MAX_HZ = 20000;
  const LOG_SPAN = Math.log2(MAX_HZ / MIN_HZ);

  /** The frequency regions engineers talk in, low to high. */
  const REGIONS = [
    { id: 'sub', name: 'Sub', short: 'Sub', lo: 20, hi: 60, feel: 'Felt more than heard. Rumble, weight, the floor shaking.' },
    { id: 'bass', name: 'Bass', short: 'Bass', lo: 60, hi: 250, feel: 'Kick thump and bass body. Warmth, or mud when overdone.' },
    { id: 'lowmid', name: 'Low mid', short: 'Low mid', lo: 250, hi: 500, feel: 'Boxy, woody, cardboard. Where mixes go muddy.' },
    { id: 'mid', name: 'Mid', short: 'Mid', lo: 500, hi: 2000, feel: 'Honk, nasal, telephone. The heart of most instruments.' },
    { id: 'uppermid', name: 'High mid', short: 'High mid', lo: 2000, hi: 4000, feel: 'Bite and attack. Harsh and tiring when pushed.' },
    { id: 'presence', name: 'Presence', short: 'Presence', lo: 4000, hi: 6000, feel: 'Clarity and edge. Vocals and snares jump forward.' },
    { id: 'brilliance', name: 'Air', short: 'Air', lo: 6000, hi: 20000, feel: 'Sparkle, air and sizzle. Hats, breath, shimmer.' },
  ];

  const OCTAVE_BANDS = [63, 125, 250, 500, 1000, 2000, 4000, 8000];
  const THIRD_OCTAVE_BANDS = [
    100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000,
  ];

  /**
   * Difficulty tiers. `sigma` is the error, in octaves, that halves the score. `bands` snaps
   * both the hidden frequency and the guess; `null` means continuous.
   */
  const MODES = {
    apprentice: {
      id: 'apprentice',
      name: 'Agent',
      tagline: 'Octave bands. The suspect is loud and clumsy.',
      detail: '8 BANDS / +12 dB',
      bands: OCTAVE_BANDS,
      range: [50, 11000],
      gainDb: 12,
      q: 1.4,
      cuts: false,
      sigma: 0.8,
      rounds: 8,
    },
    engineer: {
      id: 'engineer',
      name: 'Secret Agent',
      tagline: 'Third-octave bands. The suspect has had training.',
      detail: '21 BANDS / +9 dB',
      bands: THIRD_OCTAVE_BANDS,
      range: [90, 11000],
      gainDb: 9,
      q: 2,
      cuts: false,
      sigma: 0.45,
      rounds: 8,
    },
    golden: {
      id: 'golden',
      name: '00 Agent',
      tagline: 'Any frequency. Boosts and cuts. Q has gone home.',
      detail: 'CONTINUOUS / \u00b16 dB',
      bands: null,
      range: [60, 12000],
      gainDb: 6,
      q: 2.5,
      cuts: true,
      sigma: 0.3,
      rounds: 8,
    },
  };

  /** The daily challenge: everyone gets the same five rounds on the same day. */
  const DAILY = { ...MODES.engineer, id: 'daily', name: "Today's Mission", rounds: 5 };

  /** Round codenames. One Bond film each, roughed up by an audio engineer. */
  const MISSIONS = [
    'Dr. No-Mids', 'From Russia With Lows', 'Goldfader', 'Thunderbass', 'You Only Mix Twice',
    'De-Essers Are Forever', 'Live and Let Dither', 'The Man With the Golden Gain', 'The Spy Who Loved Mids',
    'Boomraker', 'For Your Ears Only', 'A Q to a Kill', 'The Living Decibels', 'Licence to Cut',
    'Tomorrow Never Dithers', 'The Width Is Not Enough', 'Dry Another Day', 'Quantum of Sibilance',
    'High Shelf Fall', 'On Her Majesty’s Sound System', 'No Time to Dither', 'GoldenEQ', 'A View to a Fill',
  ];

  /** What M says on the radio after each guess. */
  const DEBRIEF = {
    golden: ['Dead centre, 00.', 'Q wants to know how you did that without a gadget.'],
    sharp: ['Close enough for government work.', 'We’ll round it up in the paperwork.'],
    close: ['Right building.', 'Wrong floor.'],
    warm: ['That was the car park, 00.', 'The suspect is inside.'],
    off: ['You shot the hi-hat, 00.', 'It was unarmed.'],
  };

  /** Q's lines when you ask for a gadget. */
  const Q_LINES = [
    'The scanner, 00. Halves the search, costs you a quarter. Do not point it at the mixing desk.',
    'Second one. I’m billing your department, and I’m adding interest.',
  ];

  const GRADES = [
    { id: 'golden', label: 'Golden', max: 0.25 },
    { id: 'sharp', label: 'Sharp', max: 0.6 },
    { id: 'close', label: 'Close', max: 1 },
    { id: 'warm', label: 'Wide', max: 2 },
    { id: 'off', label: 'Missed', max: Infinity },
  ];

  const HINT_PENALTY = 0.25;
  const MAX_HINTS = 2;
  const SPEED_BONUS = 150;
  const SPEED_FULL_MS = 8000;
  const SPEED_ZERO_MS = 30000;
  const STREAK_STEP = 0.1;
  const STREAK_MAX = 0.5;

  // Seeded randomness: mulberry32 on a 32-bit hash, so a seed string always deals the same game.
  function hashSeed(text) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h;
  }

  function rng(seed) {
    let a = typeof seed === 'number' ? seed >>> 0 : hashSeed(String(seed));
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** `2026-12-12` in the player's own time zone. */
  function dayKey(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  /** Daily challenge number, counting from launch day. */
  function dayNumber(key) {
    const [y, m, d] = key.split('-').map(Number);
    return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(2026, 11, 1)) / 86400000) + 1;
  }

  // Frequency <-> position on a log axis, 0..1 across 20 Hz to 20 kHz.
  const toUnit = (hz) => Math.log2(Math.min(MAX_HZ, Math.max(MIN_HZ, hz)) / MIN_HZ) / LOG_SPAN;
  const fromUnit = (u) => MIN_HZ * 2 ** (Math.min(1, Math.max(0, u)) * LOG_SPAN);
  const octavesBetween = (a, b) => Math.abs(Math.log2(a / b));

  function nearestBand(hz, bands) {
    let best = bands[0];
    for (const b of bands) if (octavesBetween(hz, b) < octavesBetween(hz, best)) best = b;
    return best;
  }

  /** What the player's guess counts as: a band in banded modes, else the exact frequency. */
  function snap(hz, mode) {
    return mode.bands ? nearestBand(hz, mode.bands) : hz;
  }

  function regionOf(hz) {
    return REGIONS.find((r) => hz < r.hi) ?? REGIONS[REGIONS.length - 1];
  }

  /** "63 Hz", "800 Hz", "1.25 kHz", "12.5 kHz". */
  function formatHz(hz) {
    if (hz < 1000) return `${Math.round(hz)} Hz`;
    const k = hz / 1000;
    const text = k >= 10 ? k.toFixed(1) : k.toFixed(2);
    return `${text.replace(/\.?0+$/, '')} kHz`;
  }

  /** Short axis labels: "63", "1k", "12.5k". */
  function formatAxis(hz) {
    if (hz < 1000) return String(Math.round(hz));
    return `${(hz / 1000).toFixed(hz % 1000 ? 1 : 0).replace(/\.0$/, '')}k`;
  }

  /** Deal a game: one hidden move and one song per round. */
  function deal(mode, seed, songIds) {
    const rand = rng(seed);
    const rounds = [];
    const codenames = [...MISSIONS];
    let lastSong;
    let lastRegion;
    for (let i = 0; i < mode.rounds; i++) {
      let freq;
      // Re-deal a few times to avoid two rounds in a row in the same region.
      for (let tries = 0; tries < 6; tries++) {
        const [lo, hi] = mode.range;
        freq = lo * 2 ** (rand() * Math.log2(hi / lo));
        if (mode.bands) freq = nearestBand(freq, mode.bands.filter((b) => b >= lo && b <= hi));
        else freq = Math.round(freq);
        if (regionOf(freq).id !== lastRegion) break;
      }
      lastRegion = regionOf(freq).id;
      const cut = mode.cuts && rand() < 0.4;
      let songId = songIds[Math.floor(rand() * songIds.length)];
      if (songIds.length > 1 && songId === lastSong) songId = songIds[(songIds.indexOf(songId) + 1) % songIds.length];
      lastSong = songId;
      const codename = codenames.splice(Math.floor(rand() * codenames.length), 1)[0];
      rounds.push({ index: i, freq, gainDb: cut ? -mode.gainDb : mode.gainDb, q: mode.q, songId, codename });
    }
    return rounds;
  }

  /** Where the answer can be: the mode's range with a little room either side. */
  function playArea(mode) {
    return [Math.max(MIN_HZ, mode.range[0] / 1.12), Math.min(MAX_HZ, mode.range[1] * 1.12)];
  }

  /**
   * After each hint the search area halves around the hidden frequency, in octaves.
   * Returns the [lo, hi] window the answer is in.
   */
  function hintWindow(round, hints, mode) {
    let [lo, hi] = playArea(mode);
    for (let i = 0; i < hints; i++) {
      const mid = Math.sqrt(lo * hi);
      if (round.freq < mid) hi = mid;
      else lo = mid;
    }
    if (mode.bands && hints > 0) {
      // Keep whole bands inside the window so a snapped answer is never cut off.
      const inside = mode.bands.filter((b) => b >= lo && b <= hi);
      if (inside.length) [lo, hi] = [Math.min(lo, inside[0] / 1.06), Math.max(hi, inside[inside.length - 1] * 1.06)];
    }
    return [lo, hi];
  }

  function gradeFor(errorSigmas) {
    return GRADES.find((g) => errorSigmas <= g.max + 1e-9);
  }

  /**
   * Score a guess. `streak` is the number of Close-or-better rounds before this one.
   * Returns every part of the sum so the reveal can show its working.
   */
  function score(round, guessHz, mode, { hints = 0, elapsedMs = 0, streak = 0 } = {}) {
    const guess = snap(guessHz, mode);
    const error = octavesBetween(guess, round.freq);
    const accuracy = 2 ** -((error / mode.sigma) ** 2);
    const base = Math.round(1000 * accuracy);
    const grade = gradeFor(error / mode.sigma);
    const hit = grade.id === 'golden' || grade.id === 'sharp' || grade.id === 'close';
    const speedUnit = Math.min(1, Math.max(0, (SPEED_ZERO_MS - elapsedMs) / (SPEED_ZERO_MS - SPEED_FULL_MS)));
    const speed = hit ? Math.round(SPEED_BONUS * speedUnit * accuracy) : 0;
    const hintCost = Math.round((base + speed) * HINT_PENALTY * Math.min(hints, MAX_HINTS));
    const multiplier = hit ? 1 + Math.min(STREAK_MAX, STREAK_STEP * streak) : 1;
    const total = Math.max(0, Math.round((base + speed - hintCost) * multiplier));
    return { guess, error, accuracy, base, speed, hintCost, multiplier, total, grade, hit, streak: hit ? streak + 1 : 0 };
  }

  /** The best total a game could score, for the results ring. */
  function maxScore(mode) {
    let total = 0;
    for (let i = 0; i < mode.rounds; i++) total += Math.round((1000 + SPEED_BONUS) * (1 + Math.min(STREAK_MAX, STREAK_STEP * i)));
    return total;
  }

  /** A letter for the whole game, from the share of the best total. */
  function rank(total, mode) {
    const share = total / maxScore(mode);
    if (share >= 0.82) return { letter: 'S', title: 'Double-O Ears', status: 'COMPLETED', unlocks: ['big_head', 'golden_mic'] };
    if (share >= 0.65) return { letter: 'A', title: 'Licensed to EQ', status: 'COMPLETED', unlocks: ['big_head'] };
    if (share >= 0.48) return { letter: 'B', title: 'Field Recordist', status: 'COMPLETED', unlocks: [] };
    if (share >= 0.3) return { letter: 'C', title: 'Desk Monitor', status: 'INCOMPLETE', unlocks: [] };
    return { letter: 'D', title: 'Tea Duty', status: 'FAILED', unlocks: [] };
  }

  /**
   * Magnitude in dB of LUNA's bell at `hz`, from the RBJ peaking filter at 48 kHz. Close
   * enough to the LUNA Channel EQ's own curve to draw the reveal.
   */
  function bellDb(hz, f0, gainDb, q, sampleRate = 48000) {
    const A = 10 ** (gainDb / 40);
    const w0 = (2 * Math.PI * f0) / sampleRate;
    const alpha = Math.sin(w0) / (2 * q);
    const cos0 = Math.cos(w0);
    const b0 = 1 + alpha * A;
    const b1 = -2 * cos0;
    const b2 = 1 - alpha * A;
    const a0 = 1 + alpha / A;
    const a1 = -2 * cos0;
    const a2 = 1 - alpha / A;
    const w = (2 * Math.PI * hz) / sampleRate;
    const [c1, s1, c2, s2] = [Math.cos(w), Math.sin(w), Math.cos(2 * w), Math.sin(2 * w)];
    const nr = b0 + b1 * c1 + b2 * c2;
    const ni = -(b1 * s1 + b2 * s2);
    const dr = a0 + a1 * c1 + a2 * c2;
    const di = -(a1 * s1 + a2 * s2);
    return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
  }

  // Lifetime stats. Plain objects so they save as JSON anywhere.
  function emptyProfile() {
    return {
      version: 1,
      games: 0,
      rounds: 0,
      best: {},
      bestStreak: 0,
      regions: Object.fromEntries(REGIONS.map((r) => [r.id, { rounds: 0, accuracy: 0 }])),
      daily: {},
      dailyRuns: {},
    };
  }

  function recordRound(profile, round, result) {
    const p = structuredClone(profile);
    const region = p.regions[regionOf(round.freq).id];
    region.rounds += 1;
    region.accuracy += result.accuracy;
    p.rounds += 1;
    p.bestStreak = Math.max(p.bestStreak, result.streak);
    return p;
  }

  /** `accuracies` (one per round) is kept for a daily game, so it can be shared later. */
  function recordGame(profile, modeId, total, day, accuracies) {
    const p = structuredClone(profile);
    p.games += 1;
    p.best[modeId] = Math.max(p.best[modeId] ?? 0, total);
    if (day) {
      p.daily[day] = Math.max(p.daily[day] ?? 0, total);
      p.dailyRuns = { ...p.dailyRuns, [day]: accuracies ?? [] };
    }
    return p;
  }

  /** A saved profile from an older version, or junk, becomes a valid one. */
  function loadProfile(saved) {
    const base = emptyProfile();
    if (!saved || typeof saved !== 'object' || saved.version !== 1) return base;
    return { ...base, ...saved, regions: { ...base.regions, ...saved.regions }, dailyRuns: saved.dailyRuns ?? {} };
  }

  /** Mean accuracy per region, 0..1, or null where the player has no rounds yet. */
  function regionStrengths(profile) {
    return REGIONS.map((r) => {
      const s = profile.regions[r.id] ?? { rounds: 0, accuracy: 0 };
      return { ...r, rounds: s.rounds, strength: s.rounds ? s.accuracy / s.rounds : null };
    });
  }

  /** Days in a row, ending today or yesterday, with a daily result. */
  function dailyStreak(profile, today) {
    let streak = 0;
    const d = new Date(`${today}T12:00:00`);
    if (profile.daily[today] == null) d.setDate(d.getDate() - 1);
    while (profile.daily[dayKey(d)] != null) {
      streak += 1;
      d.setDate(d.getDate() - 1);
    }
    return streak;
  }

  const BARS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

  /** The text a player pastes into a chat: no spoilers, one bar per round. */
  function shareText({ mode, total, results, day }) {
    const title = day ? `GOLDEN EARS · Daily #${dayNumber(day)}` : `GOLDEN EARS · ${mode.name}`;
    const bars = results.map((r) => BARS[Math.min(7, Math.floor(r.accuracy * 8))]).join('');
    return `${title}\nMission report: ${total.toLocaleString('en-GB')} pts  ${bars}\nBurn after reading.`;
  }

  return {
    MIN_HZ,
    MAX_HZ,
    REGIONS,
    MODES,
    DAILY,
    GRADES,
    MISSIONS,
    DEBRIEF,
    Q_LINES,
    MAX_HINTS,
    HINT_PENALTY,
    rng,
    hashSeed,
    dayKey,
    dayNumber,
    toUnit,
    fromUnit,
    octavesBetween,
    nearestBand,
    snap,
    regionOf,
    formatHz,
    formatAxis,
    deal,
    hintWindow,
    playArea,
    score,
    maxScore,
    rank,
    bellDb,
    emptyProfile,
    recordRound,
    recordGame,
    loadProfile,
    regionStrengths,
    dailyStreak,
    shareText,
  };
})();

globalThis.GoldenGame = GoldenGame;
