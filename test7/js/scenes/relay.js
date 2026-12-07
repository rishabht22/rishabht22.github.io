// Solid arms, lit like a product shot: three simulated Pandas passing two
// blocks around a round table, on a dark floor with one soft light above.

import {
  CircleGeometry, Color, DirectionalLight, Fog, HemisphereLight, Mesh, MeshStandardMaterial, PMREMGenerator,
  RoomEnvironment, SpotLight, Vector2,
} from '../../vendor/three.js';
import { Cell } from '../lib/cell.js';
import { DeckScene } from './base.js';

const STILL = 3.2;
const BG = '#060607';

export class Relay extends DeckScene {
  constructor(opts) {
    super({ mode: 1, exposure: 1, vignette: 0.6, grain: 0.03, background: BG, ...opts });
  }

  needs() { return ['kit', 'clip:relay']; }

  build(a, { renderer }) {
    const scene = this.scene;
    const pmrem = new PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.22;
    pmrem.dispose();
    scene.fog = new Fog(BG, 5.5, 13);

    const floor = new Mesh(new CircleGeometry(30, 96), new MeshStandardMaterial({ color: '#0d0d10', roughness: 0.32, metalness: 0 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    this.fog = { near: { value: 5.5 }, far: { value: 13 } };
    this.lines = { resolution: { value: new Vector2(1, 1) }, width: { value: 2.2 } };
    this.cell = new Cell({
      id: 'relay', clip: a['clip:relay'], kit: a.kit, position: [0, 0, 0], fog: this.fog, lineUniforms: this.lines,
      blocks: ['#FF6A2B', '#E8E8EC'], accent: new Color('#FF8A4C'), light: false,
      top: new MeshStandardMaterial({ color: '#1b1b20', roughness: 0.6, metalness: 0 }),
    });
    scene.add(this.cell.group);

    // One big soft light straight above, a cool rim from behind, a little
    // warm fill from the front.
    const key = new SpotLight('#ffffff', 70, 0, 0.62, 0.95, 2);
    key.position.set(0.3, 4.6, 0.8);
    key.target.position.set(0, 0.7, 0);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.0002;
    key.shadow.normalBias = 0.02;
    key.shadow.radius = 4;
    key.shadow.camera.near = 1.5;
    key.shadow.camera.far = 8;
    scene.add(key, key.target);
    const rim = new DirectionalLight('#9DB5FF', 1.6);
    rim.position.set(-2.5, 2.2, -4);
    scene.add(rim);
    const fill = new DirectionalLight('#FFD2B0', 0.35);
    fill.position.set(3, 1.5, 4);
    scene.add(fill);
    scene.add(new HemisphereLight('#20232c', '#000000', 0.5));
  }

  update() {
    this.cell.update(this.reduced ? STILL : STILL + this.time);
  }

  prepare(renderer) {
    const dpr = renderer.getPixelRatio();
    this.lines.resolution.value.set(this.width * dpr, this.height * dpr);
    this.lines.width.value = 2.2 * dpr;
  }
}
