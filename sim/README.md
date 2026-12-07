# sim/: the robot labs behind /test5/, /test6/ and /test7/

Everything here builds files that the site serves from `test6/assets/` and
`test6/vendor/` (and, for the older version, `test5/`). Nothing in this folder
is served, and the site never runs it.
The arm motions are **illustrative**. They are scripted pick-and-place and
hand-over tasks simulated in MuJoCo to show the kind of work the site
describes. They are not research results and are not from any of Rishabh's
experiments. The one exception is clearly labelled: `test6`'s AFTER stop
replays a recorded episode from the AFTER project's own pilot data.

| File | What it does | Writes |
| --- | --- | --- |
| `panda.py` | Loads the Franka Panda from MuJoCo Menagerie, adds a TCP site and gravity compensation, and provides damped least-squares IK and minimum-jerk paths. | (library) |
| `record.py` | Defines the scenes (`solo`, `relay`, `recover`, `handover`), runs them at 600 Hz, and records joint angles, object poses and planned paths at 30 fps. | `<site>/assets/sim/*.json` |
| `export_robot.py` | Merges and simplifies the Menagerie meshes per link, bakes the Panda's colours into the palette, and writes the kinematic tree. | `sim/out/panda-raw.glb`, `<site>/assets/robot/panda.json` |
| `xray.py` | test6's look: turns the Panda links and the FTC robots' CAD into edges, scan rings and surface dots (16-bit, shuffled so the browser can thin them evenly), and crops the AFTER episode to its path. | `test6/assets/xray/*`, `test6/assets/sim/after-ruins.json` |
| `web/dump-cad.mjs` | Decodes a Draco/instanced CAD `.glb` into plain triangles for `xray.py`. | `sim/out/<robot>.json/.bin` |
| `web/build-three.mjs` | Bundles only the three.js parts that `<site>/js` imports. | `<site>/vendor/three.js` |
| `web/render-posters.mjs` | Renders the still frames shown when WebGL is unavailable (test6) or before the lab loads (test5). | `<site>/assets/poster/*.webp` |

`<site>` is `test6` unless you set `SITE=test5` (or pass `test5` to the node
scripts). `.venv/`, `.cache/` and `out/` are local and git-ignored.

## Setup (once)

```bash
cd sim && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt && git clone --depth 1 --filter=blob:none --sparse https://github.com/google-deepmind/mujoco_menagerie.git .cache/menagerie && git -C .cache/menagerie sparse-checkout set franka_emika_panda && npm install --prefix .cache/node @gltf-transform/cli@4.5.1 esbuild@0.28.2 three@0.181.2 && cd ..
```

`/test7/` (the cinematic deck) serves copies of test6's `assets/xray/` and
`assets/sim/` files plus test5's `assets/robot/panda.glb`; to refresh them,
rebuild as below and copy the outputs into `test7/assets/`, then run
`node sim/web/build-three.mjs test7`. It has no poster.

## Rebuild test6

Run from the repo root. Each step only needs to run when its inputs change.

```bash
sim/.venv/bin/python sim/record.py && sim/.venv/bin/python sim/export_robot.py && node sim/web/dump-cad.mjs test6/projects/cupid/cupid-final.glb sim/out/cupid && node sim/web/dump-cad.mjs test6/projects/purple-emperor/purple-emperor.glb sim/out/purple-emperor && sim/.venv/bin/python sim/xray.py && node sim/web/build-three.mjs test6
```

- `record.py handover` (or any scene name) re-records one scene. A scene's
  `notes` and `events` fields say what happens in it. The `recover` scene's
  slip is scripted: the grasp is released partway through a move, and the
  arm then reads where the block landed from the simulator state.
- `xray.py panda` (or `cupid`, `purple-emperor`, `after`) rebuilds one model.
  The CAD comes from the teams' own exports already on the project pages.
- After changing anything the lab draws, start `python3 -m http.server 8765`
  and run `node sim/web/render-posters.mjs test6` so the fallback poster
  matches the live scene.
- Once the site is live, bump `VERSION` in `test6/js/world/world.js` after
  changing anything in `test6/assets/`, so browsers fetch the new files.

## Rebuild test5

test5 uses solid meshes instead of x-rays:

```bash
SITE=test5 sim/.venv/bin/python sim/record.py solo relay recover && SITE=test5 sim/.venv/bin/python sim/export_robot.py && sim/.cache/node/node_modules/.bin/gltf-transform meshopt sim/out/panda-raw.glb sim/out/panda.glb --level medium && cp sim/out/panda.glb test5/assets/robot/panda.glb && node sim/web/build-three.mjs test5 && node sim/web/render-posters.mjs test5
```

## Licences

- Franka Emika Panda model: MuJoCo Menagerie, Apache-2.0. The licence and a
  note on the changes are in `test6/assets/robot/` (and `test5/assets/robot/`).
- three.js: MIT, `test6/vendor/three-LICENSE.txt`.
- Geist and Geist Mono: SIL OFL 1.1, `test6/fonts/OFL.txt`.
- Cupid and Purple Emperor CAD: the teams' own models, as on their project
  pages.
