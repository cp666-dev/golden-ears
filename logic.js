// Golden Ears: everything that talks to LUNA's engine. No DOM, so the tests drive it against
// Luna.MockEngine. The game keeps a session of its own: one muted track per song and a
// Qi EQ on the master bus whose band 4 is the hidden move.

const AddOnLogic = (() => {
  /** Fixed package uid, so the game finds its own session again instead of making another. */
  const OWN_SESSION = '9e1f4c2ab7d84f0c8a6b3d5e7f9a1c2b';
  const SESSION_NAME = 'Golden Ears';
  const TRACK_PREFIX = 'Golden Ears · ';
  const EQ_ID = 'uaudio_qi_eq';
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
  async function buildRig(session, songs, loadBytes, onProgress = () => {}) {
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
    let slot = master.loadedEffects.find((e) => e.pluginId.value === EQ_ID);
    if (!slot) slot = await master.insert(EQ_ID);
    await slot.controls.load();
    const rig = { session, tracks, lengths, slot, songId: undefined, audible: true };
    await neutral(rig);
    step('EQ');
    return rig;
  }

  function param(rig, id) {
    const c = rig.slot.params.find((p) => p.id === id);
    if (!c) throw new Error(`Qi EQ has no ${id} control`);
    return c;
  }

  const band = (rig, part) => param(rig, `${BAND}_${part}`);

  /** Only band 4 in use, flat, and the EQ in circuit. */
  async function neutral(rig) {
    await rig.session.transaction('Golden Ears: reset EQ', async () => {
      for (let b = 1; b <= 8; b++) {
        const on = rig.slot.params.find((p) => p.id === `b${b}_on`);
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

  return {
    OWN_SESSION,
    SESSION_NAME,
    TRACK_PREFIX,
    EQ_ID,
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
