// A recorded MuJoCo clip: per-arm joint positions, block poses and the
// fingertip point, sampled at a fixed rate and played back as a loop.

export class Clip {
  constructor(data) {
    this.name = data.name;
    this.fps = data.fps;
    this.n = data.frames;
    this.duration = this.n / this.fps;
    this.meta = data;
    this.q = data.q.map((a) => Float32Array.from(a));
    this.obj = data.obj.map((a) => Float32Array.from(a));
    this.tcp = data.tcp.map((a) => Float32Array.from(a));
    this.moves = data.moves.map((spans) => Clip.joinSeam(spans, this.n));
    // For each arm and frame: which move (if any) is under way.
    this.moveAt = this.moves.map((spans) => {
      const at = new Int16Array(this.n).fill(-1);
      spans.forEach(([a, b], k) => {
        for (let f = a; f <= b; f++) at[f % this.n] = k;
      });
      return at;
    });
  }

  // A move that runs off the end of the loop and continues at frame 0 is one
  // move. Re-express it with frame numbers past n so it stays continuous.
  static joinSeam(spans, n) {
    const s = spans.map((x) => x.slice());
    if (s.length > 1 && s[0][0] === 0 && s[s.length - 1][1] === n - 1) {
      const first = s.shift();
      s[s.length - 1][1] = n + first[1];
    }
    return s;
  }

  // Fractional frame for a time in seconds.
  at(t) {
    const f = (t * this.fps) % this.n;
    return f < 0 ? f + this.n : f;
  }

  // Interpolated arm state into `out` (length 9).
  armState(arm, f, out) {
    const n = this.n;
    const i0 = Math.floor(f) % n;
    const i1 = (i0 + 1) % n;
    const a = f - Math.floor(f);
    const q = this.q[arm];
    for (let k = 0; k < 9; k++) out[k] = q[i0 * 9 + k] * (1 - a) + q[i1 * 9 + k] * a;
    return out;
  }

  // Interpolated block pose: out = [x, y, z, w, qx, qy, qz] in MuJoCo order.
  objState(j, f, out) {
    const n = this.n;
    const i0 = Math.floor(f) % n;
    const i1 = (i0 + 1) % n;
    const a = f - Math.floor(f);
    const o = this.obj[j];
    let dot = 0;
    for (let k = 3; k < 7; k++) dot += o[i0 * 7 + k] * o[i1 * 7 + k];
    const sign = dot < 0 ? -1 : 1;
    for (let k = 0; k < 7; k++) {
      const b = k < 3 ? o[i1 * 7 + k] : sign * o[i1 * 7 + k];
      out[k] = o[i0 * 7 + k] * (1 - a) + b * a;
    }
    const len = Math.hypot(out[3], out[4], out[5], out[6]) || 1;
    for (let k = 3; k < 7; k++) out[k] /= len;
    return out;
  }

  tcpAt(arm, frame, out) {
    const i = (frame % this.n) * 3;
    out[0] = this.tcp[arm][i];
    out[1] = this.tcp[arm][i + 1];
    out[2] = this.tcp[arm][i + 2];
    return out;
  }
}
