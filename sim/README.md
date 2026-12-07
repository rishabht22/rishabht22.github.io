# sim/: the robot lab behind /test5/

Everything here builds files that the site serves from `test5/assets/` and
`test5/vendor/`. Nothing in this folder is served, and the site never runs it.
The motions are **illustrative**. They are scripted pick-and-place tasks
simulated in MuJoCo to show the kind of work the site describes. They are
not research results and are not from any of Rishabh's experiments.

| File | What it does | Writes |
| --- | --- | --- |
| `panda.py` | Loads the Franka Panda from MuJoCo Menagerie, adds a TCP site and gravity compensation, and provides damped least-squares IK and minimum-jerk paths. | (library) |
| `record.py` | Defines the three scenes (`solo`, `relay`, `recover`), runs them at 600 Hz, and records joint angles, block poses and planned paths at 30 fps. | `test5/assets/sim/*.json` |
| `export_robot.py` | Merges and simplifies the Menagerie meshes per link, bakes the Panda's colours into the palette, and writes the kinematic tree. | `sim/out/panda-raw.glb`, `test5/assets/robot/panda.json` |
| `web/build-three.mjs` | Bundles only the three.js parts that `test5/js` imports. | `test5/vendor/three.js` |
| `web/render-posters.mjs` | Renders the still frames shown before the 3D lab loads, or when WebGL is unavailable. | `test5/assets/poster/*.webp` |

`.venv/`, `.cache/` and `out/` are local and git-ignored.

## Setup (once)

```bash
cd sim && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt && git clone --depth 1 --filter=blob:none --sparse https://github.com/google-deepmind/mujoco_menagerie.git .cache/menagerie && git -C .cache/menagerie sparse-checkout set franka_emika_panda && npm install --prefix .cache/node @gltf-transform/cli@4.5.1 esbuild@0.28.2 three@0.181.2 && cd ..
```

## Rebuild

Run these from the repo root. Each step only needs to run when its inputs change.

```bash
sim/.venv/bin/python sim/record.py && sim/.venv/bin/python sim/export_robot.py && sim/.cache/node/node_modules/.bin/gltf-transform meshopt sim/out/panda-raw.glb sim/out/panda.glb --level medium && cp sim/out/panda.glb test5/assets/robot/panda.glb && node sim/web/build-three.mjs
```

- `record.py solo` re-records a single scene. A scene's `notes` and `events`
  fields say what happens in it. The `recover` scene's slip is scripted: the
  grasp is released partway through a move, and the arm then reads where the
  block landed from the simulator state.
- After changing anything the lab draws (lights, materials, camera shots, the
  start time), start `python3 -m http.server 8765` and run
  `node sim/web/render-posters.mjs` so the posters match the live scene.
- Once the site is live, bump `VERSION` in `test5/js/world/world.js` after
  changing anything in `test5/assets/`, so browsers fetch the new files.

## Licences

- Franka Emika Panda model: MuJoCo Menagerie, Apache-2.0. The licence and a
  note on the changes are in `test5/assets/robot/`.
- three.js: MIT, `test5/vendor/three-LICENSE.txt`.
- Geist and Geist Mono: SIL OFL 1.1, `test5/fonts/OFL.txt`.
