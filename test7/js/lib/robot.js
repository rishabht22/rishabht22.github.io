// Franka Panda built from the exported kinematic tree. Each body gets a frame
// (fixed offset from its parent) and a joint node inside it that carries the
// joint rotation or slide, so setting qpos is the same forward kinematics
// MuJoCo runs.

import { Group, Mesh, MeshStandardMaterial, Vector3 } from '../../vendor/three.js';

const axis = new Vector3();
const tmp = new Vector3();

export class PandaKit {
  constructor(geometries, kinematics) {
    this.geometries = geometries;
    this.kinematics = kinematics;
    this.material = PandaKit.makeMaterial();
  }

  static async load(loader, glbUrl, kinematicsUrl) {
    const [gltf, kinematics] = await Promise.all([
      loader.loadAsync(glbUrl),
      fetch(kinematicsUrl).then((r) => {
        if (!r.ok) throw new Error(`${kinematicsUrl}: ${r.status}`);
        return r.json();
      }),
    ]);
    // Meshopt quantization stores each mesh as normalized integers plus a
    // node transform that decodes them, so keep that transform with the geometry.
    const geometries = new Map();
    gltf.scene.traverse((o) => {
      if (o.isMesh) geometries.set(o.name, { geometry: o.geometry, position: o.position, quaternion: o.quaternion, scale: o.scale });
    });
    for (const body of kinematics.bodies) {
      if (!geometries.has(body.name)) throw new Error(`panda.glb has no mesh for ${body.name}`);
    }
    return new PandaKit(geometries, kinematics);
  }

  // One shared material. Colours come from the vertex colours baked at export;
  // the white shell is a little glossier than the dark joint covers.
  static makeMaterial() {
    const m = new MeshStandardMaterial({ vertexColors: true, color: '#D6D6D6', roughness: 0.4, metalness: 0 });
    m.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\n  roughnessFactor = mix(0.66, 0.36, smoothstep(0.02, 0.45, vColor.r));',
      );
    };
    return m;
  }

  create() {
    return new Panda(this);
  }
}

export class Panda {
  constructor(kit) {
    this.root = new Group();
    this.root.name = 'panda';
    this.joints = [];
    const nodes = new Map();
    for (const body of kit.kinematics.bodies) {
      const frame = new Group();
      frame.position.fromArray(body.pos);
      const [w, x, y, z] = body.quat;
      frame.quaternion.set(x, y, z, w);
      const joint = new Group();
      frame.add(joint);
      const part = kit.geometries.get(body.name);
      const mesh = new Mesh(part.geometry, kit.material);
      mesh.position.copy(part.position);
      mesh.quaternion.copy(part.quaternion);
      mesh.scale.copy(part.scale);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      joint.add(mesh);
      (body.parent ? nodes.get(body.parent) : this.root).add(frame);
      nodes.set(body.name, joint);
      if (body.joint) {
        this.joints.push({
          node: joint,
          type: body.joint.type,
          axis: new Vector3().fromArray(body.joint.axis),
          pivot: new Vector3().fromArray(body.joint.pos),
          index: body.joint.index,
        });
      }
    }
    this.hand = nodes.get('hand');
    this.nodes = nodes; // body name -> joint node (added for test7)
  }

  // q: flat array, values for this arm start at `offset` (7 arm joints, 2 fingers).
  setQ(q, offset = 0) {
    for (const j of this.joints) {
      const v = q[offset + j.index];
      if (j.type === 'hinge') {
        j.node.quaternion.setFromAxisAngle(j.axis, v);
        if (j.pivot.lengthSq() > 0) {
          // Rotate about the joint position rather than the body origin.
          tmp.copy(j.pivot).applyQuaternion(j.node.quaternion);
          j.node.position.copy(j.pivot).sub(tmp);
        }
      } else if (j.type === 'slide') {
        j.node.position.copy(axis.copy(j.axis).multiplyScalar(v));
      }
    }
  }
}
