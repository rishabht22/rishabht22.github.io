// Decodes a Draco/instanced CAD .glb into plain triangles for sim/xray.py.
// Every mesh instance is baked into world space (glTF is Y-up, metres).
//   node sim/web/dump-cad.mjs <in.glb> <out-prefix>
// Writes <out-prefix>.json ({ parts: [{ name, color, vertices, triangles }] })
// and <out-prefix>.bin (per part: float32 xyz positions, then uint32 indices).
import fs from 'node:fs';
import path from 'node:path';
const nm = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../.cache/node/node_modules');
const { NodeIO } = await import(path.join(nm, '@gltf-transform/core/dist/index.js'));
const { ALL_EXTENSIONS } = await import(path.join(nm, '@gltf-transform/extensions/dist/index.js'));
const draco3d = (await import(path.join(nm, 'draco3dgltf/draco3dgltf.js'))).default;

const [input, prefix] = process.argv.slice(2);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'draco3d.decoder': await draco3d.createDecoderModule(),
});
const doc = await io.read(input);

// Small 4x4 helpers (column-major, like glTF).
const mul = (a, b) => {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
};
const compose = (t, q, s) => {
  const [x, y, z, w] = q;
  const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
  return [
    (1 - 2 * (yy + zz)) * s[0], 2 * (xy + wz) * s[0], 2 * (xz - wy) * s[0], 0,
    2 * (xy - wz) * s[1], (1 - 2 * (xx + zz)) * s[1], 2 * (yz + wx) * s[1], 0,
    2 * (xz + wy) * s[2], 2 * (yz - wx) * s[2], (1 - 2 * (xx + yy)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
};
const apply = (m, v) => [
  m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12],
  m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13],
  m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14],
];

const parts = [];
const chunks = [];
let total = 0;
for (const scene of doc.getRoot().listScenes()) {
  scene.traverse((node) => {
    const mesh = node.getMesh();
    if (!mesh) return;
    const world = node.getWorldMatrix();
    let instances = [world];
    const inst = node.getExtension('EXT_mesh_gpu_instancing');
    if (inst) {
      const T = inst.getAttribute('TRANSLATION'), R = inst.getAttribute('ROTATION'), S = inst.getAttribute('SCALE');
      const n = (T || R || S).getCount();
      instances = [];
      for (let i = 0; i < n; i++) {
        const t = T ? T.getElement(i, []) : [0, 0, 0];
        const r = R ? R.getElement(i, []) : [0, 0, 0, 1];
        const s = S ? S.getElement(i, []) : [1, 1, 1];
        instances.push(mul(world, compose(t, r, s)));
      }
    }
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMode() !== 4) continue; // triangles only
      const pos = prim.getAttribute('POSITION');
      const idx = prim.getIndices();
      const color = prim.getMaterial()?.getBaseColorFactor()?.slice(0, 3) ?? [1, 1, 1];
      const nv = pos.getCount();
      const tri = idx ? idx.getArray() : Uint32Array.from({ length: nv }, (_, i) => i);
      for (const m of instances) {
        const out = new Float32Array(nv * 3);
        const v = [];
        for (let i = 0; i < nv; i++) {
          const p = apply(m, pos.getElement(i, v));
          out[i * 3] = p[0]; out[i * 3 + 1] = p[1]; out[i * 3 + 2] = p[2];
        }
        parts.push({ name: node.getName() || mesh.getName() || `part${parts.length}`, color, vertices: nv, triangles: tri.length / 3 });
        chunks.push(Buffer.from(out.buffer), Buffer.from(Uint32Array.from(tri).buffer));
        total += tri.length / 3;
      }
    }
  });
}
fs.writeFileSync(`${prefix}.bin`, Buffer.concat(chunks));
fs.writeFileSync(`${prefix}.json`, JSON.stringify({ source: path.basename(input), parts }));
console.log(`${path.basename(input)}: ${parts.length} parts, ${total.toLocaleString()} triangles`);
