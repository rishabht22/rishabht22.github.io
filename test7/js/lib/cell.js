// One lab cell: tables, Panda arms, blocks and the fingertip paths, all driven
// by a recorded clip. Clip data is in MuJoCo's frame (z up); the `mj` group
// rotates it into three.js's y-up world once, so nothing else converts.

import {
  BoxGeometry, BufferAttribute, BufferGeometry, Color, CylinderGeometry, DoubleSide, Group, LineBasicMaterial,
  LineSegments, Mesh, MeshStandardMaterial, RoundedBoxGeometry, ShaderMaterial, SpotLight,
} from '../../vendor/three.js';

// Copied from test5 (js/world/cell.js). Changes for the deck: block colours,
// path colour and the bay light are options, and the light can be left out.
const ACCENT = new Color('#5B93FF');

const tableTop = new MeshStandardMaterial({ color: '#161618', roughness: 0.74, metalness: 0 });
const tableFrame = new MeshStandardMaterial({ color: '#2C2C30', roughness: 0.45, metalness: 0.55 });
const blockTones = ['#A6A6AD', '#7A7A82', '#D9D9DE'];

// Fingertip path: faint ahead of the gripper (the plan), solid where it has
// just been, fading out behind it.
const pathVertex = /* glsl */`
  attribute vec3 prev;
  attribute vec3 next;
  attribute float side;
  attribute float aFrame;
  uniform float uNow;
  uniform float uFogNear;
  uniform float uFogFar;
  uniform vec2 uResolution;
  uniform float uWidth;
  varying float vAlpha;
  vec2 screen(vec4 c) { return c.xy / c.w * uResolution * 0.5; }
  void main() {
    mat4 pmv = projectionMatrix * modelViewMatrix;
    vec4 c = pmv * vec4(position, 1.0);
    vec2 a = screen(pmv * vec4(prev, 1.0));
    vec2 b = screen(pmv * vec4(next, 1.0));
    vec2 dir = b - a;
    dir = length(dir) > 1e-4 ? normalize(dir) : vec2(1.0, 0.0);
    vec2 normal = vec2(-dir.y, dir.x);
    c.xy += normal * side * uWidth / uResolution * c.w;
    gl_Position = c;
    float d = uNow - aFrame;
    float past = 0.92 * exp(-max(d, 0.0) / 48.0);
    float ahead = 0.24 * (1.0 - smoothstep(0.0, 170.0, -d));
    float depth = -(modelViewMatrix * vec4(position, 1.0)).z;
    vAlpha = (d >= 0.0 ? past : ahead) * (1.0 - smoothstep(uFogNear, uFogFar, depth));
  }
`;
const pathFragment = /* glsl */`
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vAlpha;
  void main() {
    gl_FragColor = vec4(uColor, vAlpha * uOpacity);
    #include <colorspace_fragment>
  }
`;

export class Cell {
  constructor({ id, clip, kit, position, rotationY = 0, fog, lineUniforms, blocks = blockTones, accent = ACCENT, light = true, top = tableTop }) {
    this.accent = accent;
    this.topMaterial = top;
    const blockMaterials = blocks.map((c) => new MeshStandardMaterial({ color: c, roughness: 0.5, metalness: 0 }));
    this.id = id;
    this.clip = clip;
    this.group = new Group();
    this.group.name = `cell-${id}`;
    this.group.position.fromArray(position);
    this.group.rotation.y = rotationY;
    this.mj = new Group();
    this.mj.rotation.x = -Math.PI / 2;
    this.group.add(this.mj);
    this.time = 0;
    this.frame = 0;
    this.pathOpacity = 1;
    this.fog = fog;

    const meta = clip.meta;
    this.top = meta.tableTop;
    for (const t of meta.tables) this.addTable(t);

    this.arms = meta.arms.map((a) => {
      const panda = kit.create();
      panda.root.position.fromArray(a.base);
      panda.root.rotation.z = a.yaw;
      this.mj.add(panda.root);
      return panda;
    });
    this.q = new Float32Array(9);

    const size = meta.cube * 2;
    const blockGeometry = new RoundedBoxGeometry(size, size, size, 2, 0.0035);
    this.blocks = clip.obj.map((_, j) => {
      const mesh = new Mesh(blockGeometry, blockMaterials[j % blockMaterials.length]);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.mj.add(mesh);
      return mesh;
    });
    this.pose = new Float32Array(7);

    this.marks = this.addMarks(meta.marks, meta.cube);
    this.paths = this.addPaths(lineUniforms);

    // A soft overhead light over each cell, like a lab bay light.
    if (light) {
      const spot = new SpotLight('#ffffff', 10, 0, 0.82, 1, 2);
      spot.position.set(0, 2.7, 0);
      this.group.add(spot, spot.target);
      spot.target.position.set(0, 0.7, 0);
      this.light = spot;
    }

    this.tcp = new Float32Array(3);
    this.update(0);
  }

  addTable(t) {
    const thick = 0.04;
    if (t.round) {
      const [r] = t.size;
      const top = new Mesh(new CylinderGeometry(r, r, thick, 72), this.topMaterial);
      top.rotation.x = Math.PI / 2;
      top.position.set(t.pos[0], t.pos[1], t.pos[2] - thick / 2);
      const column = new Mesh(new CylinderGeometry(0.07, 0.07, t.pos[2] - thick, 24), tableFrame);
      column.rotation.x = Math.PI / 2;
      column.position.set(t.pos[0], t.pos[1], (t.pos[2] - thick) / 2);
      const foot = new Mesh(new CylinderGeometry(0.42, 0.44, 0.03, 48), tableFrame);
      foot.rotation.x = Math.PI / 2;
      foot.position.set(t.pos[0], t.pos[1], 0.015);
      for (const m of [top, column, foot]) { m.castShadow = true; m.receiveShadow = true; this.mj.add(m); }
      return;
    }
    const [hx, hy] = t.size;
    const top = new Mesh(new BoxGeometry(hx * 2, hy * 2, thick), this.topMaterial);
    top.position.set(t.pos[0], t.pos[1], t.pos[2] - thick / 2);
    top.castShadow = true;
    top.receiveShadow = true;
    this.mj.add(top);
    const legH = t.pos[2] - thick;
    const legGeo = new BoxGeometry(0.045, 0.045, legH);
    const railGeoX = new BoxGeometry(hx * 2 - 0.12, 0.03, 0.045);
    const railGeoY = new BoxGeometry(0.03, hy * 2 - 0.12, 0.045);
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        const leg = new Mesh(legGeo, tableFrame);
        leg.position.set(t.pos[0] + sx * (hx - 0.06), t.pos[1] + sy * (hy - 0.06), legH / 2);
        leg.castShadow = true;
        this.mj.add(leg);
      }
      const railX = new Mesh(railGeoX, tableFrame);
      railX.position.set(t.pos[0], t.pos[1] + sx * (hy - 0.06), legH - 0.05);
      const railY = new Mesh(railGeoY, tableFrame);
      railY.position.set(t.pos[0] + sx * (hx - 0.06), t.pos[1], legH - 0.05);
      this.mj.add(railX, railY);
    }
  }

  // Corner ticks around each place target, drawn on the table surface.
  addMarks(marks, half) {
    const s = half + 0.012;
    const k = 0.014;
    const z = this.top + 0.0008;
    return marks.map(([x, y]) => {
      const pts = [];
      for (const [cx, cy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const px = x + cx * s;
        const py = y + cy * s;
        pts.push(px, py, z, px - cx * k, py, z, px, py, z, px, py - cy * k, z);
      }
      const geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(new Float32Array(pts), 3));
      const mat = new LineBasicMaterial({ color: this.accent, transparent: true, opacity: 0.3, depthWrite: false });
      const lines = new LineSegments(geo, mat);
      lines.userData.xy = [x, y];
      this.mj.add(lines);
      return lines;
    });
  }

  // Each move's fingertip path becomes a screen-space ribbon a couple of
  // pixels wide (WebGL lines are 1px everywhere).
  addPaths(lineUniforms) {
    const clip = this.clip;
    return clip.moves.map((spans, arm) => spans.map(([a, b]) => {
      const count = b - a + 1;
      const pts = new Float32Array(count * 3);
      const p = [0, 0, 0];
      for (let i = 0; i < count; i++) {
        clip.tcpAt(arm, (a + i) % clip.n, p);
        pts.set(p, i * 3);
      }
      const pos = new Float32Array(count * 6);
      const prev = new Float32Array(count * 6);
      const next = new Float32Array(count * 6);
      const side = new Float32Array(count * 2);
      const frame = new Float32Array(count * 2);
      for (let i = 0; i < count; i++) {
        const ip = Math.max(0, i - 1) * 3;
        const iq = Math.min(count - 1, i + 1) * 3;
        for (let s2 = 0; s2 < 2; s2++) {
          const k = i * 2 + s2;
          pos.set(pts.subarray(i * 3, i * 3 + 3), k * 3);
          prev.set(pts.subarray(ip, ip + 3), k * 3);
          next.set(pts.subarray(iq, iq + 3), k * 3);
          side[k] = s2 ? 1 : -1;
          frame[k] = a + i;
        }
      }
      const index = [];
      for (let i = 0; i < count - 1; i++) {
        const k = i * 2;
        index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
      }
      const geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(pos, 3));
      geo.setAttribute('prev', new BufferAttribute(prev, 3));
      geo.setAttribute('next', new BufferAttribute(next, 3));
      geo.setAttribute('side', new BufferAttribute(side, 1));
      geo.setAttribute('aFrame', new BufferAttribute(frame, 1));
      geo.setIndex(index);
      const mat = new ShaderMaterial({
        vertexShader: pathVertex,
        fragmentShader: pathFragment,
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        uniforms: {
          uNow: { value: 0 },
          uColor: { value: this.accent },
          uOpacity: { value: 1 },
          uFogNear: this.fog.near,
          uFogFar: this.fog.far,
          uResolution: lineUniforms.resolution,
          uWidth: lineUniforms.width,
        },
      });
      const ribbon = new Mesh(geo, mat);
      ribbon.frustumCulled = false;
      ribbon.visible = false;
      ribbon.renderOrder = 2;
      ribbon.userData.span = [a, b];
      this.mj.add(ribbon);
      return ribbon;
    }));
  }

  // t in seconds; the clip loops.
  update(t) {
    const clip = this.clip;
    this.time = t;
    const f = clip.at(t);
    this.frame = f;
    const fi = Math.floor(f);
    for (let i = 0; i < this.arms.length; i++) {
      clip.armState(i, f, this.q);
      this.arms[i].setQ(this.q, 0);
      // Show the path for the move this arm is making, if any.
      const k = clip.moveAt[i][fi];
      const lines = this.paths[i];
      for (let m = 0; m < lines.length; m++) {
        const line = lines[m];
        const on = m === k;
        line.visible = on && this.pathOpacity > 0.01;
        if (on) {
          const [a] = line.userData.span;
          // Frames past the seam are numbered n.. so the path stays continuous.
          line.material.uniforms.uNow.value = f < a ? f + clip.n : f;
          line.material.uniforms.uOpacity.value = this.pathOpacity;
        }
      }
    }
    for (let j = 0; j < this.blocks.length; j++) {
      const o = clip.objState(j, f, this.pose);
      this.blocks[j].position.set(o[0], o[1], o[2]);
      this.blocks[j].quaternion.set(o[4], o[5], o[6], o[3]);
    }
    // A mark lights up while a gripper works directly above it.
    for (const mark of this.marks) {
      const [x, y] = mark.userData.xy;
      let near = 0;
      for (let i = 0; i < this.arms.length; i++) {
        clip.tcpAt(i, fi, this.tcp);
        const d = Math.hypot(this.tcp[0] - x, this.tcp[1] - y);
        const h = this.tcp[2] - this.top;
        near = Math.max(near, (1 - smooth(0.03, 0.09, d)) * (1 - smooth(0.06, 0.2, h)));
      }
      const target = 0.28 + 0.62 * near;
      mark.material.opacity += (target - mark.material.opacity) * 0.15;
    }
  }
}

function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
