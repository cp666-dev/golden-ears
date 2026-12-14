// Golden Ears: the app. Boots the engine during the opening, keeps HQ, runs missions and
// the debrief. Engine work lives in logic.js, the rules in game.js, the agent in ui/portrait.js.

const G = globalThis.GoldenGame;
const L = globalThis.AddOnLogic;
const $ = (id) => document.getElementById(id);
const STORE_ID = 'com.cp.golden_ears';
const STAGE_W = 1280;
const STAGE_H = 800;

const sfx = new Fx.Sfx();
const stage = $('stage');
const sparks = new Fx.Sparks($('sparks'), stage);

const app = {
  luna: undefined,
  rig: undefined,
  songs: [],
  profile: G.emptyProfile(),
  settings: { sfx: true, seenHelp: false, cheats: {} },
  store: undefined,
  screen: 'boot',
  game: undefined,
  engineReady: false,
  titleShown: false,
};

const INTEL = [
  'Four tracks intercepted. One band in each is lying.',
  'The suspect favours bells. Q is not a fan.',
  'Blofeld has been boosting 2.5 kHz again. Even the cat has complained.',
  'Moneypenny says the office monitors are "fine". They are not.',
  'Headphones recommended. Laptop speakers are a desk job.',
  'The flat mix is your alibi. The EQ is the crime scene.',
];
const CHEAT_WORD = 'LUNA';
const CLEARANCE_ORDER = ['D', 'C', 'B', 'A', 'S'];
const CHEATS = { big_head: 'BIG HEAD', golden_mic: 'GOLDEN MIC' };

const songById = (id) => app.songs.find((s) => s.id === id);

// Stage scaling ---------------------------------------------------------------------------
function fitStage() {
  const s = Math.min(innerWidth / STAGE_W, innerHeight / STAGE_H);
  const x = Math.floor((innerWidth - STAGE_W * s) / 2);
  const y = Math.floor((innerHeight - STAGE_H * s) / 2);
  stage.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
  document.documentElement.style.setProperty('--stage-scale', String(s));
}
addEventListener('resize', fitStage);
fitStage();

// Agent and the three viewports -----------------------------------------------------------
const agent = new Agent();
const views = {
  home: new Portrait($('agent-home'), 380, 470),
  game: new Portrait($('agent-game'), 300, 300),
  results: new Portrait($('agent-results'), 380, 470),
};
let agentLast = 0;
function agentLoop(now) {
  requestAnimationFrame(agentLoop);
  if (document.hidden || now - agentLast < 33) return;
  const dt = Math.min(0.1, (now - agentLast) / 1000);
  agentLast = now;
  agent.update(dt);
  const view = views[app.screen];
  if (!view) return;
  view.render(agent);
}
requestAnimationFrame(agentLoop);

function applyCheats() {
  const on = app.settings.cheats ?? {};
  agent.cheats.bigHead = !!on.big_head && !!app.profile.cheats?.big_head;
  agent.cheats.goldenMic = !!on.golden_mic && !!app.profile.cheats?.golden_mic;
}

// Screens -----------------------------------------------------------------------------------
function show(name) {
  if (app.screen === name) return;
  const from = $(`screen-${app.screen}`);
  const to = $(`screen-${name}`);
  from.classList.remove('is-active');
  setTimeout(() => (from.hidden = true), 240);
  to.hidden = false;
  void to.offsetWidth;
  to.classList.add('is-active');
  app.screen = name;
  document.body.dataset.screen = name;
}

let toastTimer;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-on'), 2200);
}

// Folders (dialogs) -----------------------------------------------------------------------
let openDialog;
let dialogReturn;
function openModal(id) {
  const layer = $(id);
  dialogReturn = document.activeElement;
  layer.hidden = false;
  openDialog = layer;
  sfx.select();
  layer.querySelector('.key, .toggle, button')?.focus({ focusVisible: false });
}
function closeModal() {
  if (!openDialog) return;
  helpType?.cancel();
  openDialog.hidden = true;
  openDialog = undefined;
  sfx.back();
  const back = dialogReturn?.isConnected && dialogReturn.getClientRects().length ? dialogReturn : undefined;
  if (back) back.focus({ focusVisible: false });
  const deferred = app.game?.deferred;
  if (deferred) {
    app.game.deferred = undefined;
    deferred();
  }
}
for (const layer of document.querySelectorAll('.folder-layer')) {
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

// Saved state ------------------------------------------------------------------------------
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
  app.profile.cheats ??= {};
  app.profile.clearance ??= 'D';
  app.settings.cheats ??= {};
  sfx.enabled = app.settings.sfx !== false;
  applyCheats();
}

let memcardTimer;
async function save(key) {
  const value = key === 'profile' ? app.profile : app.settings;
  const card = $('memcard');
  card.classList.add('is-on', 'is-busy');
  $('memcard-text').textContent = 'SAVING DOSSIER';
  try {
    if (app.store) await app.store.set(key, value);
    else localStorage.setItem(`${STORE_ID}.${key}`, JSON.stringify(value));
    $('memcard-text').textContent = 'DOSSIER SAVED';
  } catch (e) {
    console.warn('Golden Ears: could not save', key, e);
    $('memcard-text').textContent = 'SAVE FAILED';
  }
  card.classList.remove('is-busy');
  clearTimeout(memcardTimer);
  memcardTimer = setTimeout(() => card.classList.remove('is-on'), 1400);
}

// Boot: the barrel plays while the engine loads --------------------------------------------
const barrel = new Barrel.Sequence($('barrel'));
barrel.onTitle = () => {
  app.titleShown = true;
  $('boot-presents').hidden = true;
  // The gold wash fades to black and the title cuts in, as the console versions did.
  $('barrel').classList.add('is-gone');
  $('boot-title').hidden = false;
  maybePressStart();
};
function barrelLoop(now) {
  if (app.screen !== 'boot' || barrel.done) return;
  requestAnimationFrame(barrelLoop);
  barrel.frame(now);
}
requestAnimationFrame(barrelLoop);
$('barrel').addEventListener('click', () => barrel.finish());

function bootStatus(text, progress) {
  $('boot-status').textContent = text;
  if (progress != null) {
    $('boot-fill').style.width = `${Math.round(progress * 100)}%`;
    $('boot-load').setAttribute('aria-valuenow', String(Math.round(progress * 100)));
  }
}

function maybePressStart() {
  if (!app.engineReady || !app.titleShown) return;
  $('boot-load').hidden = true;
  $('press-start').hidden = false;
  $('boot-licence').hidden = false;
  $('press-start').focus({ focusVisible: false });
}

async function connect() {
  // Hosted on Universe the page has no eject meta tags: boot the web engine published beside it.
  const choice = L.engineChoice(location, { hasEngineMeta: !!document.querySelector('meta[name="luna-engine"]') });
  if (choice) {
    bootStatus('STARTING THE WEB ENGINE', 0.02);
    const engineUrl = await L.latestEngineUrl(async (url) => {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`${url}: ${res.status}`);
      return res.json();
    });
    return Luna.connect({ engine: 'wasm', engineUrl });
  }
  for (let attempt = 0; ; attempt++) {
    try {
      return await Luna.connect();
    } catch (e) {
      if (!(e instanceof Luna.NotRunning)) throw e;
      bootStatus(attempt ? 'WAITING FOR LUNA' : 'LOOKING FOR LUNA', 0.02);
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
  $('boot-error').hidden = true;
  try {
    bootStatus('LOADING THE LUNA ENGINE', 0.02);
    app.luna = await connect();
    bootStatus('READING THE INTERCEPTS', 0.12);
    const res = await fetch('audio/songs.json');
    if (!res.ok) throw new Error('The intercepts are missing from this build.');
    app.songs = (await res.json()).map((s) => ({ ...s, file: s.file.includes('/') ? s.file : `audio/${s.file}` }));
    bootStatus('OPENING THE SAFE HOUSE', 0.2);
    const session = await L.ownSession(app.luna);
    await app.luna.plugins.load();
    app.rig = await L.buildRig(session, app.songs, loadBytes, (p, label) => {
      bootStatus(label === 'EQ' ? 'ARMING THE EQ' : `LOADING ${label.toUpperCase()}`, 0.2 + p * 0.75);
    }, app.luna.plugins);
    await loadSaved();
    wireEngine();
    bootStatus('READY', 1);
    app.engineReady = true;
    maybePressStart();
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
  $('press-start').hidden = true;
  $('boot-load').hidden = true;
  barrel.finish();
  if (app.screen !== 'boot') show('boot');
}

$('boot-retry').addEventListener('click', () => location.reload());
$('press-start').addEventListener('click', () => {
  sfx.unlock();
  sfx.select();
  agent.setMood('listen');
  renderHome();
  show('home');
  if (!app.settings.seenHelp) {
    setTimeout(showHelp, 500);
    app.settings.seenHelp = true;
    save('settings');
  }
});

// Engine follow: meters and the playhead ----------------------------------------------------
const meterBars = [...document.querySelectorAll('.np-meter i')];
function wireEngine() {
  const { session } = app.rig;
  const master = session.master;
  let level = 0;
  master.meter.onChange(() => {
    level = master.meter.max ?? 0;
  });
  let shown = 0;
  const fill = $('meter-fill');
  const tick = () => {
    requestAnimationFrame(tick);
    const playing = session.transport.playing.value === true;
    const target = playing ? level : 0;
    if (!playing && shown < 0.001) return;
    shown += (target - shown) * (target > shown ? 0.6 : 0.15);
    // A console meter: eight steps, not a smooth bar.
    const stepped = Math.round(shown * 8) / 8;
    fill.style.transform = `scaleX(${stepped})`;
    meterBars.forEach((bar, i) => {
      const jitter = 0.55 + 0.45 * Math.sin(performance.now() / (90 + i * 37) + i * 1.7);
      bar.style.transform = `scaleY(${(Math.round(Math.max(0.1, Math.min(1, shown * jitter * 1.4)) * 6) / 6).toFixed(3)})`;
    });
    field.setLevel(shown);
    agent.setLevel(shown);
  };
  requestAnimationFrame(tick);

  const t = session.transport;
  const paintPlaying = () => {
    const playing = t.playing.value === true;
    $('play-icon').innerHTML = playing ? '<path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"/>' : '<path d="M8 5l11 7-11 7z" fill="currentColor"/>';
    $('btn-play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
    $('screen-game').classList.toggle('is-playing', playing);
  };
  t.playing.onChange(paintPlaying);
  paintPlaying();

  app.luna.sessions.onChange(() => {
    const current = app.luna.sessions.current();
    if (current && current.id !== session.id) showBootError(new Error('Another session was opened in LUNA. Reopen Golden Ears to keep playing.'));
  });
}

// HQ ---------------------------------------------------------------------------------------
function clearanceTitle(letter) {
  return { S: 'DOUBLE-O EARS', A: 'LICENSED TO EQ', B: 'FIELD RECORDIST', C: 'DESK MONITOR', D: 'TRAINEE' }[letter] ?? 'TRAINEE';
}

function renderModes() {
  const list = $('modes');
  list.replaceChildren();
  Object.values(G.MODES).forEach((mode, i) => {
    const best = app.profile.best[mode.id];
    const el = document.createElement('button');
    el.className = 'menu-item';
    el.dataset.aim = String(0.85 - i * 0.27);
    el.setAttribute('role', 'listitem');
    el.setAttribute('aria-label', `${mode.name}: ${mode.tagline}${best ? ` Best ${best}.` : ''}`);
    el.innerHTML = '<span class="mi-arrow" aria-hidden="true">▶</span><span class="mi-name"></span><span class="mi-meta"></span><span class="mi-best"></span>';
    el.querySelector('.mi-arrow').textContent = '▮'.repeat(i + 1);
    el.querySelector('.mi-name').textContent = mode.name.toUpperCase();
    el.querySelector('.mi-meta').textContent = mode.detail;
    el.querySelector('.mi-best').textContent = best ? Fx.format(best) : '—';
    el.title = mode.tagline;
    el.addEventListener('click', () => startGame(mode.id));
    list.append(el);
  });
}

let dailyTimer;
let dailyShown;
function renderDaily() {
  const today = G.dayKey();
  dailyShown = today;
  const played = app.profile.daily[today] != null;
  const d = new Date(`${today}T12:00:00`);
  $('daily-meta').textContent = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();
  $('daily-tag').hidden = played;
  $('btn-daily').disabled = played;
  $('daily-done').hidden = !played;
  if (played) {
    $('daily-score').textContent = Fx.format(app.profile.daily[today]);
    const bars = $('daily-bars');
    bars.replaceChildren();
    (app.profile.dailyRuns[today] ?? []).forEach((a) => {
      const bar = document.createElement('i');
      bar.style.height = `${Math.max(12, Math.round(a * 100))}%`;
      bars.append(bar);
    });
  }
  const paintNext = () => {
    const now = new Date();
    const next = new Date(now);
    next.setHours(24, 0, 0, 0);
    const mins = Math.max(0, Math.round((next - now) / 60000));
    $('daily-next').textContent = played ? `NEXT IN ${Math.floor(mins / 60)}H ${String(mins % 60).padStart(2, '0')}M` : '';
    if (G.dayKey() !== today) renderDaily();
  };
  paintNext();
  clearInterval(dailyTimer);
  dailyTimer = setInterval(paintNext, 30000);
}

let tickerTimer;
let tickerIndex = 0;
let tickerType;
function runTicker() {
  clearInterval(tickerTimer);
  const next = (force) => {
    if (!force && app.screen !== 'home') return;
    tickerType?.cancel();
    tickerType = Fx.typewriter($('hq-ticker'), INTEL[tickerIndex % INTEL.length], { cps: 60 });
    tickerIndex += 1;
  };
  next(true);
  tickerTimer = setInterval(() => next(false), 7000);
}

function renderHome() {
  const streak = G.dailyStreak(app.profile, G.dayKey());
  $('hq-streak').textContent = `MEMORY CARD SLOT 1 · ${streak} ${streak === 1 ? 'DAY' : 'DAYS'} ON DUTY`;
  $('hq-clearance').textContent = `CLEARANCE: ${clearanceTitle(app.profile.clearance)}`;
  renderDaily();
  renderModes();
  paintQBranch();
  runTicker();
  agent.setMood('listen');
}

// The agent tracks the highlighted menu item.
$('screen-home').addEventListener('mouseover', (e) => {
  const item = e.target.closest('.menu-item');
  if (!item || item.disabled) return;
  sfx.hover();
  agent.setMood('aim');
  agent.aimAt(Number(item.dataset.aim ?? 0.8));
});
$('screen-home').addEventListener('mouseout', (e) => {
  if (e.target.closest('.menu-item') && !e.relatedTarget?.closest('.menu-item')) agent.setMood('listen');
});

function paintQBranch() {
  const on = app.settings.sfx !== false;
  const btn = $('btn-sound');
  btn.setAttribute('aria-pressed', String(on));
  btn.textContent = on ? 'ON' : 'OFF';
  for (const [id, name] of Object.entries(CHEATS)) {
    const el = $(`btn-cheat-${id.replace('_', '')}`);
    const unlocked = !!app.profile.cheats?.[id];
    const active = unlocked && !!app.settings.cheats?.[id];
    el.disabled = !unlocked;
    el.setAttribute('aria-pressed', String(active));
    el.textContent = unlocked ? (active ? 'ON' : 'OFF') : 'LOCKED';
    el.title = unlocked ? name : `${name} is locked`;
  }
}

$('btn-sound').addEventListener('click', () => {
  app.settings.sfx = app.settings.sfx === false;
  sfx.enabled = app.settings.sfx;
  paintQBranch();
  sfx.toggle(true);
  save('settings');
});
for (const id of Object.keys(CHEATS)) {
  $(`btn-cheat-${id.replace('_', '')}`).addEventListener('click', () => {
    app.settings.cheats[id] = !app.settings.cheats[id];
    applyCheats();
    paintQBranch();
    sfx.toggle(!!app.settings.cheats[id]);
    save('settings');
  });
}
let helpType;
function showHelp() {
  helpType?.cancel();
  openModal('dialog-help');
  helpType = Fx.typewriter($('help-type'), 'M: We have a mole in the mix, 00. One frequency has been tampered with. Find it. Quietly.', { cps: 55, onKey: () => sfx.key() });
}
$('btn-help').addEventListener('click', showHelp);
$('btn-qbranch').addEventListener('click', () => openModal('dialog-qbranch'));

// The Spark offer: the user's own browser lands on uaudio.com with Spark Monthly in the basket.
// LUNA's open_url answers at once and says nothing about whether a browser appeared, so the
// folder offers the same link as a real anchor and as text to copy, and never claims success.
let sparkBusy = false;
async function openSparkOffer() {
  if (sparkBusy) return;
  const link = L.offerLink();
  if (link.error) {
    toast(link.error);
    return;
  }
  sparkBusy = true;
  sfx.select();
  $('spark-link').href = link.url;
  $('spark-url').textContent = link.url;
  let how = 'none';
  try {
    how = await L.openOffer(app.luna, link.url);
  } catch (e) {
    console.warn(e);
  }
  // LUNA's open_url says nothing about whether the browser took the link (a stray browser
  // instance can swallow it), so the folder keeps the link and a Copy Link key as the fallback.
  const inLuna = how === 'luna';
  $('spark-link').hidden = inLuna;
  $('spark-text').textContent = inLuna
    ? 'Your browser is opening uaudio.com with Spark Monthly in the basket. If it hasn’t appeared, copy the link and paste it in.'
    : 'uaudio.com is opening in a new tab with Spark Monthly in the basket. If your browser blocked it, use the link below.';
  openModal('dialog-spark');
  $('spark-copy').focus({ focusVisible: false });
  setTimeout(() => (sparkBusy = false), 1200);
}
$('spark-copy').addEventListener('click', async () => {
  toast((await Share.copy($('spark-link').href)) ? 'Link copied. Paste it into your browser.' : 'Couldn’t reach the clipboard.');
});
$('spark-link').addEventListener('click', () => sfx.select());
$('btn-spark').addEventListener('click', openSparkOffer);
$('btn-spark-results').addEventListener('click', openSparkOffer);
$('btn-dossier').addEventListener('click', () => {
  renderDossier();
  openModal('dialog-dossier');
});
$('btn-daily').addEventListener('click', () => startGame('daily'));
$('btn-daily-share').addEventListener('click', async () => {
  const day = dailyShown ?? G.dayKey();
  if (app.profile.daily[day] == null) return;
  const text = G.shareText({ mode: G.DAILY, total: app.profile.daily[day], results: (app.profile.dailyRuns[day] ?? []).map((accuracy) => ({ accuracy })), day });
  toast((await Share.copy(text)) ? 'Report filed to clipboard. Burn after pasting.' : 'Couldn’t reach the clipboard.');
});

const photoView = new Portrait($('agent-photo'), 96, 112);
function renderDossier() {
  const p = app.profile;
  photoView.render(agent);
  $('dossier-clearance').textContent = clearanceTitle(p.clearance);
  $('dossier-games').textContent = String(p.games);
  $('dossier-rounds').textContent = String(p.rounds);
  $('dossier-streak').textContent = String(p.bestStreak);
  const streak = G.dailyStreak(p, G.dayKey());
  $('dossier-daily').textContent = String(streak);
  const strengths = G.regionStrengths(p);
  const bars = $('profile-bars');
  bars.replaceChildren();
  for (const r of strengths) {
    const pct = r.strength == null ? null : Math.round(r.strength * 100);
    const k = Object.assign(document.createElement('span'), { className: 'ledger-k', textContent: r.name.toUpperCase() });
    const blocks = document.createElement('span');
    blocks.className = 'ledger-blocks';
    for (let i = 0; i < 10; i++) {
      const cell = document.createElement('i');
      if (pct != null && i < Math.round(pct / 10)) cell.className = 'is-on';
      blocks.append(cell);
    }
    const v = Object.assign(document.createElement('span'), { className: `ledger-v${pct == null ? ' ledger-none' : ''}`, textContent: pct == null ? 'NO DATA' : `${pct}%` });
    bars.append(k, blocks, v);
  }
  const played = strengths.filter((r) => r.strength != null);
  if (played.length >= 3) {
    const best = played.reduce((a, b) => (b.strength > a.strength ? b : a));
    const worst = played.reduce((a, b) => (b.strength < a.strength ? b : a));
    $('profile-note').textContent = `Sharpest in the ${best.name.toLowerCase()}.${worst.id !== best.id ? ` The ${worst.name.toLowerCase()} need work.` : ''}`;
  } else $('profile-note').textContent = 'Insufficient field data. Play a mission.';
  const bests = $('dossier-bests');
  bests.replaceChildren();
  for (const [name, value] of [...Object.values(G.MODES).map((m) => [m.name, p.best[m.id]]), ["Today's mission", p.best.daily]]) {
    bests.append(
      Object.assign(document.createElement('span'), { className: 'ledger-k', textContent: name.toUpperCase() }),
      Object.assign(document.createElement('span'), { className: 'ledger-fill' }),
      Object.assign(document.createElement('span'), { className: `ledger-v${value ? '' : ' ledger-none'}`, textContent: value ? Fx.format(value) : '—' }),
    );
  }
}

// Missions ---------------------------------------------------------------------------------
const field = new Field.FrequencyField({
  onGuess: (hz) => onGuess(hz),
  onHover: (hz) => {
    agent.setMood('aim');
    agent.aimAt(G.toUnit(hz));
  },
  onExplore: (hz) => explore(hz),
  onExploreEnd: () => exploreEnd(),
});
$('field').addEventListener('pointerleave', () => {
  const g = app.game;
  if (!g || g.phase !== 'listen') return;
  if (g.guess != null) agent.aimAt(G.toUnit(g.guess));
  else agent.setMood('listen');
});

const writeAudible = L.latestOnly((on) => L.setAudible(app.rig, on));
const writeFrequency = L.latestOnly((hz) => L.setFrequency(app.rig, hz));

let radioType;
function radio(from, text) {
  radioType?.cancel();
  $('radio-from').textContent = from;
  $('radio-log').hidden = true;
  $('radio-text').hidden = false;
  radioType = Fx.typewriter($('radio-text'), text, { cps: 48, onKey: () => sfx.key() });
  return radioType.done;
}

/** The mission log: a tally that appears a row at a time, like a console debrief. */
function renderLog(rows, note) {
  radioType?.cancel();
  $('radio-from').textContent = 'LOG';
  $('radio-text').hidden = true;
  const dl = $('radio-log');
  dl.replaceChildren();
  rows.forEach(([k, v], i) => {
    const total = i === rows.length - 1;
    const dt = Object.assign(document.createElement('dt'), { textContent: k, className: total ? 'is-total' : '' });
    const lead = Object.assign(document.createElement('span'), { className: 'leader' });
    const dd = Object.assign(document.createElement('dd'), { textContent: v, className: total ? 'is-total' : '' });
    for (const el of [dt, lead, dd]) el.style.setProperty('--d', `${i * 0.22}s`);
    dl.append(dt, lead, dd);
    setTimeout(() => app.screen === 'game' && sfx.tick(), i * 220);
  });
  if (note) {
    const p = Object.assign(document.createElement('p'), { className: 'log-note', textContent: note });
    p.style.setProperty('--d', `${rows.length * 0.22 + 0.3}s`);
    dl.append(p);
  }
  dl.hidden = false;
}

function startGame(modeId) {
  if (app.screen === 'game') return;
  const daily = modeId === 'daily';
  const mode = daily ? G.DAILY : G.MODES[modeId];
  const today = G.dayKey();
  if (daily && app.profile.daily[today] != null) return;
  if (daily) {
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
    hintsUsed: 0,
    guess: undefined,
    phase: 'loading',
    startedAt: 0,
    bestStreak: 0,
    timeMs: 0,
    flicked: false,
  };
  closeModal();
  field.setMode(mode);
  $('hud-rounds').textContent = String(mode.rounds).padStart(2, '0');
  $('hud-score').textContent = '0';
  paintStreak(false);
  $('pips').replaceChildren(...app.game.rounds.map(() => document.createElement('li')));
  sfx.select();
  show('game');
  startRound(0);
}

function paintStreak(bump) {
  const g = app.game;
  const mult = 1 + Math.min(0.5, 0.1 * (g?.streak ?? 0));
  const el = $('streak-value');
  el.textContent = `×${mult.toFixed(1)}`;
  el.classList.toggle('is-hot', (g?.streak ?? 0) > 0);
  if (bump) {
    el.classList.remove('bump');
    void el.offsetWidth;
    el.classList.add('bump');
  }
}

function setPrompt(main, sub) {
  if ($('prompt-main').textContent !== main) $('prompt-main').textContent = main;
  if ($('prompt-sub').textContent !== sub) $('prompt-sub').textContent = sub;
}

function paintAB(on) {
  const ab = $('ab');
  for (const btn of ab.querySelectorAll('.switch-key')) btn.setAttribute('aria-checked', String((btn.dataset.ab === 'eq') === on));
}

/** The Flat/EQ switch. Ignored while a round loads: the engine is mid-transaction then. */
function setAB(on, { quiet = false } = {}) {
  if (!app.rig || app.game?.phase === 'loading' || app.game?.phase === 'switching') return;
  paintAB(on);
  if (!quiet) sfx.toggle(on);
  const g = app.game;
  if (g && on && g.phase === 'listen' && !g.flicked) {
    g.flicked = true;
    radio('M', 'Hear it? Point the mic at it and fire.');
  }
  writeAudible(on).catch((e) => {
    engineError(e);
    paintAB(app.rig.slot.bypassed?.value === false);
  });
}

function engineError(e) {
  console.error(e);
  toast('LUNA didn’t answer that. Try again.');
}

let briefType;
function showBriefing(g, i, round, song) {
  const n = g.rounds.length;
  const verb = round.gainDb < 0 ? 'cut' : 'boost';
  $('brief-tab').textContent = g.daily ? `TODAY'S MISSION · ${i + 1}/${n}` : `MISSION ${String(i + 1).padStart(2, '0')}/${String(n).padStart(2, '0')}`;
  $('brief-track').textContent = song.title.toUpperCase();
  const stamp = $('brief-stamp');
  stamp.classList.remove('stamp-slam');
  void stamp.offsetWidth;
  stamp.classList.add('stamp-slam');
  setTimeout(() => sfx.stamp(), 520);
  const text = [
    `CODENAME: ${round.codename.toUpperCase()}`,
    `INTERCEPT: "${song.title}" (${song.genre}, ${song.bpm} BPM)`,
    '',
    'OBJECTIVES:',
    '  a) Compare the FLAT mix with the EQ.',
    `  b) Locate the ${verb} (${round.gainDb > 0 ? '+' : '−'}${Math.abs(round.gainDb)} dB).`,
    '  c) Minimise civilian casualties. The hi-hats are innocent.',
    '',
    'Memorise, then destroy. Moneypenny has the shredder.',
  ].join('\n');
  briefType?.cancel();
  const writer = Fx.typewriter($('brief-type'), text, { cps: 70, onKey: () => sfx.key() });
  // The reading interval starts after the final character. Skip works during either phase.
  const done = new Promise((resolve) => {
    let timer;
    let skipped = false;
    writer.done.then(() => {
      if (!skipped) timer = setTimeout(resolve, 3000);
    });
    briefType = {
      cancel() {
        skipped = true;
        clearTimeout(timer);
        writer.cancel();
        resolve();
      },
    };
  });
  const el = $('briefing');
  el.classList.add('is-on');
  el.setAttribute('aria-hidden', 'false');
  document.querySelector('.deck').inert = true;
  el.focus({ preventScroll: true });
  return done;
}
function hideBriefing() {
  briefType?.cancel();
  const el = $('briefing');
  el.classList.remove('is-on');
  el.setAttribute('aria-hidden', 'true');
  document.querySelector('.deck').inert = false;
}
$('briefing').addEventListener('click', () => briefType?.cancel());

async function startRound(i) {
  const g = app.game;
  const round = g.rounds[i];
  const song = songById(round.songId);
  g.index = i;
  g.hints = 0;
  g.guess = undefined;
  g.phase = 'loading';
  g.startedAt = 0;
  g.flicked = false;
  exploring = false;

  field.reset();
  field.setState('locked');
  document.querySelector('.deck').classList.remove('is-reveal');
  $('timer-fill').style.transform = 'scaleX(1)';
  $('hud-round').textContent = String(i + 1).padStart(2, '0');
  [...$('pips').children].forEach((li, n) => li.classList.toggle('is-current', n === i));
  $('np-title').textContent = song.title.toUpperCase();
  $('np-meta').textContent = `${song.genre} · ${song.bpm} BPM`.toUpperCase();
  paintLock();
  paintHint();
  paintAB(false);
  $('ab').classList.remove('is-locked');
  $('deck-hint').innerHTML = '<kbd>B</kbd> FLICK';
  $('deck-hint').classList.remove('is-explore');
  setPrompt(g.mode.cuts ? 'BOOST OR CUT?' : 'LOCATE THE BOOST', 'FLAT FIRST. THEN EQ.');
  document.querySelector('.scope-head').classList.remove('is-reveal');
  agent.setMood('listen');

  // The briefing covers the switch while the engine changes track and hides the move.
  const minCard = showBriefing(g, i, round, song);
  const current = () => app.game === g && g.index === i;
  g.loading = (async () => {
    try {
      await Promise.all([writeAudible.settled(), writeFrequency.settled()]);
      // Flat first: the EQ goes out of circuit before the move is set, so nothing leaks.
      await L.setAudible(app.rig, false);
      if (current()) await L.selectSong(app.rig, round.songId);
      if (current()) await L.setChallenge(app.rig, round);
      if (current()) await L.play(app.rig);
      return true;
    } catch (e) {
      console.error(e);
      return false;
    }
  })();
  const [ok] = await Promise.all([g.loading, minCard]);
  if (!current()) return;
  hideBriefing();
  if (!ok) {
    // The engine didn't take the round. Scoring it would be a lie: back to HQ.
    toast('LUNA didn’t take the mission. Back to HQ.');
    await quitGame();
    return;
  }
  const begin = () => {
    if (!current() || g.phase !== 'loading') return;
    g.phase = 'listen';
    field.setState('guess');
    paintHint();
    g.startedAt = performance.now();
    field.root.focus({ preventScroll: true });
    runTimer(g, i);
    radio('M', i === 0 ? 'Flat first, 00. Flick to EQ when you’re ready. Then point.' : ['Same drill, 00. Alibi first, then the crime scene.', 'Listen before you look. Looking is for drummers.', 'Take your time. Not too much. It’s taxpayers’ money.', 'The bonus clock is running, and so is the suspect.'][i % 4]);
  };
  if (openDialog) g.deferred = begin;
  else begin();
}

/** The speed bonus drains from +150 at 8 s to nothing at 30 s. */
function runTimer(g, i) {
  const fill = $('timer-fill');
  const wrap = $('field-timer');
  const label = $('timer-label');
  wrap.classList.remove('is-spent');
  const step = () => {
    if (app.game !== g || g.index !== i || g.phase !== 'listen') return;
    const elapsed = performance.now() - g.startedAt;
    const left = Math.min(1, Math.max(0, (30000 - elapsed) / 22000));
    fill.style.transform = `scaleX(${(Math.round(left * 15) / 15).toFixed(4)})`;
    const bonus = `+${Math.round(150 * left)}`;
    if (label.textContent !== bonus) label.textContent = bonus;
    if (left === 0) {
      wrap.classList.add('is-spent');
      return;
    }
    requestAnimationFrame(step);
  };
  fill.style.transform = 'scaleX(1)';
  label.textContent = '+150';
  requestAnimationFrame(step);
}

function paintLock() {
  const g = app.game;
  const btn = $('btn-lock');
  const label = $('lock-label');
  if (g.phase === 'reveal') {
    btn.disabled = false;
    label.textContent = g.index + 1 >= g.rounds.length ? 'DEBRIEF' : 'NEXT MISSION';
  } else if (g.guess == null) {
    btn.disabled = true;
    label.textContent = 'POINT AT THE SCOPE';
  } else {
    btn.disabled = false;
    label.textContent = `FIRE AT ${G.formatHz(g.guess)}`;
  }
}

function paintHint() {
  const g = app.game;
  [...$('hint-dots').children].forEach((d, n) => d.classList.toggle('is-used', n < g.hints));
  $('btn-hint').disabled = g.phase !== 'listen' || g.hints >= G.MAX_HINTS;
  $('btn-hint').title = `Q narrows the scope. Costs ${G.HINT_PENALTY * 100}% of this round.`;
}

let lastGuessSound = 0;
function onGuess(hz) {
  const g = app.game;
  if (!g || g.phase !== 'listen') return;
  const first = g.guess == null;
  g.guess = hz;
  paintLock();
  agent.setMood('aim');
  agent.aimAt(G.toUnit(hz));
  const now = performance.now();
  if (first) {
    sfx.place();
    if (!g.flicked) radio('M', 'Bold. You haven’t even heard the EQ yet.');
  } else if (now - lastGuessSound > 45) {
    sfx.tick();
    lastGuessSound = now;
  }
}

function useHint() {
  const g = app.game;
  if (!g || g.phase !== 'listen' || g.hints >= G.MAX_HINTS) return;
  g.hints += 1;
  g.hintsUsed += 1;
  const round = g.rounds[g.index];
  const win = G.hintWindow(round, g.hints, g.mode);
  field.setWindow(win);
  sfx.gadget();
  paintHint();
  setPrompt('SCANNER ON', `${G.formatHz(win[0])} TO ${G.formatHz(win[1])}`);
  radio('Q', `${G.Q_LINES[g.hints - 1] ?? G.Q_LINES[0]} Between ${G.formatHz(win[0])} and ${G.formatHz(win[1])}.`);
}

async function lockIn() {
  const g = app.game;
  if (!g || g.phase !== 'listen' || g.guess == null) return;
  g.phase = 'reveal';
  document.querySelector('.deck').classList.add('is-reveal');
  const round = g.rounds[g.index];
  const elapsedMs = g.startedAt ? performance.now() - g.startedAt : 60000;
  g.timeMs += Math.min(elapsedMs, 60000);
  const result = G.score(round, g.guess, g.mode, { hints: g.hints, elapsedMs, streak: g.streak });
  g.streak = result.streak;
  g.bestStreak = Math.max(g.bestStreak, g.streak);
  g.results.push({ ...result, round });
  const before = g.total;
  g.total += result.total;
  $('hud-score').textContent = Fx.format(g.total);
  paintStreak(false);

  sfx.fire();
  sfx.squeal();
  agent.setMood('fire');
  stage.classList.remove('is-shake');
  void stage.offsetWidth;
  stage.classList.add('is-shake');
  const cam = $('agent-game').parentElement;
  cam.classList.remove('is-flash');
  void cam.offsetWidth;
  cam.classList.add('is-flash');
  if ($('ab').querySelector('[data-ab="eq"]').getAttribute('aria-checked') !== 'true') {
    paintAB(true);
    writeAudible(true).catch(engineError);
  }
  field.reveal(round, result);
  paintLock();
  paintHint();
  $('pips').children[g.index].dataset.grade = result.grade.id;
  $('pips').children[g.index].classList.remove('is-current');
  const [line1, line2] = G.DEBRIEF[result.grade.id];
  setPrompt(`TARGET ${G.formatHz(round.freq)}`, `${round.gainDb < 0 ? 'CUT' : 'BOOST'} · YOUR CALL ${G.formatHz(result.guess)}`);
  document.querySelector('.scope-head').classList.add('is-reveal');
  app.profile = G.recordRound(app.profile, round, result);
  save('profile');

  const i = g.index;
  const still = () => app.game === g && g.index === i && g.phase === 'reveal';
  await Fx.wait(300);
  if (!still()) return;
  sfx.stamp();
  await Fx.wait(120);
  if (!still()) return;
  sfx.verdict(result.grade.id);
  agent.setMood({ golden: 'celebrate', sharp: 'celebrate', close: 'idle', warm: 'shrug', off: 'facepalm' }[result.grade.id]);
  const p = field.truthPoint();
  const burst = { golden: [140, 1.3], sharp: [70, 1.05], close: [30, 0.8] }[result.grade.id];
  if (burst) sparks.burst(p.x, p.y, { count: burst[0], power: burst[1] });

  await radio('M', `${line1} ${line2}`);
  if (!still()) return;
  await Fx.wait(250);
  if (!still()) {
    $('hud-score').textContent = Fx.format(g.total);
    return;
  }
  // The mission log: the sum, typed line by line.
  const rows = [['ACCURACY', Fx.format(result.base)]];
  if (result.speed) rows.push(['SPEED', `+${Fx.format(result.speed)}`]);
  if (result.hintCost) rows.push(['Q BRANCH', `−${Fx.format(result.hintCost)}`]);
  if (result.multiplier > 1) rows.push(['STREAK', `×${result.multiplier.toFixed(1)}`]);
  rows.push(['ROUND', `+${Fx.format(result.total)}`]);
  renderLog(rows, 'Drag the scope to hear the EQ anywhere.');
  const scoreEl = $('hud-score');
  scoreEl.classList.remove('bump');
  void scoreEl.offsetWidth;
  scoreEl.classList.add('bump');
  scoreEl.textContent = Fx.format(before);
  Fx.countUp(scoreEl, before, g.total, { ms: 800, onStep: () => sfx.count() });
  paintStreak(result.hit);
  if (still()) {
    field.startExplore();
  }
}

let exploring = false;
function explore(hz) {
  const g = app.game;
  if (!g || g.phase !== 'reveal') return;
  if (!exploring) {
    exploring = true;
    paintAB(true);
    writeAudible(true).catch(engineError);
  }
  agent.setMood('aim');
  agent.aimAt(G.toUnit(hz));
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
  const g = app.game;
  app.game = undefined;
  closeModal();
  radioType?.cancel();
  hideBriefing();
  if (g) {
    try {
      await g.loading;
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
  if (!app.rig || app.game?.phase === 'loading' || app.game?.phase === 'switching' || app.game?.phase === 'done') return;
  try {
    if (app.rig.session.transport.playing.value === true) await L.stop(app.rig);
    else await L.play(app.rig);
  } catch (e) {
    engineError(e);
  }
}
$('ab').addEventListener('click', (e) => {
  const opt = e.target.closest('.switch-key');
  if (!opt) return;
  const on = opt.dataset.ab === 'eq';
  if (opt.getAttribute('aria-checked') === 'true') return;
  setAB(on);
});
$('btn-hint').addEventListener('click', useHint);
$('btn-lock').addEventListener('click', () => (app.game?.phase === 'reveal' ? next() : lockIn()));
document.querySelector('.deck').addEventListener('click', (e) => {
  if (e.detail > 0 && app.game?.phase === 'listen') field.root.focus({ preventScroll: true });
});
$('btn-quit').addEventListener('click', () => {
  const phase = app.game?.phase;
  if (phase !== 'listen' && phase !== 'reveal' && phase !== 'loading') return;
  $('quit-text').textContent = app.game?.daily ? 'Your points so far will be filed as today’s result.' : 'The points from this mission will not be filed.';
  $('btn-quit-confirm').onclick = async () => {
    const g = app.game;
    $('btn-quit-confirm').onclick = null;
    if (!g) return;
    if (g.daily) {
      app.profile = G.recordGame(app.profile, 'daily', g.total, g.daily, g.results.map((r) => r.accuracy));
      await save('profile');
    }
    quitGame();
  };
  openModal('dialog-quit');
});

// Mission status -----------------------------------------------------------------------------
async function finishGame() {
  const g = app.game;
  g.phase = 'done';
  radioType?.cancel();
  try {
    await L.stop(app.rig);
    await L.neutral(app.rig);
  } catch (e) {
    console.error(e);
  }
  if (app.game !== g) return;
  const rank = G.rank(g.total, g.mode);
  g.rank = rank;
  const previousBest = g.daily ? undefined : app.profile.best[g.mode.id];
  app.profile = G.recordGame(app.profile, g.daily ? 'daily' : g.mode.id, g.total, g.daily, g.results.map((r) => r.accuracy));
  if (CLEARANCE_ORDER.indexOf(rank.letter) > CLEARANCE_ORDER.indexOf(app.profile.clearance)) app.profile.clearance = rank.letter;
  let newCheat;
  for (const id of rank.unlocks ?? []) {
    if (app.profile.cheats[id]) continue;
    app.profile.cheats = { ...app.profile.cheats, [id]: true };
    newCheat ??= id;
  }
  await save('profile');
  renderResults(g, previousBest, newCheat);
  show('results');
}

function renderResults(g, previousBest, newCheat) {
  const rank = g.rank;
  $('results-status').textContent = rank.status;
  $('results-title').classList.toggle('is-failed', rank.status === 'FAILED');
  $('results-title').classList.toggle('is-incomplete', rank.status === 'INCOMPLETE');
  $('results-eyebrow').textContent = `${g.daily ? `TODAY'S MISSION #${G.dayNumber(g.daily)}` : g.mode.name.toUpperCase()} · ${g.rounds.length} ROUNDS`;
  $('results-total').textContent = '0';
  $('results-rank-title').textContent = rank.title.toUpperCase();
  $('results-rank').classList.remove('is-on');
  $('results-best').hidden = !(previousBest != null && g.total > previousBest);
  $('results-cheat').hidden = !newCheat;
  if (newCheat) $('results-cheat-name').textContent = CHEATS[newCheat];
  $('results-tag').textContent = rank.status === 'FAILED' ? 'DEBRIEF · M IS NOT HAPPY' : 'DEBRIEF';
  agent.setMood({ S: 'celebrate', A: 'celebrate', B: 'idle', C: 'shrug', D: 'facepalm' }[rank.letter]);

  const avg = g.results.reduce((s, r) => s + r.accuracy, 0) / g.results.length;
  const miss = g.results.reduce((s, r) => s + r.error, 0) / g.results.length;
  const secs = Math.round(g.timeMs / 1000);
  const rows = [
    ['MISSION TIME', `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`],
    ['ACCURACY', `${Math.round(avg * 100)}%`],
    ['AVERAGE MISS', `${miss.toFixed(2)} OCT`],
    ['HINTS FROM Q', String(g.hintsUsed)],
    ['BEST STREAK', `${g.bestStreak} ${g.bestStreak === 1 ? 'ROUND' : 'ROUNDS'}`],
  ];
  const dl = $('results-stats');
  dl.replaceChildren();
  rows.forEach(([k, v], i) => {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    const lead = Object.assign(document.createElement('span'), { className: 'leader' });
    dt.textContent = k;
    dd.textContent = v;
    dt.style.setProperty('--d', `${0.12 + i * 0.12}s`);
    lead.style.setProperty('--d', `${0.15 + i * 0.12}s`);
    dd.style.setProperty('--d', `${0.18 + i * 0.12}s`);
    dl.append(dt, lead, dd);
  });
  rows.forEach((_, i) => setTimeout(() => app.screen === 'results' && sfx.tick(), 180 + i * 120));

  const list = $('rounds');
  list.replaceChildren();
  g.results.forEach((r, i) => {
    const li = document.createElement('li');
    li.className = 'round-row';
    li.style.setProperty('--d', `${0.95 + i * 0.075}s`);
    const tu = G.toUnit(r.round.freq) * 100;
    const gu = G.toUnit(r.guess) * 100;
    const miss = !r.hit ? `<span class="rr-miss" style="left:${Math.min(tu, gu)}%;width:${Math.abs(tu - gu)}%"></span>` : '';
    li.innerHTML = `<span class="rr-n">${String(i + 1).padStart(2, '0')}</span><span class="rr-axis" title="">${miss}<span class="rr-truth${r.round.gainDb < 0 ? ' is-cut' : ''}" style="left:${tu}%"></span><span class="rr-guess" style="left:${gu}%"></span></span><span class="rr-target">${G.formatHz(r.round.freq)}</span><span>${G.formatHz(r.guess)}</span><span class="rr-grade" data-grade="${r.grade.id}">${r.grade.label.toUpperCase()}</span>`;
    li.querySelector('.rr-axis').title = `${r.round.codename}: answer ${G.formatHz(r.round.freq)}, you said ${G.formatHz(r.guess)}`;
    list.append(li);
  });

  $('btn-again').hidden = !!g.daily;
  setTimeout(async () => {
    if (app.screen !== 'results') return;
    $('results-rank').classList.add('is-on');
    await Fx.countUp($('results-total'), 0, g.total, { ms: 1200, onStep: () => sfx.count() });
    if (app.screen !== 'results') return;
    if (rank.status === 'FAILED') sfx.failure();
    else sfx.fanfare();
    if (rank.letter === 'S' || rank.letter === 'A') {
      const v = $('agent-results').getBoundingClientRect();
      const s = Number(document.documentElement.style.getPropertyValue('--stage-scale')) || 1;
      const st = stage.getBoundingClientRect();
      sparks.burst((v.left + v.width / 2 - st.left) / s, (v.top + v.height * 0.3 - st.top) / s, { count: rank.letter === 'S' ? 200 : 110, power: 1.4 });
    }
  }, 180 + rows.length * 120);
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
  toast((await Share.copy(text)) ? 'Report filed to clipboard. Burn after pasting.' : 'Couldn’t reach the clipboard.');
});
$('btn-card').addEventListener('click', async () => {
  const g = app.game;
  const blob = await Share.card({ mode: g.mode, total: g.total, rank: g.rank, results: g.results, rounds: g.rounds, day: g.daily, agent: $('agent-results') });
  Share.download(blob, `golden-ears-${g.daily ?? g.mode.id}.png`);
  toast('Card saved.');
});
document.querySelectorAll('.status-actions .menu-item, .menu').forEach((el) => el.addEventListener('mouseover', (e) => e.target.closest('.menu-item') && !e.target.closest('.menu-item').disabled && app.screen !== 'home' && sfx.hover()));

// Keys ---------------------------------------------------------------------------------------
document.addEventListener('keydown', (e) => {
  // A mission has no undo: keep LUNA's own shortcuts off the game's session.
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
  if (app.screen === 'boot') {
    const onBtn = document.activeElement?.tagName === 'BUTTON' && document.activeElement !== $('press-start');
    if (!onBtn && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      if (!$('press-start').hidden) $('press-start').click();
      else barrel.finish();
    }
    return;
  }
  if (app.screen !== 'game' || !app.game || e.metaKey || e.ctrlKey || e.altKey) return;
  const onButton = document.activeElement?.tagName === 'BUTTON';
  if (app.game.phase === 'loading' || app.game.phase === 'switching') {
    e.preventDefault();
    if (e.key === 'Enter' && !e.repeat) briefType?.cancel();
    return;
  }
  if (e.key === ' ') {
    e.preventDefault();
    togglePlay();
  } else if (e.key === 'b' || e.key === 'B') {
    e.preventDefault();
    setAB($('ab').querySelector('[data-ab="eq"]').getAttribute('aria-checked') !== 'true');
  } else if (e.key === 'h' || e.key === 'H' || e.key === 'q' || e.key === 'Q') {
    e.preventDefault();
    useHint();
  } else if (e.key === 'Enter' && !onButton) {
    e.preventDefault();
    if (!e.repeat) $('btn-lock').click();
  }
});

// Type the word on the title or in HQ and Big Head is yours. Every 1997 game had one.
let typed = '';
document.addEventListener('keydown', (e) => {
  if (openDialog || (app.screen !== 'home' && app.screen !== 'boot') || e.key.length !== 1) return;
  typed = (typed + e.key.toUpperCase()).slice(-CHEAT_WORD.length);
  if (typed !== CHEAT_WORD || app.profile.cheats?.big_head) return;
  app.profile.cheats = { ...app.profile.cheats, big_head: true };
  app.settings.cheats.big_head = true;
  applyCheats();
  paintQBranch();
  save('profile');
  save('settings');
  sfx.gadget();
  toast('CHEAT ACTIVATED: BIG HEAD');
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden && app.rig && app.screen !== 'game') L.stop(app.rig).catch(() => {});
});

boot();
