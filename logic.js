// Golden Ears: everything that talks to LUNA's engine. No DOM, so the tests drive it against
// Luna.MockEngine. The game keeps a session of its own: one muted track per song and a
// LUNA Channel EQ on the master bus whose band 4 is the hidden move.

const AddOnLogic = (() => {
  /** Fixed package uid, so the game finds its own session again instead of making another. */
  const OWN_SESSION = '9e1f4c2ab7d84f0c8a6b3d5e7f9a1c2b';
  const SESSION_NAME = 'Golden Ears';
  const TRACK_PREFIX = 'Golden Ears · ';
  /**
   * The EQ that hides the move. The web engine has the LUNA Channel EQ as a plug-in of its own; desktop LUNA has it only
   * as LUNA Channel's Equalizer module, with the same controls under an `eq_` prefix. The
   * first one the catalog has wins.
   */
  const EQS = [
    { id: 'uaudio_qi_eq', prefix: '', module: null },
    { id: 'uaudio_luna_channel', prefix: 'eq_', module: { slot: 'slot_1', power: 'slot_1_power', name: 'Equalizer' } },
  ];
  const EQ_ID = EQS[0].id;
  const BAND = 'b4';
  const BELL = 0;
  /** Session tempo the clips are laid out at; the game's session never changes it. */
  const BPM = 120;
  /** Boosts get louder; pull the output down by part of the gain so loudness is less of a tell. */
  const LEVEL_MATCH = 0.3;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** Open the game's session, or make it on first run. */
  async function ownSession(luna) {
    await luna.sessions.ready();
    const current = luna.sessions.current();
    if (current) await current.ready();
    if (current?.sessionPackageUid.value === OWN_SESSION) return current;
    const row = (await luna.workspace.query()).find((r) => r.uid === OWN_SESSION);
    const session = row?.online
      ? await luna.sessions.openOrFocus(OWN_SESSION)
      : await luna.sessions.create({ name: SESSION_NAME, sessionPackageUid: OWN_SESSION });
    await session.ready();
    return session;
  }

  const ticksForSeconds = (seconds) => Math.round(seconds * (BPM / 60) * Luna.TICKS_PER_BEAT);

  function songTrack(session, song) {
    return session.visibleTracks.find((t) => t.name.value === TRACK_PREFIX + song.title);
  }

  /**
   * Make sure every song has its track and clip and the master has its EQ. Safe to run on a
   * session that already has some or all of it. `loadBytes(song)` resolves to a File or Blob.
   */
  /** Which EQ this engine can load: the first of EQS the catalog lists, else the standalone LUNA Channel EQ. */
  function pickEq(plugins) {
    const ids = new Set((plugins?.items ?? []).map((p) => p.id));
    return EQS.find((e) => ids.has(e.id)) ?? EQS[0];
  }

  /** Step a discrete control to the choice with this label, as LUNA Channel's slots take. */
  async function stepTo(control, label) {
    const steps = control.displayValues?.value ?? [];
    const at = steps.indexOf(label);
    if (at < 0) throw new Error(`${control.id} has no "${label}" (${steps.join(', ')})`);
    await control.normalized.set(steps.length > 1 ? at / (steps.length - 1) : 0);
  }

  async function buildRig(session, songs, loadBytes, onProgress = () => {}, plugins) {
    const tracks = new Map();
    const lengths = new Map();
    let done = 0;
    const step = (label) => onProgress(++done / (songs.length + 1), label);

    for (const song of songs) {
      let track = songTrack(session, song);
      if (!track) [track] = await session.newTrack({ name: TRACK_PREFIX + song.title, trackType: 'audio', stemFormat: 'stereo' });
      await track.loadStrip();
      const playlist = session.playlistFor(track);
      await playlist.clips.load();
      let clip = playlist.clips.items[0];
      if (!clip) {
        const bytes = await loadBytes(song);
        const source = await session.uploadFile({ bytes, name: song.file.split('/').pop() });
        clip = await session.insertClip({
          trackUid: track.id,
          sourceUid: source.id,
          startTick: 0,
          stopTick: ticksForSeconds(source.length.value / 1e9),
          sourceStopNs: source.length.value,
        });
      }
      tracks.set(song.id, track);
      lengths.set(song.id, clip.stop.value - clip.start.value);
      step(song.title);
    }

    const master = session.master;
    await master.loadStrip();
    const eq = pickEq(plugins);
    let slot = master.loadedEffects.find((e) => e.pluginId.value === eq.id);
    if (!slot) slot = await master.insert(eq.id);
    await slot.controls.load();
    const rig = { session, tracks, lengths, slot, eq, songId: undefined, audible: true };
    if (eq.module) {
      // LUNA Channel: the Equalizer module goes in the first slot, powered, and nothing else.
      const slotCtl = param(rig, eq.module.slot);
      if (slotCtl.display.value !== eq.module.name) await stepTo(slotCtl, eq.module.name);
      const power = param(rig, eq.module.power);
      if (power.on === false) await power.real.set(true);
    }
    await neutral(rig);
    step('EQ');
    return rig;
  }

  function param(rig, id) {
    const c = rig.slot.params.find((p) => p.id === id);
    if (!c) throw new Error(`${rig.eq?.id ?? EQ_ID} has no ${id} control`);
    return c;
  }

  /** A band control: `b4_freq` on the standalone LUNA Channel EQ, `eq_b4_freq` inside LUNA Channel. */
  const bandId = (rig, b, part) => `${rig.eq?.prefix ?? ''}b${b}_${part}`;
  const band = (rig, part) => param(rig, bandId(rig, 4, part));

  /** Only band 4 in use, flat, and the EQ in circuit. */
  async function neutral(rig) {
    await rig.session.transaction('Golden Ears: reset EQ', async () => {
      for (let b = 1; b <= 8; b++) {
        const on = rig.slot.params.find((p) => p.id === bandId(rig, b, 'on'));
        if (on && on.on !== (b === 4)) await on.real.set(b === 4);
      }
      await band(rig, 'type').real.set(BELL);
      await band(rig, 'gain').real.set(0);
      await param(rig, 'output').real.set(0);
    });
    await setAudible(rig, true);
  }

  /** Hide a move: band 4 at the round's frequency, gain and Q. */
  async function setChallenge(rig, { freq, gainDb, q }) {
    await rig.session.transaction('Golden Ears: new round', async () => {
      await band(rig, 'freq').real.set(freq);
      await band(rig, 'q').real.set(q);
      await band(rig, 'gain').real.set(gainDb);
      await param(rig, 'output').real.set(gainDb > 0 ? -gainDb * LEVEL_MATCH : 0);
    });
  }

  /** Move the hidden band, for exploring after the reveal. */
  async function setFrequency(rig, hz) {
    const clamped = Math.min(20000, Math.max(20, hz));
    await band(rig, 'freq').real.set(clamped);
  }

  /** The A/B switch: true plays through the EQ, false plays it flat. */
  async function setAudible(rig, on) {
    rig.audible = on;
    await rig.slot.setBypassed(!on);
  }

  /** Play one song: unmute its track, mute the rest, loop its length. */
  async function selectSong(rig, songId) {
    if (!rig.tracks.has(songId)) throw new Error(`No track for ${songId}`);
    const { session } = rig;
    await session.transaction('Golden Ears: change song', async () => {
      for (const [id, track] of rig.tracks) {
        const mute = id !== songId;
        if (track.mute.on !== mute) await track.mute.real.set(mute);
      }
    });
    const t = session.transport;
    if (rig.songId !== songId) {
      await t.setLoop(0, rig.lengths.get(songId));
      await t.looping.set(true);
      // Start the new song from the top: songs differ in length, and a playhead left past the
      // end of a shorter loop would play silence instead of wrapping.
      await t.setPlayStart(0, {});
    }
    rig.songId = songId;
  }

  async function play(rig) {
    const t = rig.session.transport;
    if (t.looping.value !== true) await t.looping.set(true);
    if (t.playing.value !== true) await t.play();
  }

  async function stop(rig) {
    if (rig.session.transport.playing.value === true) await rig.session.transport.stop();
  }

  /** 0..1 through the current loop, for the progress ring. */
  function loopPosition(rig) {
    const length = rig.lengths.get(rig.songId);
    const tick = rig.session.transport.location.value?.tick;
    if (!length || tick == null) return 0;
    return (((tick % length) + length) % length) / length;
  }

  /**
   * Coalesces rapid writes (a drag) so the engine only ever has one in flight and always ends
   * on the last value asked for.
   */
  function latestOnly(write) {
    let pending;
    let running = false;
    let idle = Promise.resolve();
    let markIdle = () => {};
    async function push(value) {
      pending = { value };
      if (running) return;
      running = true;
      idle = new Promise((r) => (markIdle = r));
      let failure;
      try {
        // Keep going after a failed write, so the engine still ends on the last value asked for.
        while (pending) {
          const { value: next } = pending;
          pending = undefined;
          try {
            await write(next);
            failure = undefined;
          } catch (e) {
            failure = e;
          }
        }
      } finally {
        running = false;
        markIdle();
      }
      if (failure) throw failure;
    }
    /** Resolves once nothing is being written. */
    push.settled = () => idle;
    return push;
  }

  // Where to run ---------------------------------------------------------------------------
  // Universe hosts the Add On's own files as a site, without the meta tags eject-wasm adds,
  // so the page decides for itself: LUNA when LUNA opened it, the page's own rules on this
  // computer, and the web engine published beside the site anywhere else.
  const WASM_ROOT = '/apps/luna/wasm/';
  /** The engine last tested with this build: used if the host can't say which is latest. */
  const WASM_FALLBACK = '1_0_0_16';

  /**
   * How to connect, from the page's address. `{ engine: 'wasm' }` means boot the web engine
   * from the host; `null` means leave it to Luna.connect() (LUNA's ?port=, ?engine=, the
   * eject's meta tags, or LUNA on localhost).
   */
  function engineChoice(loc, { hasEngineMeta = false } = {}) {
    const params = new URLSearchParams(loc.search ?? '');
    if (params.has('port') || params.has('engine') || hasEngineMeta) return null;
    const host = (loc.hostname ?? '').toLowerCase();
    if (!host || host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.local')) return null;
    if (loc.protocol !== 'https:') return null;
    return { engine: 'wasm' };
  }

  /** The newest engine 1 the host publishes, from its latest.json; the tested one if not. */
  async function latestEngineUrl(fetchJson) {
    try {
      const doc = await fetchJson(`${WASM_ROOT}latest.json`);
      const v = doc?.latest?.['1'];
      if (typeof v === 'string' && /^1_\d+_\d+_\d+$/.test(v)) return `${WASM_ROOT}${v}/`;
    } catch {
      // fall through to the tested engine
    }
    return `${WASM_ROOT}${WASM_FALLBACK}/`;
  }

  // Spark ---------------------------------------------------------------------------------
  // The "improve your ear" offer: the same flow Vocal Doctor settled on. The test partner's
  // Impact link lands on the Spark product page; the same partner ids as a deep link (`u=`)
  // land on the cart with Spark Monthly (UAD-SPARK-MONTHLY) in it and keep the attribution.
  const SPARK = {
    ADD_ON_ID: 'com.cp.golden_ears',
    CART_URL: 'https://www.uaudio.com/cart?item=39735974068313',
    PARTNER_LINK: 'https://universalaudio.pxf.io/c/6580323/3133407/39245?u=' + encodeURIComponent('https://www.uaudio.com/cart?item=39735974068313'),
  };

  /**
   * The address the offer opens: https only. An Impact link (any host but uaudio.com) gets
   * subId1 set to this Add On's id unless it has one, so Impact reports which Add On earned it.
   */
  function offerLink(link = SPARK.PARTNER_LINK, subId = SPARK.ADD_ON_ID) {
    let url;
    try {
      url = new URL(String(link ?? '').trim());
    } catch {
      return { url: null, error: 'Not a link.' };
    }
    if (url.protocol !== 'https:') return { url: null, error: 'The link must start with https://' };
    const store = url.hostname === 'uaudio.com' || url.hostname.endsWith('.uaudio.com');
    if (!store && !url.searchParams.has('subId1')) url.searchParams.set('subId1', subId);
    return { url: url.toString(), error: null, impact: !store };
  }

  /** Open the offer in the user's own browser: LUNA's openUrl on the desktop, a new tab on the web. */
  async function openOffer(luna, url) {
    const available = await Promise.resolve(luna?.gui?.available?.()).catch(() => false);
    if (available) {
      await luna.gui.openUrl(url);
      return 'luna';
    }
    globalThis.open?.(url, '_blank', 'noopener');
    return 'tab';
  }

  return {
    WASM_ROOT,
    WASM_FALLBACK,
    engineChoice,
    latestEngineUrl,
    SPARK,
    offerLink,
    openOffer,
    OWN_SESSION,
    SESSION_NAME,
    TRACK_PREFIX,
    EQ_ID,
    EQS,
    pickEq,
    BPM,
    LEVEL_MATCH,
    ticksForSeconds,
    ownSession,
    buildRig,
    neutral,
    setChallenge,
    setFrequency,
    setAudible,
    selectSong,
    play,
    stop,
    loopPosition,
    latestOnly,
    sleep,
  };
})();

globalThis.AddOnLogic = AddOnLogic;
