// Golden Ears: the app. Boots the engine, builds the game's session, and runs the screens:
// boot -> home -> game -> results. Engine work lives in logic.js and the rules in game.js.

const G = globalThis.GoldenGame;
const L = globalThis.AddOnLogic;
const $ = (id) => document.getElementById(id);
const STORE_ID = 'com.cp.golden_ears';

const sfx = new Fx.Sfx();
const sparks = new Fx.Sparks($('sparks'));
const ambient = new Fx.Ambient($('ambient'));

const app = {
  luna: undefined,
  rig: undefined,
  songs: [],
  profile: G.emptyProfile(),
  settings: { sfx: true, seenHelp: false },
  store: undefined,
  screen: 'boot',
  game: undefined,
};

// Song artwork: a warm conic swirl per song, no images to load.
const ART = [
  'conic-gradient(from 200deg, #ffcf86, #b8572f, #3a1d14, #f0a35e, #ffcf86)',
  'conic-gradient(from 40deg, #f6e0b5, #8b6a45, #2b2219, #d9b27a, #f6e0b5)',
  'conic-gradient(from 120deg, #ffe7ad, #c98f3c, #241a10, #8a7a5c, #ffe7ad)',
  'conic-gradient(from 300deg, #f3d9a7, #a0703f, #1f1913, #e2b874, #f3d9a7)',
];
const songById = (id) => app.songs.find((s) => s.id === id);
const artFor = (id) => ART[Math.max(0, app.songs.findIndex((s) => s.id === id)) % ART.length];

// Screens ---------------------------------------------------------------------------------
function show(name) {
  if (app.screen === name) return;
  const from = $(`screen-${app.screen}`);
  const to = $(`screen-${name}`);
  from.classList.add('is-leaving');
  from.classList.remove('is-active');
  setTimeout(() => {
    from.hidden = true;
    from.classList.remove('is-leaving');
  }, 380);
  to.hidden = false;
  void to.offsetWidth;
  requestAnimationFrame(() => to.classList.add('is-active'));
  app.screen = name;
  document.body.dataset.screen = name;
}

let toastTimer;
function toast(text) {
  const el = $('toast');
  el.innerHTML = '<svg class="icon"><use href="#i-check"/></svg>';
  el.append(text);
  el.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-on'), 2200);
}

// Dialogs ---------------------------------------------------------------------------------
let openDialog;
let dialogReturn;
function openModal(id) {
  const layer = $(id);
  dialogReturn = document.activeElement;
  layer.hidden = false;
  openDialog = layer;
  layer.querySelector('.btn-primary, .btn-danger, .btn')?.focus({ focusVisible: false });
}
function closeModal() {
  if (!openDialog) return;
  openDialog.hidden = true;
  openDialog = undefined;
  // Focus goes back where it was, unless that element has since been hidden (the boot screen).
  const back = dialogReturn?.isConnected && dialogReturn.getClientRects().length ? dialogReturn : undefined;
  if (back) back.focus({ focusVisible: false });
  else document.querySelector(`#screen-${app.screen} .btn-primary:not([hidden])`)?.focus({ focusVisible: false });
  // A round that finished loading behind the dialog starts now.
  const deferred = app.game?.deferred;
  if (deferred) {
    app.game.deferred = undefined;
    deferred();
  }
}
for (const layer of document.querySelectorAll('.dialog-layer')) {
  layer.addEventListener('click', (e) => {
    if (e.target === layer || e.target.closest('[data-close]')) closeModal();
  });
  layer.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const items = [...layer.querySelectorAll('button:not([disabled])')];
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });
}

// Saved state -----------------------------------------------------------------------------
// luna.storage survives updates of the Add On; web storage is the fallback when it is missing.
async function loadSaved() {
  try {
    app.store = app.luna.storage.context(STORE_ID);
    const [profile, settings] = await Promise.all([app.store.get('profile'), app.store.get('settings')]);
    app.profile = G.loadProfile(profile);
    app.settings = { ...app.settings, ...(settings ?? {}) };
  } catch {
    app.store = undefined;
    try {
      app.profile = G.loadProfile(JSON.parse(localStorage.getItem(`${STORE_ID}.profile`) ?? 'null'));
      app.settings = { ...app.settings, ...JSON.parse(localStorage.getItem(`${STORE_ID}.settings`) ?? '{}') };
    } catch {
      app.profile = G.emptyProfile();
    }
  }
  sfx.enabled = app.settings.sfx !== false;
}

async function save(key) {
  const value = key === 'profile' ? app.profile : app.settings;
  try {
    if (app.store) await app.store.set(key, value);
    else localStorage.setItem(`${STORE_ID}.${key}`, JSON.stringify(value));
  } catch (e) {
    console.warn('Golden Ears: could not save', key, e);
  }
}

// Boot ------------------------------------------------------------------------------------
function bootStatus(text, progress) {
  $('boot-status').textContent = text;
  const bar = document.querySelector('.boot-progress');
  bar.classList.toggle('is-indeterminate', progress == null);
  if (progress != null) {
    document.querySelector('.boot-progress-fill').style.transform = `scaleX(${Math.max(0.04, progress)})`;
    bar.setAttribute('aria-valuenow', String(Math.round(progress * 100)));
  }
}

async function connect() {
  for (let attempt = 0; ; attempt++) {
    try {
      return await Luna.connect();
    } catch (e) {
      if (!(e instanceof Luna.NotRunning)) throw e;
      bootStatus(attempt ? 'Waiting for LUNA. Open LUNA, or run the web build.' : 'Looking for LUNA', null);
      await L.sleep(1500);
    }
  }
}

async function loadBytes(song) {
  const res = await fetch(song.file);
  if (!res.ok) throw new Error(`Couldn’t load ${song.title} (${res.status})`);
  const blob = await res.blob();
  return new File([blob], song.file.split('/').pop(), { type: 'audio/wav' });
}

async function boot() {
  const bootEl = document.querySelector('.boot');
  bootEl.classList.remove('is-ready');
  $('boot-error').hidden = true;
  $('boot-enter').hidden = true;
  try {
    bootStatus('Starting the LUNA engine', null);
    app.luna = await connect();
    bootStatus('Reading the set list', 0.12);
    const res = await fetch('audio/songs.json');
    if (!res.ok) throw new Error('The songs are missing from this build.');
    app.songs = (await res.json()).map((s) => ({ ...s, file: s.file.includes('/') ? s.file : `audio/${s.file}` }));
    bootStatus('Opening the practice session', 0.2);
    const session = await L.ownSession(app.luna);
    app.rig = await L.buildRig(session, app.songs, loadBytes, (p, label) => {
      bootStatus(label === 'EQ' ? 'Warming up the Qi EQ' : `Loading ${label}`, 0.2 + p * 0.75);
    });
    await loadSaved();
    wireEngine();
    bootStatus('Ready', 1);
    await Fx.wait(250);
    bootEl.classList.add('is-ready');
    $('boot-enter').hidden = false;
    $('boot-enter').focus();
  } catch (e) {
    console.error(e);
    showBootError(e);
  }
}

function showBootError(e) {
  const noIsolation = typeof SharedArrayBuffer === 'undefined' && !Luna.isEmbeddedInLuna?.();
  $('boot-error-text').textContent = noIsolation
    ? 'This page needs desktop Chrome, served with cross-origin isolation (the web build’s serve.py does this).'
    : e?.message ?? String(e);
  $('boot-error').hidden = false;
  $('boot-enter').hidden = true;
  document.querySelector('.boot').classList.add('is-ready');
}

$('boot-retry').addEventListener('click', () => location.reload());
$('boot-enter').addEventListener('click', () => {
  sfx.unlock();
  sfx.place();
  renderHome();
  show('home');
  if (!app.settings.seenHelp) {
    setTimeout(() => openModal('dialog-help'), 700);
    app.settings.seenHelp = true;
    save('settings');
  }
});

// Engine follow: meters and the playhead -------------------------------------------------
const meterBars = [...document.querySelectorAll('.np-meter i')];
function wireEngine() {
  const { session } = app.rig;
  const master = session.master;
  let level = 0;
  master.meter.onChange(() => {
    level = master.meter.max ?? 0;
  });
  // One frame loop for everything level-driven, transforms only.
  let shown = 0;
  const fill = $('meter-fill');
  const tick = () => {
    requestAnimationFrame(tick);
    const playing = session.transport.playing.value === true;
    const target = playing ? level : 0;
    shown += (target - shown) * (target > shown ? 0.5 : 0.12);
    fill.style.transform = `scaleX(${shown.toFixed(3)})`;
    meterBars.forEach((bar, i) => {
      const jitter = 0.55 + 0.45 * Math.sin(performance.now() / (90 + i * 37) + i * 1.7);
      bar.style.transform = `scaleY(${Math.max(0.15, Math.min(1, shown * jitter * 1.4)).toFixed(3)})`;
    });
    ambient.setLevel(app.screen === 'game' ? shown : shown * 0.4);
    field.setLevel(shown);
  };
  requestAnimationFrame(tick);

  const t = session.transport;
  const ring = $('play-ring');
  const paintPlaying = () => {
    const playing = t.playing.value === true;
    $('play-icon').innerHTML = `<use href="#i-${playing ? 'pause' : 'play'}"/>`;
    $('btn-play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
    $('now-playing').classList.toggle('is-playing', playing);
  };
  t.playing.onChange(paintPlaying);
  paintPlaying();
  t.location.onChange(() => {
    const pos = L.loopPosition(app.rig);
    ring.style.strokeDashoffset = String(182.2 * (1 - pos));
  });

  app.luna.sessions.onChange(() => {
    const current = app.luna.sessions.current();
    if (current && current.id !== session.id) {
      showBootError(new Error('Another session was opened in LUNA. Reopen Golden Ears to keep playing.'));
      show('boot');
    }
  });
}

// Home ------------------------------------------------------------------------------------
// Each tier's artwork: wide and tall for Apprentice, narrower for Engineer, and a narrow
// boost beside a cut for Golden Ears.
const MODE_ART = {
  apprentice: [{ u: 0.5, db: 12, q: 0.7 }],
  engineer: [{ u: 0.5, db: 9, q: 2.2 }],
  golden: [{ u: 0.36, db: 7, q: 4.5 }, { u: 0.7, db: -5, q: 4 }],
};

function modeArt(mode) {
  const w = 92;
  const h = 58;
  const zero = 36;
  const scale = 26 / 12;
  const moves = MODE_ART[mode.id] ?? MODE_ART.engineer;
  let d = '';
  let cut = '';
  let inCut = false;
  for (let i = 0; i <= 60; i++) {
    const u = i / 60;
    const hz = G.fromUnit(0.1 + u * 0.8);
    let db = 0;
    for (const m of moves) db += G.bellDb(hz, G.fromUnit(0.1 + m.u * 0.8), m.db, m.q);
    const pt = `${(u * w).toFixed(1)} ${(zero - db * scale).toFixed(1)}`;
    d += `${i ? 'L' : 'M'}${pt}`;
    // Cuts are drawn in the cut colour, as on the field.
    if (db < -0.25) {
      cut += `${inCut ? 'L' : 'M'}${pt}`;
      inCut = true;
    } else inCut = false;
  }
  const lines = [0.25, 0.5, 0.75].map((u) => `<line class="grid-line" x1="${u * w}" x2="${u * w}" y1="6" y2="${h - 6}"/>`).join('');
  return `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true">${lines}<line class="grid-line" x1="0" x2="${w}" y1="${zero}" y2="${zero}"/><path class="area" d="${d}L${w} ${zero}L0 ${zero}Z"/><path class="curve" d="${d}"/>${cut ? `<path class="curve curve-cut" d="${cut}"/>` : ''}</svg>`;
}

function renderModes() {
  const list = $('modes');
  list.replaceChildren();
  Object.values(G.MODES).forEach((mode, i) => {
    const best = app.profile.best[mode.id];
    const el = document.createElement('button');
    el.className = 'mode reveal-up';
    el.style.setProperty('--i', String(3 + i));
    el.setAttribute('role', 'listitem');
    el.setAttribute('aria-label', `${mode.name}: ${mode.tagline}${best ? ` Best ${best}.` : ''}`);
    el.innerHTML = `
      <span class="mode-art">${modeArt(mode)}</span>
      <span class="mode-text"><span class="mode-name"></span><span class="mode-tagline"></span></span>
      <span class="mode-meta"><span class="mode-detail"></span><span class="mode-best"></span></span>
      <span class="mode-go" aria-hidden="true"><svg class="icon"><use href="#i-arrow"/></svg></span>`;
    el.querySelector('.mode-name').textContent = mode.name;
    el.querySelector('.mode-tagline').textContent = mode.tagline;
    el.querySelector('.mode-detail').textContent = mode.detail;
    el.querySelector('.mode-best').innerHTML = best ? `Best <b>${Fx.format(best)}</b>` : 'Not played yet';
    el.addEventListener('mouseenter', () => sfx.hover());
    el.addEventListener('click', () => startGame(mode.id));
    list.append(el);
  });
}

function renderProfile() {
  const bars = $('profile-bars');
  bars.replaceChildren();
  const strengths = G.regionStrengths(app.profile);
  for (const r of strengths) {
    const el = document.createElement('div');
    const pct = r.strength == null ? null : Math.round(r.strength * 100);
    el.className = `pbar${pct == null ? ' is-empty' : ''}${pct != null && pct < 22 ? ' is-low' : ''}`;
    el.title = `${r.name} (${G.formatHz(r.lo)} to ${G.formatHz(r.hi)}): ${r.feel}`;
    el.innerHTML = '<div class="pbar-track"><div class="pbar-fill"></div><span class="pbar-pct"></span></div><span class="pbar-name"><span class="pbar-long"></span><span class="pbar-short"></span></span>';
    el.querySelector('.pbar-long').textContent = r.name;
    el.querySelector('.pbar-short').textContent = r.short;
    el.querySelector('.pbar-pct').textContent = pct == null ? '–' : `${pct}`;
    const h = pct == null ? 100 : Math.max(4, pct);
    el.style.setProperty('--h', `${h}%`);
    const fillEl = el.querySelector('.pbar-fill');
    fillEl.style.transform = 'scaleY(0)';
    bars.append(el);
    requestAnimationFrame(() => requestAnimationFrame(() => (fillEl.style.transform = `scaleY(${h / 100})`)));
  }
  const played = strengths.filter((r) => r.strength != null);
  const note = $('profile-note');
  if (played.length >= 3) {
    const best = played.reduce((a, b) => (b.strength > a.strength ? b : a));
    const worst = played.reduce((a, b) => (b.strength < a.strength ? b : a));
    note.innerHTML = '';
    note.append('Sharpest in the ');
    note.append(Object.assign(document.createElement('b'), { textContent: best.name.toLowerCase() }));
    if (worst.id !== best.id) {
      note.append('. Work on the ');
      note.append(Object.assign(document.createElement('b'), { textContent: worst.name.toLowerCase() }));
    }
    note.append('.');
  } else {
    note.textContent = 'Play a few rounds to map where your hearing is sharpest.';
  }
}

let dailyTimer;
let dailyShown; // the day the daily card is showing, for its Share button
function renderDaily() {
  const today = G.dayKey();
  dailyShown = today;
  const played = app.profile.daily[today] != null;
  $('daily-number').textContent = `#${G.dayNumber(today)}`;
  $('btn-daily').hidden = played;
  $('btn-daily-share').hidden = !played;
  $('daily-done').hidden = !played;
  $('daily-title').textContent = played ? 'Done for today' : 'Today’s set';
  $('daily-sub').textContent = played ? 'Back tomorrow with five new rounds.' : 'Third-octave bands, studio-sized boosts. One go per day.';
  $('daily-ghost').hidden = played;
  if (played) {
    $('daily-score').textContent = Fx.format(app.profile.daily[today]);
    const bars = $('daily-bars');
    bars.replaceChildren();
    (app.profile.dailyRuns[today] ?? []).forEach((a, i) => {
      const bar = document.createElement('i');
      bar.style.height = `${Math.max(8, a * 100)}%`;
      bar.style.animationDelay = `${i * 70}ms`;
      bars.append(bar);
    });
  }
  const paintNext = () => {
    const now = new Date();
    const next = new Date(now);
    next.setHours(24, 0, 0, 0);
    const mins = Math.max(0, Math.round((next - now) / 60000));
    $('daily-next').textContent = played ? `Next in ${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m` : '';
    if (G.dayKey() !== today) renderDaily();
  };
  paintNext();
  clearInterval(dailyTimer);
  dailyTimer = setInterval(paintNext, 30000);
}

function renderHome() {
  const streak = G.dailyStreak(app.profile, G.dayKey());
  $('chip-streak-value').textContent = streak ? String(streak) : '';
  $('chip-streak').querySelector('.stat-chip-label').textContent = streak ? 'day streak' : 'Start a streak';
  $('chip-streak').classList.toggle('is-hot', streak > 0);
  $('chip-rounds').hidden = app.profile.rounds === 0;
  $('chip-rounds-value').textContent = Fx.format(app.profile.rounds);
  renderDaily();
  renderModes();
  renderProfile();
  paintSoundButton();
}

function paintSoundButton() {
  const on = app.settings.sfx !== false;
  const btn = $('btn-sound');
  btn.setAttribute('aria-pressed', String(on));
  btn.setAttribute('aria-label', on ? 'Sound effects on' : 'Sound effects off');
  btn.title = on ? 'Sound effects on' : 'Sound effects off';
  btn.innerHTML = `<svg class="icon"><use href="#i-${on ? 'sound' : 'mute'}"/></svg>`;
}

$('btn-sound').addEventListener('click', () => {
  app.settings.sfx = app.settings.sfx === false;
  sfx.enabled = app.settings.sfx;
  paintSoundButton();
  sfx.toggle(true);
  save('settings');
});
$('btn-help').addEventListener('click', () => openModal('dialog-help'));
$('btn-daily').addEventListener('click', () => startGame('daily'));
$('btn-daily-share').addEventListener('click', async () => {
  const day = dailyShown ?? G.dayKey();
  if (app.profile.daily[day] == null) return;
  const text = G.shareText({ mode: G.DAILY, total: app.profile.daily[day], results: (app.profile.dailyRuns[day] ?? []).map((accuracy) => ({ accuracy })), day });
  toast((await Share.copy(text)) ? 'Result copied. Paste it anywhere.' : 'Couldn’t reach the clipboard.');
});

// Game ------------------------------------------------------------------------------------
const field = new Field.FrequencyField({
  onGuess: (hz) => onGuess(hz),
  onHover: () => {},
  onExplore: (hz) => explore(hz),
  onExploreEnd: () => exploreEnd(),
});

const writeAudible = L.latestOnly((on) => L.setAudible(app.rig, on));
const writeFrequency = L.latestOnly((hz) => L.setFrequency(app.rig, hz));

function startGame(modeId) {
  if (app.screen === 'game') return;
  const daily = modeId === 'daily';
  const mode = daily ? G.DAILY : G.MODES[modeId];
  const today = G.dayKey();
  if (daily && app.profile.daily[today] != null) return;
  if (daily) {
    // One go per day: starting it counts, so closing the window can't buy a replay.
    app.profile = { ...app.profile, daily: { ...app.profile.daily, [today]: 0 }, dailyRuns: { ...app.profile.dailyRuns, [today]: [] } };
    save('profile');
  }
  const seed = daily ? `daily:${today}` : `${modeId}:${Date.now()}`;
  app.game = {
    modeId,
    mode,
    daily: daily ? today : null,
    rounds: G.deal(mode, seed, app.songs.map((s) => s.id)),
    index: 0,
    results: [],
    total: 0,
    streak: 0,
    hints: 0,
    guess: undefined,
    phase: 'listen',
    startedAt: 0,
    bestStreak: 0,
  };
  field.setMode(mode);
  $('hud-rounds').textContent = String(mode.rounds);
  $('hud-mode').textContent = mode.name;
  $('hud-score').textContent = '0';
  paintStreak(false);
  const pips = $('pips');
  pips.replaceChildren(...app.game.rounds.map(() => document.createElement('li')));
  sfx.lock();
  show('game');
  startRound(0);
}

function paintStreak(bump) {
  const g = app.game;
  const mult = 1 + Math.min(0.5, 0.1 * (g?.streak ?? 0));
  $('streak-value').textContent = `×${mult.toFixed(1)}`;
  $('streak').classList.toggle('is-hot', (g?.streak ?? 0) > 0);
  $('streak').title = g?.streak ? `${g.streak} good rounds in a row` : 'Land Close or better to build a streak';
  if (bump) {
    $('streak').classList.remove('bump');
    void $('streak').offsetWidth;
    $('streak').classList.add('bump');
  }
}

function setPrompt(main, sub) {
  const el = $('stage-prompt');
  if ($('prompt-main').textContent === main && $('prompt-sub').textContent === sub) return;
  $('prompt-main').textContent = main;
  $('prompt-sub').textContent = sub;
  el.classList.remove('swap');
  void el.offsetWidth;
  el.classList.add('swap');
}

function paintAB(on) {
  const ab = $('ab');
  ab.dataset.state = on ? 'eq' : 'flat';
  for (const btn of ab.querySelectorAll('.ab-option')) btn.setAttribute('aria-checked', String((btn.dataset.ab === 'eq') === on));
}

/** The Flat/EQ switch. Ignored while a round loads: the engine is mid-transaction then. */
function setAB(on, { quiet = false } = {}) {
  if (!app.rig || app.game?.phase === 'loading' || app.game?.phase === 'switching') return;
  paintAB(on);
  if (!quiet) sfx.toggle(on);
  writeAudible(on).catch((e) => {
    engineError(e);
    paintAB(app.rig.slot.bypassed?.value === false);
  });
}

function engineError(e) {
  console.error(e);
  toast('LUNA didn’t answer that. Try again.');
}

async function startRound(i) {
  const g = app.game;
  const round = g.rounds[i];
  const song = songById(round.songId);
  g.index = i;
  g.hints = 0;
  g.guess = undefined;
  g.phase = 'loading'; // no input until the engine has the round set up
  g.startedAt = 0;
  exploring = false;

  field.reset();
  field.setState('locked');
  $('breakdown').classList.remove('is-on');
  $('stage-prompt').classList.remove('has-breakdown');
  document.querySelector('.deck').classList.remove('is-reveal');
  $('timer-fill').style.transform = 'scaleX(1)';
  $('hud-round').textContent = String(i + 1);
  [...$('pips').children].forEach((li, n) => li.classList.toggle('is-current', n === i));
  $('np-title').textContent = song.title;
  $('np-meta').textContent = `${song.genre} · ${song.bpm} BPM`;
  $('np-art').style.setProperty('--art', artFor(song.id));
  paintLock();
  paintHint();
  paintAB(true);
  $('deck-hint').innerHTML = '<kbd>B</kbd> to compare';
  $('deck-hint').classList.remove('is-explore');
  if (g.mode.cuts) setPrompt('Boost or cut?', `Something moved by ${g.mode.gainDb} dB. Compare, then point at it.`);
  else setPrompt('Where’s the boost?', 'Flip between Flat and EQ, then click the frequency you hear.');

  // The round card covers the switch while the engine changes song and hides the move.
  const card = $('round-card');
  $('round-card-kicker').textContent = g.daily ? `Daily Ear · Round` : 'Round';
  $('round-card-number').textContent = String(i + 1);
  $('round-card-song').textContent = song.title;
  card.classList.remove('is-on');
  void card.offsetWidth;
  if (!Fx.reducedMotion()) card.classList.add('is-on');
  const minCard = Fx.wait(Fx.reducedMotion() ? 0 : 900);
  const current = () => app.game === g && g.index === i;
  g.loading = (async () => {
    try {
      await writeAudible.settled();
      await L.setAudible(app.rig, true);
      if (current()) await L.selectSong(app.rig, round.songId);
      if (current()) await L.setChallenge(app.rig, round);
      if (current()) await L.play(app.rig);
    } catch (e) {
      engineError(e);
    }
  })();
  await Promise.all([g.loading, minCard]);
  if (!current()) return;
  const begin = () => {
    if (!current() || g.phase !== 'loading') return;
    g.phase = 'listen';
    field.setState('guess');
    paintHint();
    g.startedAt = performance.now();
    field.root.focus({ preventScroll: true });
    runTimer(g, i);
  };
  if (openDialog) g.deferred = begin;
  else begin();
}

/** The speed bonus drains along the bottom of the field: full for 8 s, gone at 30 s. */
function runTimer(g, i) {
  const fill = $('timer-fill');
  const wrap = fill.parentElement;
  const label = $('timer-label');
  label.textContent = 'Speed bonus +150';
  wrap.classList.remove('is-spent');
  const step = () => {
    if (app.game !== g || g.index !== i || g.phase !== 'listen') return;
    const elapsed = performance.now() - g.startedAt;
    const left = Math.min(1, Math.max(0, (30000 - elapsed) / 22000));
    fill.style.transform = `scaleX(${left.toFixed(4)})`;
    const bonus = `Speed bonus +${Math.round(150 * left)}`;
    if (label.textContent !== bonus) label.textContent = bonus;
    if (left === 0) {
      wrap.classList.add('is-spent');
      return;
    }
    requestAnimationFrame(step);
  };
  fill.style.transform = 'scaleX(1)';
  requestAnimationFrame(step);
}

function paintLock() {
  const g = app.game;
  const btn = $('btn-lock');
  const label = $('lock-label');
  if (g.phase === 'reveal') {
    btn.disabled = false;
    label.textContent = g.index + 1 >= g.rounds.length ? 'See results' : 'Next round';
  } else if (g.guess == null) {
    btn.disabled = true;
    label.textContent = 'Click the field to guess';
  } else {
    btn.disabled = false;
    label.textContent = `Lock in ${G.formatHz(g.guess)}`;
  }
}

function paintHint() {
  const g = app.game;
  const dots = [...$('hint-dots').children];
  dots.forEach((d, n) => d.classList.toggle('is-used', n < g.hints));
  $('btn-hint').disabled = g.phase !== 'listen' || g.hints >= G.MAX_HINTS;
  $('btn-hint').title = `Halve the search area. Costs ${G.HINT_PENALTY * 100}% of this round’s points.`;
}

let lastGuessSound = 0;
function onGuess(hz) {
  const g = app.game;
  if (!g || g.phase !== 'listen') return;
  const first = g.guess == null;
  g.guess = hz;
  paintLock();
  ambient.setFocus(G.toUnit(hz));
  const now = performance.now();
  if (first) sfx.place();
  else if (now - lastGuessSound > 45) {
    sfx.tick();
    lastGuessSound = now;
  }
}

function useHint() {
  const g = app.game;
  if (!g || g.phase !== 'listen' || g.hints >= G.MAX_HINTS) return;
  g.hints += 1;
  const round = g.rounds[g.index];
  const win = G.hintWindow(round, g.hints, g.mode);
  field.setWindow(win);
  sfx.hint();
  paintHint();
  setPrompt('Narrower now.', `It’s between ${G.formatHz(win[0])} and ${G.formatHz(win[1])}.`);
}

const GRADE_LINES = {
  golden: 'Dead on.',
  sharp: 'Right on it.',
  close: 'Right neighbourhood.',
  warm: 'Same side, wrong seat.',
  off: 'Not this time.',
};

async function lockIn() {
  const g = app.game;
  if (!g || g.phase !== 'listen' || g.guess == null) return;
  g.phase = 'reveal';
  document.querySelector('.deck').classList.add('is-reveal');
  const round = g.rounds[g.index];
  const elapsedMs = g.startedAt ? performance.now() - g.startedAt : 60000;
  const result = G.score(round, g.guess, g.mode, { hints: g.hints, elapsedMs, streak: g.streak });
  g.streak = result.streak;
  g.bestStreak = Math.max(g.bestStreak, g.streak);
  g.results.push({ ...result, round });
  const before = g.total;
  g.total += result.total;

  sfx.lock();
  setAB(true, { quiet: true });
  field.reveal(round, result);
  paintLock();
  paintHint();
  $('pips').children[g.index].dataset.grade = result.grade.id;
  $('pips').children[g.index].classList.remove('is-current');
  setPrompt(GRADE_LINES[result.grade.id], '');
  ambient.setFocus(G.toUnit(round.freq));
  app.profile = G.recordRound(app.profile, round, result);
  save('profile');

  // The rest is presentation; stop if the player has already moved on.
  const i = g.index;
  const still = () => app.game === g && g.index === i && g.phase === 'reveal';
  await Fx.wait(380);
  if (!still()) return;
  sfx.verdict(result.grade.id);
  const p = field.truthPoint();
  const burst = { golden: [160, 1.35], sharp: [80, 1.1], close: [36, 0.85] }[result.grade.id];
  if (burst) sparks.burst(p.x, p.y, { count: burst[0], power: burst[1] });

  renderBreakdown(result);
  await Fx.wait(700);
  if (!still()) {
    $('hud-score').textContent = Fx.format(g.total);
    return;
  }
  const scoreEl = $('hud-score');
  scoreEl.classList.remove('bump');
  void scoreEl.offsetWidth;
  scoreEl.classList.add('bump');
  Fx.countUp(scoreEl, before, g.total, { ms: 900, onStep: () => sfx.count() });
  paintStreak(result.hit);
  if (still()) {
    field.startExplore();
    const hint = $('deck-hint');
    hint.textContent = 'Drag across the field to move the EQ and hear it anywhere';
    hint.classList.add('is-explore');
  }
}

function renderBreakdown(result) {
  const el = $('breakdown');
  const parts = [];
  let i = 0;
  const item = (label, value, cls = '') => parts.push(`<div class="bd-item ${cls}" style="--i:${i++}"><span>${label}</span><b>${value}</b></div>`);
  const op = (sym) => parts.push(`<span class="bd-op" style="--i:${i - 0.5}">${sym}</span>`);
  item('Accuracy', Fx.format(result.base));
  if (result.speed) { op('+'); item('Speed', Fx.format(result.speed)); }
  if (result.hintCost) { op('−'); item('Hint', Fx.format(result.hintCost), 'is-neg'); }
  if (result.multiplier > 1) { op('×'); item('Streak', result.multiplier.toFixed(1)); }
  op('=');
  item('Round', `+${Fx.format(result.total)}`, 'is-total');
  el.innerHTML = parts.join('');
  el.classList.add('is-on');
  $('stage-prompt').classList.add('has-breakdown');
}

let exploring = false;
function explore(hz) {
  const g = app.game;
  if (!g || g.phase !== 'reveal') return;
  if (!exploring) {
    exploring = true;
    setAB(true, { quiet: true });
  }
  writeFrequency(hz).catch(engineError);
}

function exploreEnd() {
  const g = app.game;
  exploring = false;
  if (!g) return;
  writeFrequency(g.rounds[g.index].freq).catch(engineError);
}

async function next() {
  const g = app.game;
  if (!g || g.phase !== 'reveal') return;
  field.endExplore();
  exploring = false;
  g.phase = 'switching';
  if (g.index + 1 >= g.rounds.length) await finishGame();
  else await startRound(g.index + 1);
}

async function quitGame() {
  closeModal();
  const g = app.game;
  app.game = undefined;
  if (g) {
    try {
      await g.loading; // let a round that is still loading finish before resetting the EQ
      await L.stop(app.rig);
      await L.neutral(app.rig);
    } catch (e) {
      console.error(e);
    }
  }
  renderHome();
  show('home');
}

$('btn-play').addEventListener('click', togglePlay);
async function togglePlay() {
  if (!app.rig) return;
  try {
    if (app.rig.session.transport.playing.value === true) await L.stop(app.rig);
    else await L.play(app.rig);
  } catch (e) {
    engineError(e);
  }
}
$('ab').addEventListener('click', (e) => {
  const opt = e.target.closest('.ab-option');
  if (!opt) return;
  const on = opt.dataset.ab === 'eq';
  if ((($('ab').dataset.state === 'eq') === on)) return;
  setAB(on);
});
$('btn-hint').addEventListener('click', useHint);
// After a mouse click on the deck, give the keyboard back to the field so Enter locks in
// instead of pressing the clicked button again.
document.querySelector('.deck').addEventListener('click', (e) => {
  if (e.detail > 0 && app.game?.phase === 'listen') field.root.focus({ preventScroll: true });
});
$('btn-lock').addEventListener('click', () => (app.game?.phase === 'reveal' ? next() : lockIn()));
$('btn-quit').addEventListener('click', () => {
  const phase = app.game?.phase;
  if (phase !== 'listen' && phase !== 'reveal' && phase !== 'loading') return;
  $('quit-text').textContent = app.game?.daily ? 'Your score so far counts as today’s result.' : 'Your score for this game won’t be saved.';
  if (app.game?.daily) {
    $('btn-quit-confirm').onclick = async () => {
      const g = app.game;
      $('btn-quit-confirm').onclick = null;
      if (!g) return;
      app.profile = G.recordGame(app.profile, 'daily', g.total, g.daily, g.results.map((r) => r.accuracy));
      await save('profile');
      quitGame();
    };
  } else {
    $('btn-quit-confirm').onclick = quitGame;
  }
  openModal('dialog-quit');
});

// Results ---------------------------------------------------------------------------------
async function finishGame() {
  const g = app.game;
  g.phase = 'done';
  try {
    await L.stop(app.rig);
    await L.neutral(app.rig);
  } catch (e) {
    console.error(e);
  }
  if (app.game !== g) return;
  const previousBest = g.daily ? undefined : app.profile.best[g.mode.id];
  app.profile = G.recordGame(app.profile, g.daily ? 'daily' : g.mode.id, g.total, g.daily, g.results.map((r) => r.accuracy));
  await save('profile');
  renderResults(g, previousBest);
  show('results');
}

function renderResults(g, previousBest) {
  const rank = G.rank(g.total, g.mode);
  g.rank = rank;
  $('medal-letter').textContent = rank.letter;
  $('results-title').textContent = rank.title;
  $('results-eyebrow').textContent = `${g.daily ? `Daily Ear #${G.dayNumber(g.daily)}` : g.mode.name} · ${g.rounds.length} rounds`;
  $('results-total').textContent = '0';
  $('results-best').hidden = !(previousBest != null && g.total > previousBest);
  const fill = $('medal-fill');
  fill.style.transition = 'none';
  fill.style.strokeDashoffset = '615.75';
  void fill.offsetWidth;
  fill.style.transition = '';

  const avg = g.results.reduce((s, r) => s + r.accuracy, 0) / g.results.length;
  const miss = g.results.reduce((s, r) => s + r.error, 0) / g.results.length;
  $('results-stats').innerHTML = `
    <div class="rstat"><span>Accuracy</span><b>${Math.round(avg * 100)}<small>%</small></b></div>
    <div class="rstat"><span>Average miss</span><b>${miss.toFixed(2)}<small>oct</small></b></div>
    <div class="rstat"><span>Best streak</span><b>${g.bestStreak}<small>${g.bestStreak === 1 ? 'round' : 'rounds'}</small></b></div>`;

  const rows = $('rounds');
  rows.replaceChildren();
  g.results.forEach((r, i) => {
    const li = document.createElement('li');
    li.className = 'round-row';
    li.style.setProperty('--i', String(i));
    const tu = G.toUnit(r.round.freq) * 100;
    const gu = G.toUnit(r.guess) * 100;
    li.innerHTML = `
      <span class="rr-n">${String(i + 1).padStart(2, '0')}</span>
      <span class="rr-song"></span>
      <span class="rr-axis" title="">
        <span class="rr-span" style="left:${Math.min(tu, gu)}%;width:${Math.abs(tu - gu)}%"></span>
        <span class="rr-dot is-truth${r.round.gainDb < 0 ? ' is-cut' : ''}" style="left:${tu}%"></span>
        <span class="rr-dot is-guess${Math.abs(tu - gu) < 1 ? ' is-hit' : ''}" style="left:${gu}%"></span>
      </span>
      <span class="rr-grade" data-grade="${r.grade.id}">${r.grade.label}</span>
      <span class="rr-pts">${Fx.format(r.total)}</span>`;
    li.querySelector('.rr-song').textContent = `${songById(r.round.songId).title}`;
    li.querySelector('.rr-axis').title = `Answer ${G.formatHz(r.round.freq)}, you said ${G.formatHz(r.guess)}`;
    rows.append(li);
  });

  $('btn-again').hidden = !!g.daily;
  setTimeout(async () => {
    fill.style.strokeDashoffset = String(615.75 * (1 - Math.min(1, g.total / G.maxScore(g.mode))));
    await Fx.wait(500);
    await Fx.countUp($('results-total'), 0, g.total, { ms: 1600, onStep: () => sfx.count() });
    sfx.fanfare();
    if (rank.letter === 'S' || rank.letter === 'A') {
      const m = $('medal').getBoundingClientRect();
      sparks.burst(m.left + m.width / 2, m.top + m.height / 2, { count: rank.letter === 'S' ? 220 : 120, power: 1.4 });
    }
  }, 450);
}

$('btn-again').addEventListener('click', () => app.game && startGame(app.game.modeId));
$('btn-home').addEventListener('click', () => {
  app.game = undefined;
  renderHome();
  show('home');
});
$('btn-share').addEventListener('click', async () => {
  const g = app.game;
  const text = G.shareText({ mode: g.mode, total: g.total, results: g.results, day: g.daily });
  toast((await Share.copy(text)) ? 'Result copied. Paste it anywhere.' : 'Couldn’t reach the clipboard.');
});
$('btn-card').addEventListener('click', async () => {
  const g = app.game;
  const blob = await Share.card({ mode: g.mode, total: g.total, rank: g.rank, results: g.results, rounds: g.rounds, day: g.daily });
  Share.download(blob, `golden-ears-${g.daily ?? g.mode.id}.png`);
  toast('Card saved.');
});

// Keys ------------------------------------------------------------------------------------
document.addEventListener('keydown', (e) => {
  // A game has no undo: keep LUNA's own shortcuts off the game's session.
  if ((e.metaKey || e.ctrlKey) && ['z', 'Z', 'y', 's'].includes(e.key)) {
    e.preventDefault();
    return;
  }
  if (e.key === 'Escape') {
    if (openDialog) closeModal();
    else if (app.screen === 'game') $('btn-quit').click();
    e.preventDefault();
    return;
  }
  if (openDialog) return;
  if (app.screen === 'boot' && e.key === 'Enter' && !$('boot-enter').hidden && document.activeElement !== $('boot-enter')) {
    $('boot-enter').click();
    return;
  }
  if (app.screen !== 'game' || !app.game || e.metaKey || e.ctrlKey || e.altKey) return;
  const onButton = document.activeElement?.tagName === 'BUTTON';
  if (e.key === ' ') {
    e.preventDefault();
    togglePlay();
  } else if (e.key === 'b' || e.key === 'B') {
    e.preventDefault();
    setAB($('ab').dataset.state !== 'eq');
  } else if (e.key === 'h' || e.key === 'H') {
    e.preventDefault();
    useHint();
  } else if (e.key === 'Enter' && !onButton) {
    e.preventDefault();
    if (!e.repeat) $('btn-lock').click(); // a held Enter must not skip reveals
  }
});

// Keep the loop of LUNA's undo history out of the game: no Luna.bindShortcuts here on purpose.
document.addEventListener('visibilitychange', () => {
  if (document.hidden && app.rig && app.screen !== 'game') L.stop(app.rig).catch(() => {});
});

boot();
