// The rules of the game: pure functions, no engine.
import { describe, expect, it } from 'vitest';

await import('../game.js');
const G = globalThis.GoldenGame;

describe('frequency maths', () => {
  it('maps the log axis both ways', () => {
    expect(G.toUnit(20)).toBe(0);
    expect(G.toUnit(20000)).toBe(1);
    for (const hz of [31, 440, 1000, 9876]) expect(G.fromUnit(G.toUnit(hz))).toBeCloseTo(hz, 6);
    expect(G.toUnit(5)).toBe(0);
    expect(G.toUnit(99999)).toBe(1);
  });

  it('formats like an engineer would say it', () => {
    expect(G.formatHz(63)).toBe('63 Hz');
    expect(G.formatHz(1000)).toBe('1 kHz');
    expect(G.formatHz(1250)).toBe('1.25 kHz');
    expect(G.formatHz(3150)).toBe('3.15 kHz');
    expect(G.formatHz(12500)).toBe('12.5 kHz');
    expect(G.formatAxis(1000)).toBe('1k');
    expect(G.formatAxis(12500)).toBe('12.5k');
    expect(G.formatAxis(250)).toBe('250');
  });

  it('names the region a frequency sits in', () => {
    expect(G.regionOf(40).id).toBe('sub');
    expect(G.regionOf(60).id).toBe('bass');
    expect(G.regionOf(3000).id).toBe('uppermid');
    expect(G.regionOf(19000).id).toBe('brilliance');
  });

  it('draws a bell that peaks at its gain and fades away from it', () => {
    expect(G.bellDb(1000, 1000, 9, 2)).toBeCloseTo(9, 1);
    expect(G.bellDb(1000, 1000, -6, 2)).toBeCloseTo(-6, 1);
    expect(Math.abs(G.bellDb(100, 1000, 9, 2))).toBeLessThan(0.3);
  });
});

describe('dealing', () => {
  const songs = ['a', 'b', 'c', 'd'];

  it('deals the same game from the same seed', () => {
    expect(G.deal(G.MODES.golden, 'x', songs)).toEqual(G.deal(G.MODES.golden, 'x', songs));
    expect(G.deal(G.MODES.golden, 'x', songs)).not.toEqual(G.deal(G.MODES.golden, 'y', songs));
  });

  it('keeps banded modes on their bands and inside their range', () => {
    for (const mode of [G.MODES.apprentice, G.MODES.engineer]) {
      for (let s = 0; s < 40; s++) {
        for (const r of G.deal(mode, s, songs)) {
          expect(mode.bands).toContain(r.freq);
          expect(r.freq).toBeGreaterThanOrEqual(mode.range[0]);
          expect(r.freq).toBeLessThanOrEqual(mode.range[1]);
          expect(r.gainDb).toBe(mode.gainDb);
        }
      }
    }
  });

  it('only cuts in modes that allow it, and never plays the same song twice running', () => {
    const rounds = Array.from({ length: 30 }, (_, s) => G.deal(G.MODES.golden, s, songs)).flat();
    expect(rounds.some((r) => r.gainDb < 0)).toBe(true);
    expect(rounds.some((r) => r.gainDb > 0)).toBe(true);
    for (let s = 0; s < 30; s++) {
      const game = G.deal(G.MODES.engineer, s, songs);
      for (let i = 1; i < game.length; i++) expect(game[i].songId).not.toBe(game[i - 1].songId);
    }
  });

  it('gives everyone the same daily game', () => {
    const day = '2026-12-12';
    expect(G.deal(G.DAILY, `daily:${day}`, songs)).toHaveLength(5);
    expect(G.dayNumber('2026-12-01')).toBe(1);
    expect(G.dayNumber(day)).toBe(12);
  });
});

describe('scoring', () => {
  const round = { freq: 1000, gainDb: 9, q: 2 };
  const mode = G.MODES.engineer;

  it('pays 1000 for a dead-on guess and halves at sigma', () => {
    expect(G.score(round, 1000, mode, { elapsedMs: 60000 }).base).toBe(1000);
    const golden = G.MODES.golden;
    const half = G.score(round, 1000 * 2 ** golden.sigma, golden, { elapsedMs: 60000 });
    expect(half.base).toBe(500);
    expect(half.grade.id).toBe('close');
  });

  it('snaps a banded guess to the nearest band', () => {
    expect(G.score(round, 1080, mode).guess).toBe(1000);
    expect(G.score(round, 1080, mode).base).toBe(1000);
    expect(G.score(round, 1080, G.MODES.golden).guess).toBe(1080);
  });

  it('rewards speed, charges for hints and builds a streak multiplier', () => {
    const fast = G.score(round, 1000, mode, { elapsedMs: 2000 });
    const slow = G.score(round, 1000, mode, { elapsedMs: 40000 });
    expect(fast.speed).toBe(150);
    expect(slow.speed).toBe(0);
    const hinted = G.score(round, 1000, mode, { elapsedMs: 40000, hints: 1 });
    expect(hinted.total).toBe(750);
    const streaky = G.score(round, 1000, mode, { elapsedMs: 40000, streak: 3 });
    expect(streaky.multiplier).toBeCloseTo(1.3);
    expect(streaky.total).toBe(1300);
    expect(streaky.streak).toBe(4);
    const miss = G.score(round, 8000, mode, { streak: 5 });
    expect(miss.multiplier).toBe(1);
    expect(miss.streak).toBe(0);
    expect(miss.grade.id).toBe('off');
  });

  it('caps the streak multiplier', () => {
    expect(G.score(round, 1000, mode, { streak: 40 }).multiplier).toBeCloseTo(1.5);
  });

  it('ranks a perfect game S and an empty one D', () => {
    expect(G.rank(G.maxScore(mode), mode).letter).toBe('S');
    expect(G.rank(0, mode).letter).toBe('D');
  });
});

describe('hints', () => {
  it('halve the window around the answer', () => {
    const round = { freq: 3000 };
    const mode = G.MODES.golden;
    let prev = G.hintWindow(round, 0, mode);
    for (let h = 1; h <= 2; h++) {
      const [lo, hi] = G.hintWindow(round, h, mode);
      expect(round.freq).toBeGreaterThanOrEqual(lo);
      expect(round.freq).toBeLessThanOrEqual(hi);
      expect(Math.log2(hi / lo)).toBeCloseTo(Math.log2(prev[1] / prev[0]) / 2, 6);
      prev = [lo, hi];
    }
  });

  it('never cut a band off in banded modes', () => {
    const mode = G.MODES.apprentice;
    for (const freq of mode.bands) {
      const [lo, hi] = G.hintWindow({ freq }, 2, mode);
      expect(freq).toBeGreaterThanOrEqual(lo);
      expect(freq).toBeLessThanOrEqual(hi);
    }
  });
});

describe('profile', () => {
  it('tracks strengths per region and bests per mode', () => {
    let p = G.emptyProfile();
    p = G.recordRound(p, { freq: 3000 }, { accuracy: 0.8, streak: 2 });
    p = G.recordRound(p, { freq: 3500 }, { accuracy: 0.4, streak: 0 });
    p = G.recordGame(p, 'engineer', 4200);
    p = G.recordGame(p, 'engineer', 3100);
    const upper = G.regionStrengths(p).find((r) => r.id === 'uppermid');
    expect(upper.strength).toBeCloseTo(0.6);
    expect(G.regionStrengths(p).find((r) => r.id === 'sub').strength).toBeNull();
    expect(p.best.engineer).toBe(4200);
    expect(p.bestStreak).toBe(2);
    expect(p.games).toBe(2);
  });

  it('counts a daily streak that may end yesterday', () => {
    let p = G.emptyProfile();
    for (const d of ['2026-12-09', '2026-12-10', '2026-12-11']) p = G.recordGame(p, 'daily', 100, d);
    expect(G.dailyStreak(p, '2026-12-12')).toBe(3);
    p = G.recordGame(p, 'daily', 100, '2026-12-12');
    expect(G.dailyStreak(p, '2026-12-12')).toBe(4);
    expect(G.dailyStreak(p, '2026-12-14')).toBe(0);
  });

  it('counts a 0-point daily as played', () => {
    let p = G.emptyProfile();
    for (const d of ['2026-12-10', '2026-12-11']) p = G.recordGame(p, 'daily', 0, d);
    p = G.recordGame(p, 'daily', 0, '2026-12-12');
    expect(G.dailyStreak(p, '2026-12-12')).toBe(3);
  });

  it('shares a spoiler-free line', () => {
    const text = G.shareText({ mode: G.DAILY, total: 4321, results: [{ accuracy: 1 }, { accuracy: 0 }], day: '2026-12-12' });
    expect(text).toContain('Daily #12');
    expect(text).toContain('4,321 pts');
    expect(text).toContain('█▁');
  });
});
