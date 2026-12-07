// Puts the page's own HTML into the 3D world. Every station's panel is a real
// element (selectable text, working links, read in order by screen readers);
// this only gives it a CSS 3D transform so it hangs in the lab next to its
// subject. The maths is three.js's CSS3DRenderer, rewritten so the panels can
// stay where they are in the document instead of being moved into a renderer
// div of their own.
//
// A panel is anchored to its station's arrival shot: it faces that camera,
// sits beside the subject, and is scaled so its text is exactly 1:1 on screen
// when you arrive. Anywhere else it is just an object in the world, seen in
// perspective as you fly past.

import { Matrix4, PerspectiveCamera, Quaternion, Vector3 } from '../../vendor/three.js';

const HEADER = 64; // fixed header height plus a little air
// The caption and progress readout at the bottom: up to three caption lines
// plus the source line on wide screens, where the caption sits beside the
// panel; on phones the panel stops a little above it.
const FOOTER = 100;
const FOOTER_NARROW = 84;

const fmt = (x) => (Math.abs(x) < 1e-10 ? 0 : x);

function cameraCSS(m) {
  const e = m.elements;
  return `matrix3d(${fmt(e[0])},${fmt(-e[1])},${fmt(e[2])},${fmt(e[3])},${fmt(e[4])},${fmt(-e[5])},${fmt(e[6])},${fmt(e[7])},${fmt(e[8])},${fmt(-e[9])},${fmt(e[10])},${fmt(e[11])},${fmt(e[12])},${fmt(-e[13])},${fmt(e[14])},${fmt(e[15])})`;
}

function objectCSS(m) {
  const e = m.elements;
  return `translate(-50%,-50%) matrix3d(${fmt(e[0])},${fmt(e[1])},${fmt(e[2])},${fmt(e[3])},${fmt(-e[4])},${fmt(-e[5])},${fmt(-e[6])},${fmt(-e[7])},${fmt(e[8])},${fmt(e[9])},${fmt(e[10])},${fmt(e[11])},${fmt(e[12])},${fmt(e[13])},${fmt(e[14])},${fmt(e[15])})`;
}

const ray = new Vector3();
const fwd = new Vector3();
const tmp = new Vector3();

export class PanelLayer {
  // root: the element that becomes the 3D viewport (<main>). Its children are
  // wrapped, not reordered. panels: [{ el, station }] in document order.
  constructor(root, panels) {
    this.root = root;
    this.panels = panels.map((p) => ({
      ...p,
      matrix: new Matrix4(),
      center: new Vector3(),
      normal: new Vector3(),
      opacity: -1,
      style: '',
      hidden: false,
      height: 0,
    }));
    this.view = document.createElement('div');
    this.view.className = 'world-view';
    this.camera = document.createElement('div');
    this.camera.className = 'world-camera';
    this.view.append(this.camera);
    this.camera.append(...root.childNodes);
    root.append(this.view);
    this.cameraStyle = '';
    this.width = 0;
    this.height = 0;
    this.scratch = new PerspectiveCamera();
  }

  setSize(width, height) {
    this.width = width;
    this.height = height;
    for (const el of [this.view, this.camera]) {
      el.style.width = `${width}px`;
      el.style.height = `${height}px`;
    }
  }

  // Place panel i using its station's arrival shot (rig.arrive). Returns how
  // far past the bottom of the window it runs, in pixels and metres, so the
  // rig can slide down it while it is read.
  anchor(i, rig, { side = 'left', depth } = {}) {
    const p = this.panels[i];
    const cam = this.scratch;
    rig.arrive(p.station, cam);
    const { width: w, height: h } = this;
    const wide = rig.layout.wide;
    const pw = p.el.offsetWidth;
    const ph = p.el.offsetHeight;
    p.height = ph;
    const gutter = Math.max(20, Math.min(80, w * 0.052));

    let cx;
    let top;
    let overflow = 0;
    if (wide) {
      cx = side === 'center' ? w / 2 : side === 'right' ? w - gutter - pw / 2 : gutter + pw / 2;
      const room = h - HEADER - FOOTER;
      if (ph <= room) top = HEADER + (room - ph) * (side === 'center' ? 0.72 : 0.5);
      else {
        top = HEADER;
        overflow = ph - room;
      }
    } else {
      cx = w / 2;
      top = Math.round(h * (p.narrowTop ?? 0.5));
      const room = h - top - FOOTER_NARROW;
      if (ph > room) overflow = ph - room;
    }
    const cy = top + ph / 2;

    // A ray through that pixel, out to the subject's depth.
    cam.updateMatrixWorld();
    const d = depth ?? cam.position.distanceTo(tmp.fromArray(rig.keys[rig.ka[p.station]].target));
    ray.set((cx / w) * 2 - 1, 1 - (cy / h) * 2, 0.5).unproject(cam).sub(cam.position).normalize();
    cam.getWorldDirection(fwd);
    p.center.copy(cam.position).addScaledVector(ray, d / ray.dot(fwd));
    p.normal.copy(fwd).negate();
    // 1 CSS pixel = s metres at that depth.
    const s = d / (cam.projectionMatrix.elements[5] * h * 0.5);
    p.matrix.compose(p.center, cam.quaternion, new Vector3(s, s, s));
    p.scale = s;
    const style = objectCSS(p.matrix);
    if (style !== p.style) {
      p.el.style.transform = style;
      p.style = style;
    }
    return { px: overflow, metres: overflow * s };
  }

  render(camera) {
    const h = this.height;
    const f = camera.projectionMatrix.elements[5] * h * 0.5;
    const view = camera.view;
    let viewTransform = '';
    if (view?.enabled) viewTransform = `translate(${-view.offsetX}px,${-view.offsetY}px)`;
    const style = `${viewTransform} perspective(${f}px) translateZ(${f}px)${cameraCSS(camera.matrixWorldInverse)}translate(${this.width / 2}px,${h / 2}px)`;
    if (style !== this.cameraStyle) {
      this.camera.style.transform = style;
      this.cameraStyle = style;
    }
  }

  // Fade one panel; hides it outright when it is behind or right on top of
  // the camera, where a CSS 3D element would blow up to fill the screen.
  setOpacity(i, o, camera) {
    const p = this.panels[i];
    tmp.subVectors(p.center, camera.position);
    const ahead = -tmp.dot(p.normal); // > 0 when the panel faces us from in front
    const hidden = ahead < 0.35;
    if (hidden !== p.hidden) {
      p.el.style.visibility = hidden ? 'hidden' : '';
      p.hidden = hidden;
    }
    const q = Math.round(o * 100) / 100;
    if (q !== p.opacity) {
      p.el.style.opacity = q;
      p.el.classList.toggle('is-live', q > 0.45);
      p.opacity = q;
    }
  }
}

export { Quaternion };
