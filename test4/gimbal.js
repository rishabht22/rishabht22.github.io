// test4/gimbal.js: a three-ring gimbal with a small flywheel, drawn with
// plain WebGL2. No libraries, no model files: every part is a surface of
// revolution generated below.
//
// The rings are real joints. The outer ring turns about the stand's vertical
// axis, the middle ring about the outer ring's horizontal axis, the inner
// ring about the middle ring's axis, and the rotor about the inner ring's
// axle. So the three ring angles are exactly yaw, pitch and roll, and the
// readout under it shows them. When pitch reaches 90° two axes line up:
// gimbal lock.
//
// Every joint is a critically damped spring. Scrolling sets the pose, a drag
// turns exactly the ring you grabbed, a flick coasts on friction. Nothing
// renders unless something is moving, and nothing runs offscreen or while
// the tab is hidden.
(() => {
  'use strict';

  const stage = document.querySelector('[data-stage]');
  const canvas = stage && stage.querySelector('canvas');
  if (!canvas) return;

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const wide = matchMedia('(min-width: 980px)');
  const ui = {
    yaw: stage.querySelector('[data-yaw]'),
    pitch: stage.querySelector('[data-pitch]'),
    roll: stage.querySelector('[data-roll]'),
    spin: stage.querySelector('[data-spin]'),
  };

  const TAU = Math.PI * 2;
  const DEG = Math.PI / 180;

  /* ======================================================================
     Small linear algebra. Matrices are column-major arrays, like GL.
     ====================================================================== */
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => scale(a, 1 / Math.hypot(a[0], a[1], a[2]));

  const M = {
    id: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    mul(a, b) {
      const o = new Array(16);
      for (let c = 0; c < 4; c++) {
        for (let r = 0; r < 4; r++) {
          o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
        }
      }
      return o;
    },
    rx(t) { const c = Math.cos(t), s = Math.sin(t); return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]; },
    ry(t) { const c = Math.cos(t), s = Math.sin(t); return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]; },
    rz(t) { const c = Math.cos(t), s = Math.sin(t); return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; },
    t: (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1],
    persp(fovy, aspect, n, f) {
      const k = 1 / Math.tan(fovy / 2), nf = 1 / (n - f);
      return [k / aspect, 0, 0, 0, 0, k, 0, 0, 0, 0, (f + n) * nf, -1, 0, 0, 2 * f * n * nf, 0];
    },
    ortho(l, r, b, t, n, f) {
      return [2 / (r - l), 0, 0, 0, 0, 2 / (t - b), 0, 0, 0, 0, -2 / (f - n), 0, -(r + l) / (r - l), -(t + b) / (t - b), -(f + n) / (f - n), 1];
    },
    look(eye, target, up) {
      const z = norm(sub(eye, target)), x = norm(cross(up, z)), y = cross(z, x);
      return [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1];
    },
    pt: (m, p) => [
      m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
      m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
      m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
    ],
    dir: (m, p) => [
      m[0] * p[0] + m[4] * p[1] + m[8] * p[2],
      m[1] * p[0] + m[5] * p[1] + m[9] * p[2],
      m[2] * p[0] + m[6] * p[1] + m[10] * p[2],
    ],
    // Inverse of a pure rotation applied to a point: the transpose.
    tdir: (m, p) => [
      m[0] * p[0] + m[1] * p[1] + m[2] * p[2],
      m[4] * p[0] + m[5] * p[1] + m[6] * p[2],
      m[8] * p[0] + m[9] * p[1] + m[10] * p[2],
    ],
  };

  /* ======================================================================
     Geometry. A profile is a list of [r, y, nr, ny] in the half plane that
     gets swept around the Y axis.
     ====================================================================== */
  const arc = (out, cx, cy, rad, a0, a1, n) => {
    for (let i = 0; i <= n; i++) {
      const a = a0 + (a1 - a0) * i / n, c = Math.cos(a), s = Math.sin(a);
      out.push([cx + rad * c, cy + rad * s, c, s]);
    }
  };
  // A closed rounded rectangle centered at (cr, cy): w across, h tall.
  const loop = (cr, cy, w, h, rad, n = 5) => {
    const p = [], hw = w / 2 - rad, hh = h / 2 - rad, Q = Math.PI / 2;
    arc(p, cr + hw, cy + hh, rad, 0, Q, n);
    arc(p, cr - hw, cy + hh, rad, Q, 2 * Q, n);
    arc(p, cr - hw, cy - hh, rad, 2 * Q, 3 * Q, n);
    arc(p, cr + hw, cy - hh, rad, 3 * Q, 4 * Q, n);
    p.push(p[0]);
    return p;
  };
  // A solid with rounded rims: from the axis at the top, around the edge,
  // back to the axis at the bottom.
  const solid = (radius, y0, y1, rad, n = 4) => {
    const p = [[0, y1, 0, 1]], Q = Math.PI / 2;
    arc(p, radius - rad, y1 - rad, rad, Q, 0, n);
    arc(p, radius - rad, y0 + rad, rad, 0, -Q, n);
    p.push([0, y0, 0, -1]);
    return p;
  };

  class Mesh {
    constructor() { this.p = []; this.n = []; this.m = []; this.i = []; }
    lathe(profile, segs, mat, xf = null, a0 = 0, a1 = TAU) {
      const base = this.p.length / 3, P = profile.length;
      for (let s = 0; s <= segs; s++) {
        const a = a0 + (a1 - a0) * s / segs, c = Math.cos(a), sn = Math.sin(a);
        for (const [r, y, nr, ny] of profile) {
          let pos = [r * c, y, r * sn], nrm = [nr * c, ny, nr * sn];
          if (xf) { pos = M.pt(xf, pos); nrm = M.dir(xf, nrm); }
          this.p.push(pos[0], pos[1], pos[2]);
          this.n.push(nrm[0], nrm[1], nrm[2]);
          this.m.push(mat);
        }
      }
      for (let s = 0; s < segs; s++) {
        for (let j = 0; j < P - 1; j++) {
          const a = base + s * P + j, b = a + P;
          this.i.push(a, b, a + 1, a + 1, b, b + 1);
        }
      }
      return this;
    }
  }

  // Lathes run along Y; these turn Y onto X or Z.
  const ALONG = { x: M.rz(-Math.PI / 2), y: M.id(), z: M.rx(Math.PI / 2) };
  const rod = (mesh, axis, t0, t1, radius, mat, round = .005, segs = 28, offset = null) => {
    const lo = Math.min(t0, t1), hi = Math.max(t0, t1);
    const xf = offset ? M.mul(offset, ALONG[axis]) : ALONG[axis];
    return mesh.lathe(solid(radius, lo, hi, Math.min(round, radius * .45, (hi - lo) * .45)), segs, mat, xf);
  };

  // Dimensions (world units; the outer ring has radius 1).
  const R1 = 1, R2 = .82, R3 = .645, RF = 1.17, FLOOR = -1.47, ROTOR = .275;
  const BAND = [{ t: .046, w: .112 }, { t: .041, w: .1 }, { t: .036, w: .09 }];
  // Materials: 0 ring, 1 steel hardware, 2 rotor, 3 stand.

  const build = () => {
    const stand = new Mesh();
    stand.lathe(solid(.4, FLOOR, FLOOR + .052, .018), 72, 3);
    stand.lathe(solid(.12, FLOOR + .045, FLOOR + .09, .016), 48, 3);
    rod(stand, 'y', FLOOR + .08, -RF - .03, .028, 3);
    // The fork: half a torus at the back left, bottom bearing to top bearing.
    stand.lathe(loop(RF, 0, .058, .058, .029, 6), 120, 3, M.mul(M.ry(-50 * DEG), M.rx(Math.PI / 2)), Math.PI / 2, Math.PI * 1.5);
    rod(stand, 'y', RF - .042, RF + .046, .046, 1, .012);
    rod(stand, 'y', -RF - .046, -RF + .042, .046, 1, .012);
    rod(stand, 'y', R1 + .02, RF, .014, 1);
    rod(stand, 'y', -RF, -R1 - .02, .014, 1);

    const outer = new Mesh();
    outer.lathe(loop(R1, 0, BAND[0].t, BAND[0].w, .013), 220, 0, M.rx(Math.PI / 2));
    rod(outer, 'y', R1 - .03, R1 + .042, .031, 1, .008);
    rod(outer, 'y', -R1 - .042, -R1 + .03, .031, 1, .008);
    rod(outer, 'x', R1 - .036, R1 + .03, .029, 1, .008);
    rod(outer, 'x', -R1 - .03, -R1 + .036, .029, 1, .008);
    rod(outer, 'x', R2, R1, .013, 1);
    rod(outer, 'x', -R1, -R2, .013, 1);

    const middle = new Mesh();
    middle.lathe(loop(R2, 0, BAND[1].t, BAND[1].w, .012), 190, 0);
    rod(middle, 'x', R2 - .03, R2 + .032, .027, 1, .008);
    rod(middle, 'x', -R2 - .032, -R2 + .03, .027, 1, .008);
    rod(middle, 'z', R2 - .033, R2 + .028, .026, 1, .008);
    rod(middle, 'z', -R2 - .028, -R2 + .033, .026, 1, .008);
    rod(middle, 'z', R3, R2, .012, 1);
    rod(middle, 'z', -R2, -R3, .012, 1);

    const inner = new Mesh();
    inner.lathe(loop(R3, 0, BAND[2].t, BAND[2].w, .011), 170, 0, M.rz(Math.PI / 2));
    rod(inner, 'z', R3 - .028, R3 + .028, .024, 1, .007);
    rod(inner, 'z', -R3 - .028, -R3 + .028, .024, 1, .007);
    rod(inner, 'y', R3 - .03, R3 + .024, .022, 1, .007);
    rod(inner, 'y', -R3 - .024, -R3 + .03, .022, 1, .007);
    rod(inner, 'y', -R3, R3, .011, 1);

    const rotor = new Mesh();
    rotor.lathe(loop(ROTOR - .025, 0, .05, .088, .015), 110, 2);
    rotor.lathe(loop(.125, 0, .21, .022, .008), 80, 2);
    rotor.lathe(solid(.058, -.052, .052, .014), 44, 2);
    for (let k = 0; k < 6; k++) {
      const a = k * TAU / 6, x = .155 * Math.cos(a), z = .155 * Math.sin(a);
      rod(rotor, 'y', .01, .028, .017, 1, .006, 18, M.t(x, 0, z));
      rod(rotor, 'y', -.028, -.01, .017, 1, .006, 18, M.t(x, 0, z));
    }
    return [stand, outer, middle, inner, rotor];
  };

  /* ======================================================================
     Shaders
     ====================================================================== */
  const VS_MAIN = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNrm;
layout(location=2) in float aMat;
uniform mat4 uVP, uModel;
out vec3 vP, vN;
flat out int vMat;
void main() {
  vec4 w = uModel * vec4(aPos, 1.0);
  vP = w.xyz;
  vN = mat3(uModel) * aNrm;
  vMat = int(aMat + 0.5);
  gl_Position = uVP * w;
}`;

  // Studio lighting from a few spherical-gaussian "softboxes", so reflections
  // look like a product photo without any textures.
  const FS_MAIN = `#version 300 es
precision highp float;
in vec3 vP, vN;
flat in int vMat;
uniform vec3 uCam, uTint;
uniform vec4 uBase[4];
uniform float uMetal[4];
uniform float uTintAmt, uHover, uNear, uFar, uExposure;
out vec4 outColor;

vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }

void main() {
  vec3 N = normalize(vN);
  vec3 V = normalize(uCam - vP);
  vec4 mb = uBase[vMat];
  vec3 base = mb.rgb;
  float rough = mb.a;
  float metal = uMetal[vMat];
  if (vMat == 0 || vMat == 2) {
    base = mix(base, uTint, uTintAmt);
    rough = mix(rough, 0.3, uTintAmt);
    metal = mix(metal, 0.55, uTintAmt);
    base *= 1.0 + 0.35 * uHover;
  }
  float NdV = max(dot(N, V), 1e-3);
  vec3 R = reflect(-V, N);
  float alpha = rough * rough;
  float lr = 2.0 / max(alpha * alpha, 1e-4) / (4.0 * NdV);

  vec3 D[5]; float L[5]; vec3 C[5];
  D[0] = normalize(vec3(-0.55, 0.66, 0.6));  L[0] = 9.0;  C[0] = vec3(1.0, 0.97, 0.93) * 2.3;
  D[1] = normalize(vec3(0.0, 1.0, 0.12));    L[1] = 2.6;  C[1] = vec3(0.8, 0.86, 1.0) * 0.75;
  D[2] = normalize(vec3(0.85, 0.32, -0.42)); L[2] = 24.0; C[2] = vec3(0.86, 0.9, 1.0) * 2.6;
  D[3] = normalize(vec3(-0.78, 0.18, -0.6)); L[3] = 16.0; C[3] = vec3(0.32, 0.52, 1.0) * 1.5;
  D[4] = normalize(vec3(0.45, 0.12, 0.88));  L[4] = 5.0;  C[4] = vec3(1.0) * 0.45;

  vec3 diff = vec3(0.0), spec = vec3(0.0);
  for (int i = 0; i < 5; i++) {
    float wrap = 0.5 / (1.0 + L[i] * 0.12);
    diff += C[i] * clamp(dot(N, D[i]) * (1.0 - wrap) + wrap, 0.0, 1.0) / (1.0 + L[i] * 0.045);
    float lc = L[i] * lr / (L[i] + lr);
    spec += C[i] * (lc / L[i]) * exp(lc * (dot(R, D[i]) - 1.0));
  }
  vec3 F0 = mix(vec3(0.04), base, metal);
  vec3 F = F0 + (1.0 - F0) * pow(1.0 - NdV, 5.0) * (1.0 - rough * 0.6);
  vec3 amb = mix(vec3(0.012, 0.012, 0.014), vec3(0.05, 0.054, 0.064), N.y * 0.5 + 0.5);
  vec3 col = base * (1.0 - metal) * (diff * 0.55 + amb) + spec * F + amb * F * 0.6;

  // Parts further back read a little darker, which helps the rings separate.
  col *= mix(1.0, 0.62, smoothstep(uNear, uFar, length(uCam - vP)));
  col = aces(col * uExposure);
  outColor = vec4(pow(col, vec3(1.0 / 2.2)), 1.0);
}`;

  const VS_FLOOR = `#version 300 es
layout(location=0) in vec3 aPos;
uniform mat4 uVP;
out vec3 vP;
void main() { vP = aPos; gl_Position = uVP * vec4(aPos, 1.0); }`;

  // A soft pool of light under the object, with its blurred shadow cut out.
  // Written premultiplied so it lays over the page instead of a background.
  const FS_FLOOR = `#version 300 es
precision highp float;
in vec3 vP;
uniform sampler2D uShadow;
uniform float uSpan;
uniform vec3 uPool;
out vec4 outColor;
void main() {
  float r = length(vP.xz);
  float pool = exp(-r * r / (2.0 * 0.95 * 0.95)) * smoothstep(2.3, 1.1, r);
  vec2 uv = vec2(vP.x, -vP.z) / uSpan * 0.5 + 0.5;
  float sh = texture(uShadow, uv).r;
  float contact = smoothstep(0.58, 0.36, r) * 0.55;
  float shade = clamp(sh * 0.92 + contact, 0.0, 1.0);
  vec3 light = uPool * pool * (1.0 - shade);
  float a = shade * 0.55 * smoothstep(1.9, 0.6, r);
  outColor = vec4(light, a);
}`;

  const VS_SIL = `#version 300 es
layout(location=0) in vec3 aPos;
uniform mat4 uVP, uModel;
out float vH;
void main() { vec4 w = uModel * vec4(aPos, 1.0); vH = w.y; gl_Position = uVP * w; }`;

  const FS_SIL = `#version 300 es
precision mediump float;
in float vH;
uniform float uFloor;
out vec4 outColor;
void main() { outColor = vec4(1.0 - clamp((vH - uFloor) / 3.0, 0.0, 1.0) * 0.6, 0.0, 0.0, 1.0); }`;

  const VS_FULL = `#version 300 es
void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;

  const FS_BLUR = `#version 300 es
precision mediump float;
uniform sampler2D uTex;
uniform vec2 uStep;
uniform float uSize;
out vec4 outColor;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  float w[5] = float[](0.227027, 0.1945946, 0.1216216, 0.054054, 0.016216);
  float s = texture(uTex, uv).r * w[0];
  for (int i = 1; i < 5; i++) {
    s += texture(uTex, uv + uStep * float(i)).r * w[i];
    s += texture(uTex, uv - uStep * float(i)).r * w[i];
  }
  outColor = vec4(s, 0.0, 0.0, 1.0);
}`;

  /* ======================================================================
     GL setup (re-run if the context is lost and restored)
     ====================================================================== */
  const SHADOW = 128;
  const SPAN = 1.7;
  const meshes = build();
  let gl = null;
  let res = null;

  const compile = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const program = (vs, fs, names) => {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {};
    for (const n of names) u[n] = gl.getUniformLocation(p, n);
    return { p, u };
  };
  const upload = (mesh) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = (data, loc, size) => {
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    };
    buf(mesh.p, 0, 3);
    buf(mesh.n, 1, 3);
    buf(mesh.m, 2, 1);
    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(mesh.i), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, count: mesh.i.length };
  };
  const target = () => {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, SHADOW, SHADOW, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { tex, fb };
  };

  const setup = () => {
    gl = canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: true, depth: true, stencil: false, powerPreference: 'high-performance' });
    if (!gl) return false;
    try {
      const main = program(VS_MAIN, FS_MAIN, ['uVP', 'uModel', 'uCam', 'uTint', 'uBase', 'uMetal', 'uTintAmt', 'uHover', 'uNear', 'uFar', 'uExposure']);
      const floor = program(VS_FLOOR, FS_FLOOR, ['uVP', 'uShadow', 'uSpan', 'uPool']);
      const sil = program(VS_SIL, FS_SIL, ['uVP', 'uModel', 'uFloor']);
      const blur = program(VS_FULL, FS_BLUR, ['uTex', 'uStep', 'uSize']);
      const bodies = meshes.map(upload);
      const floorVao = gl.createVertexArray();
      gl.bindVertexArray(floorVao);
      const fb = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, fb);
      const S = 2.6;
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-S, FLOOR, -S, S, FLOOR, -S, -S, FLOOR, S, S, FLOOR, S]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);
      const emptyVao = gl.createVertexArray();
      res = { main, floor, sil, blur, bodies, floorVao, emptyVao, a: target(), b: target() };
      return true;
    } catch (err) {
      console.warn('gimbal: WebGL setup failed', err);
      return false;
    }
  };

  if (!setup()) { stage.classList.add('no-gl'); return; }

  /* ======================================================================
     Materials (linear color, roughness) and metalness
     ====================================================================== */
  const lin = (hex) => [0, 2, 4].map((i) => Math.pow(parseInt(hex.slice(1 + i, 3 + i), 16) / 255, 2.2));
  const BASE = new Float32Array([
    ...lin('#C9CBD1'), .36,  // rings: satin anodized aluminum
    ...lin('#5D6068'), .3,   // steel pins and hubs
    ...lin('#D9DBE0'), .2,   // rotor: polished
    ...lin('#2A2B2F'), .5,   // stand: graphite
  ]);
  const METAL = new Float32Array([.82, 1, 1, .6]);
  const ACCENT = lin('#5B93FF');

  /* ======================================================================
     State: four joints on springs, a camera on springs, tints on springs
     ====================================================================== */
  // [yaw, pitch, roll, rotor, camera azimuth, camera elevation] in degrees.
  const POSES = {
    hero: [-34, 24, 22, 0, 16, 11],
    work: [38, -36, 70, 60, 6, 15],
    honors: [120, 18, -26, 120, 22, 9],
    notes: [176, 54, 100, 180, 2, 18],
    coursework: [236, -16, 160, 240, 16, 12],
    contact: [360, 90, 270, 300, -20, 9],
  };
  const LOCKED = [0, 90, 90, 0];

  const spring = (k, ratio = 1) => ({ k, c: 2 * Math.sqrt(k) * ratio, q: 0, v: 0, goal: 0 });
  const joints = [
    { ...spring(34), fr: 1.5, period: TAU, max: 22 },  // outer, heaviest
    { ...spring(48), fr: 1.7, period: TAU, max: 26 },
    { ...spring(66), fr: 1.9, period: TAU, max: 30 },
    { ...spring(80), fr: .42, period: TAU / 6, max: 70 }, // the rotor coasts for a while
  ].map((j) => ({ ...j, pose: 0, off: 0, mode: 'spring', wait: 0, est: 0 }));
  const cam = { az: spring(22), el: spring(22) };
  const orbit = { az: spring(9), el: spring(9) };
  const tint = [spring(70), spring(70), spring(70), spring(70)];
  const hover = [spring(120), spring(120), spring(120), spring(120)];

  let focus = Number(document.documentElement.dataset.build ?? 0);
  let hovered = -1;
  let section = 0;

  /* ---------- scroll -> pose ---------- */
  let anchors = [];
  const measure = () => {
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    anchors = [...document.querySelectorAll('[data-pose]')].map((el) => {
      const r = el.getBoundingClientRect();
      const center = r.top + window.scrollY + r.height / 2 - window.innerHeight / 2;
      return { y: Math.min(Math.max(center, 0), max), pose: POSES[el.dataset.pose] };
    });
    anchors[0].y = 0;
  };
  const smooth = (t) => { t = Math.min(1, Math.max(0, (t - .12) / .76)); return t * t * (3 - 2 * t); };
  const poseAt = (y) => {
    if (reduced.matches) return { pose: anchors[0].pose, index: 0 };
    if (y <= anchors[0].y) return { pose: anchors[0].pose, index: 0 };
    for (let i = 0; i < anchors.length - 1; i++) {
      const a = anchors[i], b = anchors[i + 1];
      if (y < b.y && b.y > a.y) {
        const t = (y - a.y) / (b.y - a.y);
        const e = smooth(t);
        return { pose: a.pose.map((v, k) => v + (b.pose[k] - v) * e), index: t < .5 ? i : i + 1 };
      }
    }
    return { pose: anchors[anchors.length - 1].pose, index: anchors.length - 1 };
  };
  const applyScroll = () => {
    const { pose, index } = poseAt(window.scrollY);
    joints.forEach((j, i) => { j.pose = pose[i] * DEG; });
    cam.az.goal = pose[4] * DEG;
    cam.el.goal = pose[5] * DEG;
    if (index !== section) {
      section = index;
      // A new section: whatever the visitor spun settles back into the composition.
      joints.forEach((j) => { if (j.mode === 'spring') j.off = Math.round(j.off / j.period) * j.period; });
    }
  };

  /* ---------- the start: rings begin folded flat and open up ---------- */
  measure();
  applyScroll();
  {
    const now = performance.now();
    const motion = !reduced.matches;
    joints.forEach((j, i) => {
      j.q = motion ? LOCKED[i] * DEG : j.pose;
      j.wait = motion ? now + 250 + i * 140 : 0;
    });
    cam.az.q = cam.az.goal; cam.el.q = cam.el.goal;
    tint.forEach((t, i) => { t.q = t.goal = i === focus ? 1 : 0; });
  }

  /* ======================================================================
     Matrices for the current state
     ====================================================================== */
  const FOV = 26 * DEG;
  const view = { W: 1, H: 1, css: [1, 1], dpr: 1, VP: M.id(), eye: [0, 0, 8], dist: 8, ppu: 100 };
  const body = new Array(5);

  const pose = () => {
    const q = joints.map((j) => j.q);
    body[0] = M.id();
    body[1] = M.ry(q[0]);
    body[2] = M.mul(body[1], M.rx(q[1]));
    body[3] = M.mul(body[2], M.rz(q[2]));
    body[4] = M.mul(body[3], M.ry(q[3]));

    // Fit the object between the header (top) and the readout (bottom), and
    // keep the light pool inside the canvas sideways.
    const [cw, ch] = view.css;
    const aspect = cw / ch;
    const top = wide.matches ? 74 : 10, bottom = wide.matches ? 116 : 92;
    const avail = Math.max(140, ch - top - bottom);
    const hf = 2 * Math.atan(Math.tan(FOV / 2) * aspect);
    const dist = Math.max(ch * 1.4 / (avail * Math.tan(FOV / 2)), 1.8 / Math.tan(hf / 2));
    const shift = (ch / 2 - (top + avail / 2)) / ch * 2; // lens shift, in clip space
    const az = cam.az.q + orbit.az.q, el = cam.el.q + orbit.el.q;
    const tgt = [0, -.16, 0];
    const eye = add(tgt, [dist * Math.sin(az) * Math.cos(el), dist * Math.sin(el), dist * Math.cos(az) * Math.cos(el)]);
    view.eye = eye;
    view.dist = dist;
    view.VP = M.mul(M.t(0, shift, 0), M.mul(M.persp(FOV, aspect, .1, 40), M.look(eye, tgt, [0, 1, 0])));
    view.ppu = ch / (2 * dist * Math.tan(FOV / 2));
  };

  // World axis each joint turns about. All of them pass through the origin.
  const axisOf = (i) => [
    [0, 1, 0],
    M.dir(body[1], [1, 0, 0]),
    M.dir(body[2], [0, 0, 1]),
    M.dir(body[3], [0, 1, 0]),
  ][i];

  /* ======================================================================
     Render
     ====================================================================== */
  const SHADOW_VP = M.mul(M.ortho(-SPAN, SPAN, -SPAN, SPAN, .1, 20), M.look([0, 8, 0], [0, 0, 0], [0, 0, -1]));

  const render = () => {
    const { main, floor, sil, blur, bodies, floorVao, emptyVao, a, b } = res;
    pose();

    // 1. Shadow: a top-down silhouette, blurred twice.
    gl.bindFramebuffer(gl.FRAMEBUFFER, a.fb);
    gl.viewport(0, 0, SHADOW, SHADOW);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.MAX);
    gl.useProgram(sil.p);
    gl.uniformMatrix4fv(sil.u.uVP, false, SHADOW_VP);
    gl.uniform1f(sil.u.uFloor, FLOOR);
    bodies.forEach((m, i) => {
      gl.uniformMatrix4fv(sil.u.uModel, false, body[i]);
      gl.bindVertexArray(m.vao);
      gl.drawElements(gl.TRIANGLES, m.count, gl.UNSIGNED_INT, 0);
    });
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.BLEND);
    gl.useProgram(blur.p);
    gl.uniform1f(blur.u.uSize, SHADOW);
    gl.uniform1i(blur.u.uTex, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(emptyVao);
    for (const [src, dst, dir] of [[a, b, [1, 0]], [b, a, [0, 1]], [a, b, [1, 0]], [b, a, [0, 1]]]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
      gl.bindTexture(gl.TEXTURE_2D, src.tex);
      gl.uniform2f(blur.u.uStep, dir[0] * 1.6 / SHADOW, dir[1] * 1.6 / SHADOW);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // 2. The scene.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, view.W, view.H);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(floor.p);
    gl.uniformMatrix4fv(floor.u.uVP, false, view.VP);
    gl.uniform1f(floor.u.uSpan, SPAN);
    gl.uniform3f(floor.u.uPool, .07, .075, .085);
    gl.uniform1i(floor.u.uShadow, 0);
    gl.bindTexture(gl.TEXTURE_2D, a.tex);
    gl.bindVertexArray(floorVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.BLEND);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.useProgram(main.p);
    gl.uniformMatrix4fv(main.u.uVP, false, view.VP);
    gl.uniform3fv(main.u.uCam, view.eye);
    gl.uniform4fv(main.u.uBase, BASE);
    gl.uniform1fv(main.u.uMetal, METAL);
    gl.uniform3fv(main.u.uTint, ACCENT);
    gl.uniform1f(main.u.uNear, view.dist - 1.2);
    gl.uniform1f(main.u.uFar, view.dist + 1.4);
    gl.uniform1f(main.u.uExposure, 1.05);
    bodies.forEach((m, i) => {
      const t = i > 0 ? tint[i - 1].q : 0;
      const h = i > 0 ? hover[i - 1].q : 0;
      gl.uniformMatrix4fv(main.u.uModel, false, body[i]);
      gl.uniform1f(main.u.uTintAmt, Math.max(0, Math.min(1, t)) * .92);
      gl.uniform1f(main.u.uHover, Math.max(0, h));
      gl.bindVertexArray(m.vao);
      gl.drawElements(gl.TRIANGLES, m.count, gl.UNSIGNED_INT, 0);
    });
    gl.bindVertexArray(null);
  };

  /* ======================================================================
     Readout: yaw, pitch, roll, and gimbal lock
     ====================================================================== */
  const fmt = (rad) => {
    let d = (rad / DEG) % 360;
    if (d > 180) d -= 360;
    if (d <= -180) d += 360;
    if (Math.abs(d) < .05) d = 0;
    return `${d.toFixed(1).replace('-', '−')}°`.padStart(7, ' ');
  };
  const shown = ['', '', ''];
  let locked = false;
  const updateReadout = () => {
    const vals = [fmt(joints[0].q), fmt(joints[1].q), fmt(joints[2].q)];
    [ui.yaw, ui.pitch, ui.roll].forEach((el, i) => {
      if (el && vals[i] !== shown[i]) { el.textContent = vals[i]; shown[i] = vals[i]; }
    });
    const nowLocked = Math.abs(Math.cos(joints[1].q)) < .035;
    if (nowLocked !== locked) { locked = nowLocked; stage.classList.toggle('is-locked', locked); }
  };

  /* ======================================================================
     Physics step
     ====================================================================== */
  const stepSpring = (s, goal, h) => {
    const acc = -s.k * (s.q - goal) - s.c * s.v;
    s.v += acc * h;
    s.q += s.v * h;
  };
  const resting = (s, goal, eps = 1e-4) => Math.abs(s.q - goal) < eps && Math.abs(s.v) < eps * 10;

  const step = (dt, now) => {
    const H = 1 / 240;
    let left = Math.min(dt, 1 / 15);
    while (left > 1e-6) {
      const h = Math.min(H, left);
      left -= h;
      joints.forEach((j, i) => {
        if (j.mode === 'drag') return;
        if (j.mode === 'coast') {
          j.v *= Math.exp(-j.fr * h);
          j.q += j.v * h;
          if (Math.abs(j.v) < .3) { j.mode = 'spring'; j.off = j.q - j.pose; }
          return;
        }
        j.goal = now < j.wait ? LOCKED[i] * DEG : j.pose + j.off;
        stepSpring(j, j.goal, h);
      });
      stepSpring(cam.az, cam.az.goal, h);
      stepSpring(cam.el, cam.el.goal, h);
      if (!drag || drag.kind !== 'orbit') { stepSpring(orbit.az, 0, h); stepSpring(orbit.el, 0, h); }
      tint.forEach((t, i) => { t.goal = i === focus ? 1 : 0; stepSpring(t, t.goal, h); });
      hover.forEach((t, i) => { t.goal = i === hovered || (drag && drag.joint === i) ? 1 : 0; stepSpring(t, t.goal, h); });
    }
    if (drag) return true;
    if (joints.some((j) => j.mode !== 'spring' || now < j.wait || !resting(j, j.goal))) return true;
    if (!resting(cam.az, cam.az.goal) || !resting(cam.el, cam.el.goal)) return true;
    if (!resting(orbit.az, 0) || !resting(orbit.el, 0)) return true;
    if (tint.some((t) => !resting(t, t.goal, 1e-3)) || hover.some((t) => !resting(t, t.goal, 1e-3))) return true;
    return false;
  };

  /* ======================================================================
     Loop: runs only while something moves, the stage is visible and the
     tab is in front.
     ====================================================================== */
  let raf = 0;
  let last = 0;
  let onscreen = true;
  let lost = false;
  let ready = false;

  const frame = (now) => {
    raf = 0;
    if (lost) return;
    const dt = Math.min((now - last) / 1000, 1 / 15);
    last = now;
    const moving = step(dt, now);
    render();
    updateReadout();
    if (!ready) { ready = true; stage.classList.add('is-ready'); }
    if (moving && onscreen && !document.hidden) raf = requestAnimationFrame(frame);
  };
  const wake = () => {
    if (raf || lost || !onscreen || document.hidden) return;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  };

  /* ---------- size ---------- */
  const resize = () => {
    const r = canvas.getBoundingClientRect();
    const cw = Math.max(1, r.width), ch = Math.max(1, r.height);
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (cw * ch * dpr * dpr > 3.4e6) dpr = Math.sqrt(3.4e6 / (cw * ch));
    view.css = [cw, ch];
    view.dpr = dpr;
    view.W = Math.round(cw * dpr);
    view.H = Math.round(ch * dpr);
    if (canvas.width !== view.W || canvas.height !== view.H) {
      canvas.width = view.W;
      canvas.height = view.H;
    }
    measure();
    applyScroll();
    // Draw right away so a resize never shows a stretched frame.
    if (!lost) { pose(); render(); }
    wake();
  };
  new ResizeObserver(resize).observe(canvas);
  window.addEventListener('load', () => { measure(); applyScroll(); wake(); });

  window.addEventListener('scroll', () => { applyScroll(); wake(); }, { passive: true });

  new IntersectionObserver(([entry]) => {
    onscreen = entry.isIntersecting;
    if (onscreen) wake();
  }).observe(stage.querySelector('.stage-pin'));
  document.addEventListener('visibilitychange', wake);

  /* ---------- the word drum lights the matching part ---------- */
  // software -> outer ring, ML systems -> middle, AI tools -> inner, robots -> rotor
  document.addEventListener('rt:build', (e) => {
    const index = e.detail.index;
    if (index === focus) return;
    focus = index;
    if (index >= 0 && !reduced.matches) {
      const j = joints[index];
      if (j.mode === 'spring') {
        if (index === 3) j.off += TAU / 3; // the rotor turns a third
        else j.v += index === 1 ? -2.4 : 2.4; // a ring nods on its axis
      }
    }
    wake();
  });

  /* ======================================================================
     Picking and dragging
     ====================================================================== */
  const project = (p) => {
    const m = view.VP;
    const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
    const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
    const z = m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14];
    const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
    return [(x / w * .5 + .5) * view.css[0], (1 - (y / w * .5 + .5)) * view.css[1], z / w];
  };
  // Center line of each ring in its own frame, and the rotor's rim.
  const RING = [
    (t) => [R1 * Math.cos(t), R1 * Math.sin(t), 0],
    (t) => [R2 * Math.cos(t), 0, R2 * Math.sin(t)],
    (t) => [0, R3 * Math.cos(t), R3 * Math.sin(t)],
    (t) => [ROTOR * Math.cos(t), 0, ROTOR * Math.sin(t)],
  ];

  const pick = (px, py) => {
    pose();
    let best = null;
    for (let i = 0; i < 4; i++) {
      const N = i === 3 ? 40 : 84;
      let prev = null, bestD = Infinity, bestZ = 0, bestW = null;
      const poly = [];
      for (let s = 0; s <= N; s++) {
        const w = M.pt(body[i + 1], RING[i](s / N * TAU));
        const sp = project(w);
        poly.push(sp);
        if (prev) {
          const ax = prev.sp[0], ay = prev.sp[1], bx = sp[0] - ax, by = sp[1] - ay;
          const len = bx * bx + by * by || 1;
          const u = Math.max(0, Math.min(1, ((px - ax) * bx + (py - ay) * by) / len));
          const d = Math.hypot(px - ax - bx * u, py - ay - by * u);
          if (d < bestD) { bestD = d; bestZ = prev.sp[2] + (sp[2] - prev.sp[2]) * u; bestW = add(prev.w, scale(sub(w, prev.w), u)); }
        }
        prev = { w, sp };
      }
      if (i < 3) {
        const tol = Math.max(13, (BAND[i].w * .5 + .025) * view.ppu);
        if (bestD < tol && (!best || bestZ < best.z)) best = { joint: i, z: bestZ, w: bestW };
      } else {
        // inside the rotor's projected disc?
        let inside = false;
        for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
          if ((poly[a][1] > py) !== (poly[b][1] > py) && px < (poly[b][0] - poly[a][0]) * (py - poly[a][1]) / (poly[b][1] - poly[a][1]) + poly[a][0]) inside = !inside;
        }
        const cz = project(M.pt(body[4], [0, 0, 0]))[2];
        if ((inside || bestD < 10) && (!best || cz < best.z)) best = { joint: 3, z: cz, w: bestW };
      }
    }
    if (best) best.local = M.tdir(body[best.joint + 1], best.w);
    return best;
  };

  let drag = null;
  const local = (e) => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  // Turn a joint so its grabbed point follows the pointer (a damped
  // least-squares step along the point's screen-space tangent).
  const follow = (px, py) => {
    const j = joints[drag.joint];
    for (let it = 0; it < 3; it++) {
      pose();
      const w = M.pt(body[drag.joint + 1], drag.local);
      const dp = cross(axisOf(drag.joint), w);
      const s0 = project(w), s1 = project(add(w, scale(dp, 1e-3)));
      const jx = (s1[0] - s0[0]) / 1e-3, jy = (s1[1] - s0[1]) / 1e-3;
      const rx = px - s0[0], ry = py - s0[1];
      const dq = (rx * jx + ry * jy) / (jx * jx + jy * jy + 2500);
      j.q += Math.max(-.5, Math.min(.5, dq));
    }
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const [px, py] = local(e);
    const hit = pick(px, py);
    if (hit) {
      const j = joints[hit.joint];
      j.mode = 'drag';
      j.v = 0;
      j.est = 0;
      j.wait = 0;
      drag = { kind: 'joint', joint: hit.joint, local: hit.local, t: e.timeStamp, q: j.q, moved: 0, x: px, y: py };
    } else if (e.pointerType === 'mouse') {
      drag = { kind: 'orbit', x: px, y: py, az: orbit.az.q, el: orbit.el.q };
    } else {
      return;
    }
    canvas.setPointerCapture(e.pointerId);
    wake();
  });

  // On touch, a finger that lands on a ring holds the page still; anywhere
  // else it scrolls as usual.
  canvas.addEventListener('touchstart', (e) => { if (drag && drag.kind === 'joint') e.preventDefault(); }, { passive: false });
  canvas.addEventListener('touchmove', (e) => { if (drag && drag.kind === 'joint') e.preventDefault(); }, { passive: false });

  let hoverFrame = 0;
  canvas.addEventListener('pointermove', (e) => {
    const [px, py] = local(e);
    if (drag && drag.kind === 'joint') {
      const j = joints[drag.joint];
      const before = j.q;
      follow(px, py);
      const dt = Math.max(.004, (e.timeStamp - drag.t) / 1000);
      j.est = j.est * .55 + ((j.q - before) / dt) * .45;
      drag.t = e.timeStamp;
      drag.moved += Math.hypot(px - drag.x, py - drag.y);
      drag.x = px; drag.y = py;
      wake();
    } else if (drag && drag.kind === 'orbit') {
      orbit.az.q = Math.max(-1.1, Math.min(1.1, drag.az - (px - drag.x) * .006));
      orbit.el.q = Math.max(-.12, Math.min(.42, drag.el + (py - drag.y) * .004));
      orbit.az.v = orbit.el.v = 0;
      wake();
    } else if (e.pointerType === 'mouse' && !hoverFrame) {
      hoverFrame = requestAnimationFrame(() => {
        hoverFrame = 0;
        const hit = pick(px, py);
        const next = hit ? hit.joint : -1;
        if (next !== hovered) { hovered = next; wake(); }
      });
    }
  });

  const release = (e) => {
    if (!drag) return;
    if (drag.kind === 'joint') {
      const j = joints[drag.joint];
      const stale = e.timeStamp - drag.t > 90;
      const v = stale || reduced.matches ? 0 : Math.max(-j.max, Math.min(j.max, j.est));
      if (drag.moved < 4 && !reduced.matches) {
        // A tap with no drag gives the part a small push.
        j.mode = 'coast';
        j.v = drag.joint === 3 ? 14 : 3.2;
      } else {
        j.mode = 'coast';
        j.v = v;
      }
    }
    drag = null;
    if (canvas.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    wake();
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('pointerleave', () => { if (!drag && hovered !== -1) { hovered = -1; wake(); } });

  /* ---------- keyboard and mouse: give it a spin ---------- */
  ui.spin?.addEventListener('click', () => {
    const kicks = [5.5, -7.5, 9.5, 42];
    joints.forEach((j, i) => {
      j.wait = 0;
      if (reduced.matches) { j.mode = 'spring'; j.off += (i % 2 ? -1 : 1) * Math.PI / 2; return; }
      j.mode = 'coast';
      j.v += kicks[i] * (.8 + Math.random() * .45);
    });
    wake();
  });

  reduced.addEventListener('change', () => { measure(); applyScroll(); wake(); });

  /* ---------- context loss ---------- */
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    lost = true;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  });
  canvas.addEventListener('webglcontextrestored', () => {
    if (!setup()) { stage.classList.add('no-gl'); return; }
    lost = false;
    resize();
  });

  resize();
})();
