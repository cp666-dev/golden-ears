// Engine logic against Luna.MockEngine: no LUNA needed.
import { describe, expect, it } from 'vitest';
import { Luna } from '@uaudio/luna-builder-sdk';

globalThis.Luna = Luna; // logic.js is a classic script that reads the Luna global
await import('../logic.js');
const logic = globalThis.AddOnLogic;

const SONGS = [
  { id: 'one', title: 'One', file: 'audio/one.wav' },
  { id: 'two', title: 'Two', file: 'audio/two.wav' },
];
const wav = (name) => new File([new Uint8Array(64)], name);

/**
 * The mock's plugins carry two controls; give the EQ the ones the game drives, as LUNA's has.
 * `prefix` is '' for the standalone LUNA Channel EQ and 'eq_' for the module inside LUNA Channel, which also gets the
 * channel's slot controls.
 */
function addEqControls(engine, slotPath, prefix = '') {
  const base = `${slotPath}/controls`;
  const template = Object.fromEntries(engine.propertyNames(`${base}/input`).map((n) => [n, engine.value(`${base}/input`, n)]));
  const ids = ['output', 'power'];
  for (let b = 1; b <= 8; b++) for (const part of ['on', 'type', 'freq', 'gain', 'q']) ids.push(`${prefix}b${b}_${part}`);
  for (const id of ids) {
    const isSwitch = id.endsWith('_on') || id === 'power';
    engine.addNode(`${base}/${id}`, {
      properties: { ...template, uid: `ctl_${id}`, name: id, real_value: isSwitch ? id === `${prefix}b1_on` : 0, ...(isSwitch ? { control_type: 'switch', discrete: true, num_steps: 2 } : {}) },
    });
  }
  if (prefix) {
    const modules = ['Empty', 'Gate', 'Equalizer', 'Compressor', 'De-Esser', 'Enhancer', 'Reverb'];
    engine.addNode(`${base}/slot_1`, { properties: { ...template, uid: 'ctl_slot_1', name: 'Slot 1', real_value: 0, normalized_value: 0, string_value: 'Empty', discrete: true, num_steps: modules.length, string_values: modules } });
    engine.addNode(`${base}/slot_1_power`, { properties: { ...template, uid: 'ctl_slot_1_power', name: 'Slot 1 Power', control_type: 'switch', discrete: true, num_steps: 2, real_value: false } });
  }
}

const CHANNEL_ID = 'uaudio_luna_channel';

/** A mock LUNA with the standalone LUNA Channel EQ (the web), or with only LUNA Channel (the desktop). */
async function connected({ withRig = true, desktop = false } = {}) {
  const engine = new Luna.MockEngine();
  engine.addSession('abc', { name: 'Demo', tracks: [] });
  const eqId = desktop ? CHANNEL_ID : logic.EQ_ID;
  engine.addPlugin(eqId, { name: desktop ? 'LUNA Channel' : 'LUNA Channel EQ' });
  await engine.settled();
  const luna = await Luna.connect({ port_: engine.port() });
  await luna.plugins.load();
  const session = await luna.session();
  if (withRig) {
    await session.master.loadStrip();
    const slot = await session.master.insert(eqId);
    addEqControls(engine, slot.path, desktop ? 'eq_' : '');
    await engine.settled();
    await slot.controls.reload?.();
    await slot.controls.load();
  }
  return { engine, luna, session };
}

async function rigged(options = {}) {
  const ctx = await connected(options);
  const loads = [];
  const rig = await logic.buildRig(ctx.session, SONGS, async (song) => {
    loads.push(song.id);
    return wav(`${song.id}.wav`);
  }, undefined, ctx.luna.plugins);
  await ctx.engine.settled();
  return { ...ctx, rig, loads };
}

const ctl = (rig, id) => rig.slot.params.find((p) => p.id === `${rig.eq.prefix}${id}`);
const plain = (rig, id) => rig.slot.params.find((p) => p.id === id);

describe('own session', () => {
  it('makes the game a session of its own once, then reopens it', async () => {
    const engine = new Luna.MockEngine();
    engine.addSession('abc', { name: 'Someone else', tracks: ['Vocal'] });
    await engine.settled();
    const luna = await Luna.connect({ port_: engine.port() });
    const first = await logic.ownSession(luna);
    expect(first.name.value).toBe(logic.SESSION_NAME);
    expect(first.sessionPackageUid.value).toBe(logic.OWN_SESSION);
    const rows = (await luna.workspace.query()).filter((r) => r.uid === logic.OWN_SESSION);
    expect(rows).toHaveLength(1);
    const again = await logic.ownSession(luna);
    expect(again.id).toBe(first.id);
    expect((await luna.workspace.query()).filter((r) => r.uid === logic.OWN_SESSION)).toHaveLength(1);
  });
});

describe('rig', () => {
  it('gives every song a named track with one clip, and loads each file once', async () => {
    const { session, rig, loads } = await rigged();
    expect(loads).toEqual(['one', 'two']);
    expect(session.visibleTracks.map((t) => t.name.value)).toEqual([`${logic.TRACK_PREFIX}One`, `${logic.TRACK_PREFIX}Two`]);
    for (const track of rig.tracks.values()) {
      const pl = session.playlistFor(track);
      await pl.clips.load();
      expect(pl.clips.items).toHaveLength(1);
    }
    expect(rig.lengths.get('one')).toBeGreaterThan(0);
  });

  it('reuses what is already there on the next run', async () => {
    const { session, engine } = await rigged();
    const loads = [];
    const rig = await logic.buildRig(session, SONGS, async (song) => {
      loads.push(song.id);
      return wav(`${song.id}.wav`);
    });
    await engine.settled();
    expect(loads).toEqual([]);
    expect(session.visibleTracks).toHaveLength(2);
    expect(session.master.loadedEffects.filter((e) => e.pluginId.value === logic.EQ_ID)).toHaveLength(1);
    expect(rig.tracks.size).toBe(2);
  });

  it('picks the standalone LUNA Channel EQ on the web and LUNA Channel on the desktop', async () => {
    const web = await connected({ withRig: false });
    expect(logic.pickEq(web.luna.plugins).id).toBe(logic.EQ_ID);
    const desk = await connected({ withRig: false, desktop: true });
    expect(logic.pickEq(desk.luna.plugins).id).toBe(CHANNEL_ID);
    expect(logic.pickEq(undefined).id).toBe(logic.EQ_ID);
  });

  it('on the desktop, loads the Equalizer into LUNA Channel’s first slot and drives its eq_ bands', async () => {
    const { rig, session, engine } = await rigged({ desktop: true });
    expect(rig.eq.id).toBe(CHANNEL_ID);
    expect(session.master.loadedEffects.map((e) => e.pluginId.value)).toEqual([CHANNEL_ID]);
    // The mock doesn't turn a normalized step back into its label; check the step itself.
    expect(plain(rig, 'slot_1').normalized.value).toBeCloseTo(2 / 6);
    expect(plain(rig, 'slot_1_power').on).toBe(true);
    await logic.setChallenge(rig, { freq: 1250, gainDb: 9, q: 2 });
    await engine.settled();
    expect(plain(rig, 'eq_b4_freq').real.value).toBe(1250);
    expect(plain(rig, 'eq_b4_on').on).toBe(true);
    expect(plain(rig, 'eq_b1_on').on).toBe(false);
  });

  it('leaves only band 4 on, flat, with the EQ in circuit', async () => {
    const { rig } = await rigged();
    expect(ctl(rig, 'b1_on').on).toBe(false);
    expect(ctl(rig, 'b4_on').on).toBe(true);
    expect(ctl(rig, 'b4_gain').real.value).toBe(0);
    expect(rig.audible).toBe(true);
  });

  it('works out clip length from the file at the session tempo', () => {
    expect(logic.ticksForSeconds(2)).toBe(4 * Luna.TICKS_PER_BEAT);
  });
});

describe('where to run', () => {
  const at = (href) => {
    const u = new URL(href);
    return { protocol: u.protocol, hostname: u.hostname, search: u.search };
  };

  it('boots the web engine when hosted as a site', () => {
    expect(logic.engineChoice(at('https://universe-sites.stage.uaudio.com/sites/com.cp.golden_ears/index.html'))).toEqual({ engine: 'wasm' });
  });

  it('leaves LUNA, localhost, explicit engines and ejected builds to Luna.connect', () => {
    expect(logic.engineChoice(at('ua-content://com.cp.golden_ears/index.html?port=4718&target=app'))).toBeNull();
    expect(logic.engineChoice(at('https://example.com/index.html?port=4718'))).toBeNull();
    expect(logic.engineChoice(at('http://localhost:8790/index.html'))).toBeNull();
    expect(logic.engineChoice(at('http://127.0.0.1:8820/index.html'))).toBeNull();
    expect(logic.engineChoice(at('https://example.com/index.html?engine=mock'))).toBeNull();
    expect(logic.engineChoice(at('https://universe-sites.stage.uaudio.com/x/index.html'), { hasEngineMeta: true })).toBeNull();
    expect(logic.engineChoice(at('http://example.com/index.html'))).toBeNull();
  });

  it('takes the latest engine the host names, and falls back to the tested one', async () => {
    expect(await logic.latestEngineUrl(async () => ({ schema: 1, latest: { 1: '1_0_0_17' } }))).toBe('/apps/luna/wasm/1_0_0_17/');
    const fallback = `/apps/luna/wasm/${logic.WASM_FALLBACK}/`;
    expect(await logic.latestEngineUrl(async () => { throw new Error('403'); })).toBe(fallback);
    expect(await logic.latestEngineUrl(async () => ({ latest: { 2: '2_0_0_1' } }))).toBe(fallback);
    expect(await logic.latestEngineUrl(async () => ({ latest: { 1: '../../evil' } }))).toBe(fallback);
  });
});

describe('Spark offer', () => {
  it('opens the Spark Monthly cart through the partner link, tagged with this Add On', () => {
    expect(logic.offerLink()).toMatchObject({
      impact: true,
      url: 'https://universalaudio.pxf.io/c/6580323/3133407/39245?u=https%3A%2F%2Fwww.uaudio.com%2Fcart%3Fitem%3D39735974068313&subId1=com.cp.golden_ears',
    });
    expect(logic.offerLink(logic.SPARK.CART_URL)).toMatchObject({ url: logic.SPARK.CART_URL, impact: false });
    expect(logic.offerLink('https://uaudio.pxf.io/abc').url).toBe('https://uaudio.pxf.io/abc?subId1=com.cp.golden_ears');
    expect(logic.offerLink('http://example.com').error).toMatch(/https/);
  });

  it('opens the link in a new tab when there is no LUNA window to do it', async () => {
    const opened = [];
    globalThis.open = (url, target) => opened.push([url, target]);
    await logic.openOffer(undefined, 'https://example.com/x');
    expect(opened).toEqual([['https://example.com/x', '_blank']]);
    delete globalThis.open;
  });

  it('asks LUNA to open the link when it has a window', async () => {
    const { luna, engine } = await connected({ withRig: false });
    await logic.openOffer(luna, 'https://example.com/x');
    await engine.settled();
    expect(engine.requests.some((r) => r.path.startsWith('/gui') && JSON.stringify(r).includes('https://example.com/x'))).toBe(true);
  });
});

describe('rounds', () => {
  it('hides the move in band 4 as one undo step, level-matching boosts', async () => {
    const { rig, engine } = await rigged();
    const before = engine.transactions.length;
    await logic.setChallenge(rig, { freq: 2500, gainDb: 9, q: 2 });
    await engine.settled();
    expect(ctl(rig, 'b4_freq').real.value).toBe(2500);
    expect(ctl(rig, 'b4_gain').real.value).toBe(9);
    expect(ctl(rig, 'b4_q').real.value).toBe(2);
    expect(plain(rig, 'output').real.value).toBeCloseTo(-9 * logic.LEVEL_MATCH);
    expect(engine.transactions.slice(before)).toEqual(['begin', 'commit']);
    await logic.setChallenge(rig, { freq: 300, gainDb: -6, q: 2.5 });
    await engine.settled();
    expect(plain(rig, 'output').real.value).toBe(0);
  });

  it('switches between flat and EQ by bypassing the plugin', async () => {
    const { rig, engine } = await rigged();
    await logic.setAudible(rig, false);
    await engine.settled();
    expect(rig.audible).toBe(false);
    expect(engine.requests.some((r) => r.path.startsWith(rig.slot.path) && /bypass/.test(r.path))).toBe(true);
  });

  it('plays one song at a time and loops its length', async () => {
    const { rig, session, engine } = await rigged();
    await logic.selectSong(rig, 'two');
    await engine.settled();
    expect(rig.tracks.get('one').mute.on).toBe(true);
    expect(rig.tracks.get('two').mute.on).toBe(false);
    expect(session.transport.looping.value).toBe(true);
    await logic.play(rig);
    await engine.settled();
    expect(session.transport.playing.value).toBe(true);
    await logic.stop(rig);
    await engine.settled();
    expect(session.transport.playing.value).toBe(false);
    await expect(logic.selectSong(rig, 'nope')).rejects.toThrow();
  });

  it('still writes the last value after a write fails, then reports the failure', async () => {
    const seen = [];
    const push = logic.latestOnly(async (v) => {
      seen.push(v);
      if (v === 'flat') throw new Error('unavailable');
    });
    const first = push('flat');
    push('eq');
    await expect(first).resolves.toBeUndefined();
    expect(seen).toEqual(['flat', 'eq']);
    const failing = push('flat');
    await expect(failing).rejects.toThrow('unavailable');
    await push.settled();
  });

  it('keeps sweeps to one write in flight and lands on the last value', async () => {
    const seen = [];
    let release;
    const push = logic.latestOnly(async (v) => {
      seen.push(v);
      if (v === 1) await new Promise((r) => (release = r));
    });
    const first = push(1);
    push(2);
    push(3);
    push(4);
    release();
    await first;
    expect(seen).toEqual([1, 4]);
  });
});
