# Franka Emika Panda model

`panda.json` here and `../xray/panda.json` / `../xray/panda.bin` are derived from the Franka Emika
Panda description in
[MuJoCo Menagerie](https://github.com/google-deepmind/mujoco_menagerie/tree/main/franka_emika_panda),
licensed under the Apache License 2.0 (see `LICENSE`). Menagerie's model is in turn derived from
Franka Emika's public `franka_description` URDF.

Changes made for this site:

- kinematic tree exported from MuJoCo as JSON for forward kinematics in the browser
  (`sim/export_robot.py`);
- visual meshes reduced to feature edges, slice rings and random surface points per body,
  quantised to 16 bits (`sim/xray.py`). No triangles are shipped.
