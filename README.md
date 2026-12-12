# Golden Ears

An ear-training game for LUNA. A real mix plays through LUNA's Qi EQ with one band pushed (or,
in the hardest mode, cut). The player flips between the flat and EQ'd mix, points at the
frequency on a log field, and locks in. The reveal draws the real EQ curve, scores the guess,
and lets the player drag the boost anywhere to hear what each frequency sounds like.

It is an `app` Add On (Add Ons > Apps in LUNA) and also a web page: `"targets": ["app", "wasm"]`,
so `eject-wasm` turns it into a site that runs LUNA's engine in Chrome with no LUNA installed.

## How it plays

| Mode | Hidden move | Guess |
|---|---|---|
| Apprentice | +12 dB, octave bands 63 Hz to 8 kHz | snaps to the 8 bands |
| Engineer | +9 dB, third-octave bands 100 Hz to 10 kHz | snaps to the 21 bands |
| Golden Ears | ±6 dB anywhere from 60 Hz to 12 kHz | continuous |
| Daily Ear | Engineer rules, 5 rounds, same deal for everyone that day | one go per day |

Each round scores up to 1,000 for accuracy (halving at a per-mode error in octaves), plus a speed
bonus of up to 150 that drains from 8 s to 30 s. Close-or-better rounds in a row add 10% each, up
to ×1.5. "Narrow it down" halves the search area twice, for 25% of the round each time. The home
screen keeps an ear profile: accuracy per frequency region across every round played.

Keys: `B` compare, arrows nudge the guess (Shift for bigger steps), `Enter` lock in / next,
`H` narrow it down, `Space` play/pause, `Esc` leave. Undo is switched off inside the game.

## How it uses LUNA

- The game keeps a session of its own, found again by a fixed package uid (`logic.js`,
  `ownSession`). Opening it in LUNA closes the session that was open, as any app does.
- One stereo track per song, each with its loop as a clip; switching songs mutes the others.
- A Qi EQ on the master bus. Band 4 is the hidden move; bypassing the plugin is the Flat side
  of the switch. Boosts pull the plugin's output down by 30% of the gain, so loudness alone
  doesn't give the answer away.
- The master meter drives the level meter and the field's moving light.

## Files

| File | Purpose |
|---|---|
| `game.js` | The rules: dealing, scoring, hints, ranks, profile. Pure functions. |
| `logic.js` | Everything that talks to the engine. |
| `main.js` | The screens and the flow between them. |
| `ui/field.js` | The frequency field: pointer, keys, bands, hint masks, reveal curve, explore. |
| `ui/fx.js` | Interface sounds (Web Audio, quiet, never while judging), sparks, counters, backdrop. |
| `ui/share.js` | The 1200 x 630 result card and the copy-to-clipboard text. |
| `audio/` | Four original loops and `songs.json`, made by `tools/render-music.mjs`. |
| `fonts/` | Inter, Instrument Serif and JetBrains Mono, all SIL Open Font License. |

## Commands

```sh
nvm use 22
npm install
npm test                                       # rules and engine logic, on Luna.MockEngine
npx ua-builder install                         # link into LUNA; open from Add Ons > Apps
npx ua-builder eject-wasm --out /tmp/golden-ears-web   # web build on the wasm engine
python3 /tmp/golden-ears-web/serve.py          # serve it with the headers the engine needs
```

The music is synthesised, not sampled. To change it, edit `tools/render-music.mjs`, then:

```sh
node tools/render-music.mjs && node tools/analyze-audio.mjs
```

The analyzer fails if a loop clips, lacks headroom for a +12 dB boost (peaks must sit near
−6 dBFS), has a gap in its spectrum (every octave from 63 Hz to 12.5 kHz must carry energy, or a
boost there would be inaudible), or clicks at the loop point.

## On the web

The web engine carries exactly the nine plug-ins this needs (Qi EQ is one). It must be served
with cross-origin isolation (the ejected `serve.py` does this) and opened in desktop Chrome. The
first visit downloads about 25 MB of engine; sessions and the player's profile live in that
site's browser storage.
