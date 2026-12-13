# Golden Ears

An ear-training game for LUNA, dressed as a 1997 console spy game. A real mix plays through
LUNA's Qi EQ with one band pushed (or, on the hardest tier, cut). Every round starts flat; the
player flicks to EQ, points a microphone at the frequency on the scope, and fires. The reveal
draws the real EQ curve, stamps a verdict, and lets the player drag the boost anywhere to hear
it. M and Q talk them through it on the radio.

It is an `app` Add On (Add Ons > Apps in LUNA) and also a web page: `"targets": ["app", "wasm"]`,
so `eject-wasm` turns it into a site that runs LUNA's engine in Chrome with no LUNA installed.

## How it plays

| Tier | Hidden move | Guess |
|---|---|---|
| Agent | +12 dB, octave bands 63 Hz to 8 kHz | snaps to the 8 bands |
| Secret Agent | +9 dB, third-octave bands 100 Hz to 10 kHz | snaps to the 21 bands |
| 00 Agent | ±6 dB anywhere from 60 Hz to 12 kHz | continuous |
| Today's Mission | Secret Agent rules, 5 rounds, the same deal for everyone that day | one go per day |

Each round scores up to 1,000 for accuracy (halving at a per-tier error in octaves), plus a speed
bonus of up to 150 that drains from 8 s to 30 s. Close-or-better rounds in a row add 10% each, up
to ×1.5. Q Branch halves the scope twice, for 25% of the round each time. The debrief ranks the
mission from Tea Duty to Double-O Ears; Field Agent unlocks Big Head mode and Double-O Ears
unlocks the Golden Mic, both switched on in Q Branch. The Dossier keeps hearing accuracy by
frequency region across every round played.

Keys: `B` flick Flat/EQ, arrows nudge the guess (Shift for bigger steps), `Enter` fire / next
(and skip a briefing), `Q` or `H` ask Q Branch, `Space` play/pause, `Esc` abort. Undo is off
inside a mission.

## How it uses LUNA

- The game keeps a session of its own, found again by a fixed package uid (`logic.js`,
  `ownSession`). Opening it in LUNA closes the session that was open, as any app does.
- One stereo track per song, each with its loop as a clip; switching songs mutes the others and
  restarts from the top.
- A Qi EQ on the master bus. Band 4 is the hidden move; bypassing the plugin is the Flat side
  of the switch, and the EQ goes out of circuit before each round's move is set. Boosts pull
  the plugin's output down by 30% of the gain, so loudness alone doesn't give the answer away.
- The master meter drives the level meter, the scope's bars and the agent's bob.

## Files

| File | Purpose |
|---|---|
| `game.js` | The rules: dealing, scoring, hints, ranks, profile, and the mission codenames and radio lines. Pure functions. |
| `logic.js` | Everything that talks to the engine. |
| `main.js` | The screens and the flow between them: boot, HQ, missions, debrief. |
| `ui/portrait.js` | The animated vector portrait used in HQ, missions, the dossier and results. |
| `ui/poly.js` | Agent pose state and the software 3D renderer for the opening silhouette. |
| `ui/barrel.js` | The opening: dots, the microphone-grille barrel, the agent's walk and draw, the gold wash. |
| `ui/field.js` | The scope: a spectrum analyser with bands, hint shutters, the reveal curve and explore. |
| `ui/fx.js` | Square-wave interface sounds, pixel sparks, counters, the typewriter. |
| `ui/share.js` | The 1200 x 630 mission report card and the copy-to-clipboard text. |
| `audio/` | Four original loops and `songs.json`, made by `tools/render-music.mjs`. |
| `fonts/` | Michroma, Jersey 20, Jersey 10 and Special Elite, all SIL Open Font License. |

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
first visit downloads about 25 MB of engine; sessions and the player's dossier live in that
site's browser storage.
