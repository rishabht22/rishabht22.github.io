"""X-ray versions of robot meshes for /test6/: edges, scan rings and dots.

Every part of a model becomes three kinds of geometry, drawn additively in the
browser so overlapping detail glows brighter:
  edges  creases sharper than EDGE_DEG and open boundaries (the CAD outline)
  rings  slices through smooth shells every few millimetres (a scanner look);
         used for the Panda links, whose casings have almost no creases
  dots   random points on the surface (the grain the parts assemble from)

Positions are quantised to 16 bits inside each part's bounding box. Line
endpoints are shared through an index list.

    python xray.py              # panda, cupid, purple-emperor, after
    python xray.py panda

Inputs: the MuJoCo Menagerie Panda (see panda.py) and sim/out/<robot>.bin from
sim/web/dump-cad.mjs for the FTC robots. Output: test6/assets/xray/<name>.json
and .bin.
"""
from __future__ import annotations

import json
import struct
import sys

import numpy as np
import trimesh

from export_robot import visual_geoms
from panda import MENAGERIE, ROOT, require_menagerie

OUT = ROOT.parent / "test6" / "assets" / "xray"
RNG = np.random.default_rng(7)


# -- geometry -----------------------------------------------------------------------

def welded(v: np.ndarray, f: np.ndarray) -> trimesh.Trimesh:
    m = trimesh.Trimesh(v, f, process=False)
    m.merge_vertices(merge_tex=True, merge_norm=True)
    m.remove_unreferenced_vertices()
    return m


def crease_edges(m: trimesh.Trimesh, deg: float) -> np.ndarray:
    """(n, 2, 3) segments along creases and open boundaries."""
    if len(m.faces) < 2:
        return np.zeros((0, 2, 3))
    sharp = m.face_adjacency_edges[m.face_adjacency_angles > np.radians(deg)]
    e = np.sort(m.edges, axis=1)
    u, c = np.unique(e, axis=0, return_counts=True)
    edges = np.vstack([sharp, u[c == 1]])
    return m.vertices[edges]


def scan_rings(m: trimesh.Trimesh, step: float) -> np.ndarray:
    """Slice the surface with planes along its longest principal axis."""
    v = m.vertices - m.vertices.mean(0)
    axis = np.linalg.svd(v, full_matrices=False)[2][0]
    d = m.vertices @ axis
    heights = np.arange(d.min() + step / 2, d.max(), step)
    tri = d[m.faces]                     # (F, 3) signed distance along the axis
    P = m.vertices[m.faces]              # (F, 3, 3)
    segs = []
    for h in heights:
        s = tri - h
        hit = (s.min(1) < 0) & (s.max(1) > 0)
        if not hit.any():
            continue
        st, pt = s[hit], P[hit]
        pts = []
        for a, b in ((0, 1), (1, 2), (2, 0)):
            cross = (st[:, a] < 0) != (st[:, b] < 0)
            t = st[:, a] / np.where(cross, st[:, a] - st[:, b], 1)
            p = pt[:, a] + (pt[:, b] - pt[:, a]) * t[:, None]
            pts.append(np.where(cross[:, None], p, np.nan))
        pts = np.stack(pts, 1)           # (k, 3 edges, 3)
        ok = ~np.isnan(pts[:, :, 0])
        two = ok.sum(1) == 2
        a = np.array([row[mask][:2] for row, mask in zip(pts[two], ok[two])])
        if len(a):
            segs.append(a)
    return np.vstack(segs) if segs else np.zeros((0, 2, 3))


def surface_dots(m: trimesh.Trimesh, n: int) -> np.ndarray:
    if n <= 0 or m.area <= 0:
        return np.zeros((0, 3))
    pts, _ = trimesh.sample.sample_surface(m, n, seed=int(RNG.integers(1 << 30)))
    return np.asarray(pts)


def thin(segs: np.ndarray, budget: int, min_len: float = 0.0) -> np.ndarray:
    """Drop the shortest crumbs, then sample down to budget favouring long edges."""
    length = np.linalg.norm(segs[:, 0] - segs[:, 1], axis=1)
    segs, length = segs[length > min_len], length[length > min_len]
    if len(segs) <= budget:
        return segs
    p = np.sqrt(length)
    keep = RNG.choice(len(segs), budget, replace=False, p=p / p.sum())
    return segs[np.sort(keep)]


# -- packing ------------------------------------------------------------------------

class Packer:
    def __init__(self):
        self.buf = bytearray()
        self.parts = []

    def _align(self, n: int) -> None:
        self.buf.extend(b"\0" * (-len(self.buf) % n))

    def add(self, name: str, segs: np.ndarray, dots: np.ndarray) -> None:
        # Shuffled, so drawing only the first k of either is an even thinning
        # (the browser does that for distant models).
        segs = segs[RNG.permutation(len(segs))]
        dots = dots[RNG.permutation(len(dots))] if len(dots) else dots
        allp = np.vstack([segs.reshape(-1, 3), dots]) if len(dots) else segs.reshape(-1, 3)
        lo = allp.min(0)
        ext = np.maximum(allp.max(0) - lo, 1e-6)
        q = lambda p: np.round((p - lo) / ext * 65535).astype(np.uint16)
        part = {"name": name, "min": np.round(lo, 6).tolist(), "size": np.round(ext, 6).tolist()}
        if len(segs):
            ends = q(segs.reshape(-1, 3))
            uniq, inv = np.unique(ends, axis=0, return_inverse=True)
            inv = inv.reshape(-1, 2)
            inv = inv[inv[:, 0] != inv[:, 1]]          # collapsed by quantisation
            self._align(4)
            part["lineVerts"] = [len(self.buf), len(uniq)]
            self.buf.extend(uniq.tobytes())
            wide = len(uniq) > 65535
            self._align(4)
            part["lineIndex"] = [len(self.buf), inv.size, 4 if wide else 2]
            self.buf.extend(inv.astype(np.uint32 if wide else np.uint16).tobytes())
        if len(dots):
            self._align(4)
            part["dots"] = [len(self.buf), len(dots)]
            self.buf.extend(q(dots).tobytes())
        self.parts.append(part)

    def write(self, name: str, meta: dict) -> None:
        OUT.mkdir(parents=True, exist_ok=True)
        (OUT / f"{name}.bin").write_bytes(bytes(self.buf))
        (OUT / f"{name}.json").write_text(json.dumps({**meta, "parts": self.parts}, separators=(",", ":")))
        lines = sum(p.get("lineIndex", [0, 0])[1] // 2 for p in self.parts)
        dots = sum(p.get("dots", [0, 0])[1] for p in self.parts)
        print(f"{name}: {len(self.parts)} parts, {lines:,} lines, {dots:,} dots, {len(self.buf) / 1024:.0f} KB")


# -- models -------------------------------------------------------------------------

def panda() -> None:
    """One part per Panda body, in that body's frame (MuJoCo z-up)."""
    require_menagerie()
    pk = Packer()
    DOTS_PER_M2 = 34000
    for body, geoms in visual_geoms().items():
        segs, dots = [], []
        for file, _ in geoms:
            raw = trimesh.load(MENAGERIE / "assets" / file, process=False, force="mesh")
            m = welded(np.asarray(raw.vertices), np.asarray(raw.faces))
            segs.append(crease_edges(m, 38))
            if m.area > 0.004:   # casings; skip screws, LEDs and other small parts
                segs.append(scan_rings(m, 0.014))
            dots.append(surface_dots(m, int(m.area * DOTS_PER_M2)))
        segs = thin(np.vstack(segs), 5200, min_len=0.0012)
        pk.add(body, segs, np.vstack(dots))
    pk.write("panda", {"name": "panda", "frame": "mujoco-body", "source":
                       "MuJoCo Menagerie franka_emika_panda (Apache-2.0)"})


def cad(name: str, budget_lines: int, budget_dots: int, edge_deg: float = 32) -> None:
    """A static CAD robot from sim/out/<name>.bin, centred on x/z, floor at y = 0."""
    meta = json.loads((ROOT / "out" / f"{name}.json").read_text())
    raw = (ROOT / "out" / f"{name}.bin").read_bytes()
    off = 0
    meshes = []
    for p in meta["parts"]:
        v = np.frombuffer(raw, np.float32, p["vertices"] * 3, off).reshape(-1, 3).astype(np.float64)
        off += p["vertices"] * 12
        f = np.frombuffer(raw, np.uint32, p["triangles"] * 3, off).reshape(-1, 3).astype(np.int64)
        off += p["triangles"] * 12
        meshes.append((v, f))
    lo = np.min([v.min(0) for v, _ in meshes], 0)
    hi = np.max([v.max(0) for v, _ in meshes], 0)
    shift = np.array([-(lo[0] + hi[0]) / 2, -lo[1], -(lo[2] + hi[2]) / 2])
    segs, dots, areas = [], [], []
    for v, f in meshes:
        m = welded(v + shift, f)
        segs.append(crease_edges(m, edge_deg))
        areas.append(m.area)
        dots.append(m)
    total = sum(areas)
    dot_pts = [surface_dots(m, int(budget_dots * a / total)) for m, a in zip(dots, areas)]
    segs = thin(np.vstack(segs), budget_lines, min_len=0.002)
    pk = Packer()
    pk.add(name, segs, np.vstack([d for d in dot_pts if len(d)]))
    size = (hi - lo).round(4).tolist()
    pk.write(name, {"name": name, "frame": "gltf-y-up", "size": size,
                    "source": f"Team CAD export ({meta['source']}), reduced to edges and dots"})


def after_episode() -> None:
    """The AFTER episode its project page features, as recorded telemetry.

    sc-494cd8812f4265: an AFTER policy on low-friction ground with reduced motor
    strength; the episode ends in a fall. Nothing here is re-simulated: it is
    the recorded base pose, foot contacts and terrain, cropped to the path."""
    src = ROOT.parent / "test6/projects/after/lab/data/replays/after-sc-494cd8812f4265.json"
    d = json.loads(src.read_text())
    fr, ter = d["frames"], d["terrain"]
    H = np.asarray(ter["heights"])           # heights[i][j] at x = i*res - size/2, y = j*res - size/2
    res, half = ter["res"], ter["size"] / 2
    P = np.array([f["pos"] for f in fr])
    pad = 1.4
    i0 = max(0, int((P[:, 0].min() - pad + half) / res)); i1 = min(len(H), int((P[:, 0].max() + pad + half) / res) + 2)
    j0 = max(0, int((P[:, 1].min() - pad + half) / res)); j1 = min(len(H), int((P[:, 1].max() + pad + half) / res) + 2)
    out = {
        "name": "after-ruins",
        "source": "AFTER project, MuJoCo CPU pilot, recorded episode sc-494cd8812f4265 "
                  "(method after, actuator strength + friction faults, fell)",
        "recorded": True,
        "t": [f["t"] for f in fr],
        "pos": np.round(P, 4).ravel().tolist(),
        "quat": np.round(np.array([f["quat"] for f in fr]), 4).ravel().tolist(),
        "feet": [f["feet"] for f in fr],
        "fell": bool(d["meta"]["fell"]),
        "terrain": {"x0": round(i0 * res - half, 4), "y0": round(j0 * res - half, 4), "res": res,
                    "heights": np.round(H[i0:i1, j0:j1], 4).tolist()},
    }
    path = ROOT.parent / "test6/assets/sim/after-ruins.json"
    path.write_text(json.dumps(out, separators=(",", ":")))
    print(f"after-ruins: {len(fr)} frames over {fr[-1]['t']:.2f} s, terrain {i1 - i0}x{j1 - j0}, "
          f"{path.stat().st_size / 1024:.0f} KB")


MODELS = {
    "panda": panda,
    "cupid": lambda: cad("cupid", 30000, 22000),
    "purple-emperor": lambda: cad("purple-emperor", 30000, 22000),
    "after": after_episode,
}

if __name__ == "__main__":
    for n in sys.argv[1:] or list(MODELS):
        MODELS[n]()
