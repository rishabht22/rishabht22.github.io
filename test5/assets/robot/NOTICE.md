# Franka Emika Panda model

`panda.glb` and `panda.json` are derived from the Franka Emika Panda description in
[MuJoCo Menagerie](https://github.com/google-deepmind/mujoco_menagerie/tree/main/franka_emika_panda),
licensed under the Apache License 2.0 (see `LICENSE`). Menagerie's model is in turn derived from
Franka Emika's public `franka_description` URDF.

Changes made for this site (see `sim/export_robot.py`):

- visual meshes merged per body and decimated to about 54k triangles, with crease-angle normals;
- material colours replaced by tones from the site palette, baked into vertex colours;
- compressed with meshopt (`gltf-transform meshopt`);
- kinematic tree exported from MuJoCo as JSON for forward kinematics in the browser.
