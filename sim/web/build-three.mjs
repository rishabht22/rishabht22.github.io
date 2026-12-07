// Bundles exactly the parts of three.js that a site version imports into one
// minified ES module, <site>/vendor/three.js. Run from the repo root:
//   node sim/web/build-three.mjs test6      (default: test6)
// It scans <site>/js for `from '.../vendor/three.js'` imports to build the
// export list, so adding an import and re-running is all it takes.
import { build } from '../.cache/node/node_modules/esbuild/lib/main.js';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const site = process.argv[2] || 'test6';
const nm = path.join(root, 'sim/.cache/node/node_modules');
const addons = {
  GLTFLoader: 'three/examples/jsm/loaders/GLTFLoader.js',
  MeshoptDecoder: 'three/examples/jsm/libs/meshopt_decoder.module.js',
  RoomEnvironment: 'three/examples/jsm/environments/RoomEnvironment.js',
  RoundedBoxGeometry: 'three/examples/jsm/geometries/RoundedBoxGeometry.js',
  CSS3DRenderer: 'three/examples/jsm/renderers/CSS3DRenderer.js',
  CSS3DObject: 'three/examples/jsm/renderers/CSS3DRenderer.js',
};

const names = new Set();
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
  d.isDirectory() ? walk(path.join(dir, d.name)) : d.name.endsWith('.js') ? [path.join(dir, d.name)] : []);
for (const file of walk(path.join(root, site, 'js'))) {
  const src = fs.readFileSync(file, 'utf8');
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'[^']*vendor\/three\.js'/g)) {
    for (const n of m[1].split(',').map((s) => s.trim()).filter(Boolean)) names.add(n);
  }
}
const core = [...names].filter((n) => !addons[n]).sort();
const extra = [...names].filter((n) => addons[n]).sort();
const entry = [
  `export { ${core.join(', ')} } from 'three';`,
  ...Object.entries(Object.groupBy(extra, (n) => addons[n])).map(([mod, ns]) => `export { ${ns.join(', ')} } from '${mod}';`),
].join('\n');
const version = JSON.parse(fs.readFileSync(path.join(nm, 'three/package.json'))).version;
const out = path.join(root, site, 'vendor/three.js');
await build({
  stdin: { contents: entry, resolveDir: nm, loader: 'js' },
  bundle: true,
  format: 'esm',
  minify: true,
  target: 'es2020',
  outfile: out,
  nodePaths: [nm],
  legalComments: 'none',
  banner: { js: `/* three.js r${version.split('.')[1]} (MIT, three.js authors)${names.has('MeshoptDecoder') ? ' and meshoptimizer decoder (MIT, Arseny Kapoulkine)' : ''}. Partial bundle for rishabht.com/${site}, built by sim/web/build-three.mjs. */` },
});
fs.copyFileSync(path.join(nm, 'three/LICENSE'), path.join(root, site, 'vendor/three-LICENSE.txt'));
console.log(`vendor/three.js: ${(fs.statSync(out).size / 1024).toFixed(0)} KB, ${names.size} exports`);
