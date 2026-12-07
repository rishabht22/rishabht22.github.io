# Franka Emika Panda model

`panda.glb`, `panda.json` and `../xray/panda.json` / `../xray/panda.bin` are derived from the
Franka Emika Panda description in
[MuJoCo Menagerie](https://github.com/google-deepmind/mujoco_menagerie/tree/main/franka_emika_panda),
licensed under the Apache License 2.0 (see `LICENSE`). Menagerie's model is in turn derived from
Franka Emika's public `franka_description` URDF.

Changes made for this site:

- kinematic tree exported from MuJoCo as JSON for forward kinematics in the browser
  (`sim/export_robot.py`);
- `panda.glb`: visual meshes merged per body and decimated to about 54k triangles, with
  crease-angle normals; material colours replaced by tones from the site palette, baked into
  vertex colours; compressed with meshopt (`sim/export_robot.py`, `gltf-transform meshopt`);
- `../xray/panda.*`: visual meshes reduced to feature edges, slice rings and random surface
  points per body, quantised to 16 bits (`sim/xray.py`). No triangles are shipped.
