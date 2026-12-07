// Everything the scenes load, fetched once and shared. Keys:
//   kin           Panda kinematic tree (robot/panda.json)
//   kit           solid Panda meshes + kinematics (robot/panda.glb)
//   xray:<name>   an x-ray model: panda, cupid, purple-emperor
//   clip:<name>   a recorded MuJoCo clip: handover, relay, solo, recover
//   after         the recorded AFTER pilot episode

import { GLTFLoader, MeshoptDecoder } from '../vendor/three.js';
import { Clip } from './lib/clip.js';
import { PandaKit } from './lib/robot.js';
import { loadXRay } from './lib/xray.js';

const ROOT = new URL('../assets/', import.meta.url);
export const assetUrl = (path) => new URL(path, ROOT).href;

const json = (path) => fetch(assetUrl(`${path}?v=1`)).then((r) => {
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
});

const cache = new Map();

export function load(key) {
  if (cache.has(key)) return cache.get(key);
  let p;
  if (key === 'kin') p = json('robot/panda.json');
  else if (key === 'kit') {
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    p = PandaKit.load(loader, assetUrl('robot/panda.glb?v=1'), assetUrl('robot/panda.json?v=1'));
  } else if (key === 'after') p = json('sim/after-ruins.json');
  else if (key.startsWith('clip:')) p = json(`sim/${key.slice(5)}.json`).then((d) => new Clip(d));
  else if (key.startsWith('xray:')) p = loadXRay(assetUrl(`xray/${key.slice(5)}`));
  else p = Promise.reject(new Error(`unknown asset ${key}`));
  cache.set(key, p);
  return p;
}

export async function loadAll(keys) {
  const out = {};
  await Promise.all(keys.map(async (k) => { out[k] = await load(k); }));
  return out;
}
