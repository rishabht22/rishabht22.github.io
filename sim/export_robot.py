"""Export the menagerie Panda for the website.

Writes sim/out/panda-raw.glb (one node per body, meshes in body frames,
colours baked into vertex colours) and <site>/assets/robot/panda.json
(the kinematic tree the browser uses for forward kinematics), where <site> is
$SITE (default test6).
Compress the GLB afterwards with build_assets.sh.
"""
from __future__ import annotations

import json
import os
import xml.etree.ElementTree as ET

import fast_simplification
import mujoco
import numpy as np
import trimesh

from panda import MENAGERIE, PANDA_XML, ROOT, TCP_OFFSET, panda_spec, require_menagerie

OUT = ROOT / "out"
REDUCTION = 0.62  # fraction of triangles removed from each larger part
SITE = ROOT.parent / os.environ.get("SITE", "test6") / "assets" / "robot"

# Panda materials mapped onto the site palette (sRGB hex). The tiny light_blue
# and green status parts on link6 both become the accent blue.
TONES = {
    "white": "#E2E2E6",
    "off_white": "#C9C9CF",
    "black": "#232326",
    "light_blue": "#5B93FF",
    "green": "#5B93FF",
}


def srgb_to_linear(hex_: str) -> np.ndarray:
    c = np.array([int(hex_[i:i + 2], 16) / 255 for i in (1, 3, 5)])
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def visual_geoms() -> dict[str, list[tuple[str, str]]]:
    """body name -> [(mesh file, material)] read straight from panda.xml."""
    tree = ET.parse(PANDA_XML)
    out: dict[str, list[tuple[str, str]]] = {}
    for body in tree.iter("body"):
        for g in body.findall("geom"):
            if g.get("class") != "visual":
                continue
            mesh = g.get("mesh")
            out.setdefault(body.get("name"), []).append((f"{mesh}.obj", g.get("material")))
    return out


def build_glb() -> None:
    scene = trimesh.Scene()
    total = 0
    for body, geoms in visual_geoms().items():
        verts, faces, normals, colors = [], [], [], []
        offset = 0
        for file, material in geoms:
            m = trimesh.load(MENAGERIE / "assets" / file, process=False, force="mesh")
            # The OBJs repeat every position once per normal, which blocks
            # simplification. Weld by position, decimate, then split again
            # along creases so hard edges stay hard.
            m.merge_vertices(merge_tex=True, merge_norm=True)
            if len(m.faces) > 400:
                v, f = fast_simplification.simplify(
                    np.asarray(m.vertices, dtype=np.float32), np.asarray(m.faces), target_reduction=REDUCTION)
                m = trimesh.Trimesh(v, f, process=False)
            m = trimesh.graph.smooth_shade(m, angle=np.radians(34))
            rgb = np.round(srgb_to_linear(TONES[material]) * 255)
            verts.append(np.asarray(m.vertices))
            faces.append(np.asarray(m.faces) + offset)
            normals.append(np.asarray(m.vertex_normals))
            colors.append(np.tile(np.append(rgb, 255), (len(m.vertices), 1)))
            offset += len(m.vertices)
        merged = trimesh.Trimesh(vertices=np.vstack(verts), faces=np.vstack(faces),
                                 vertex_normals=np.vstack(normals), process=False)
        merged.visual = trimesh.visual.ColorVisuals(
            merged, vertex_colors=np.vstack(colors).astype(np.uint8))
        assert "vertex_normals" in merged._cache.cache or merged.vertex_normals is not None
        total += len(merged.faces)
        scene.add_geometry(merged, node_name=body, geom_name=body)
    OUT.mkdir(exist_ok=True)
    scene.export(OUT / "panda-raw.glb")
    print(f"panda-raw.glb: {total} triangles")


def build_kinematics() -> None:
    model = panda_spec().compile()
    bodies = []
    for i in range(1, model.nbody):
        b = model.body(i)
        entry = {
            "name": b.name,
            "parent": model.body(int(b.parentid[0])).name if b.parentid[0] > 0 else None,
            "pos": np.round(b.pos, 6).tolist(),
            "quat": np.round(b.quat, 7).tolist(),  # w x y z
        }
        if b.jntnum[0] > 0:
            j = model.joint(int(b.jntadr[0]))
            entry["joint"] = {
                "name": j.name,
                "type": ["free", "ball", "slide", "hinge"][int(j.type[0])],
                "axis": np.round(j.axis, 6).tolist(),
                "pos": np.round(j.pos, 6).tolist(),
                "range": np.round(j.range, 4).tolist(),
                "index": int(j.qposadr[0]),
            }
        bodies.append(entry)
    SITE.mkdir(parents=True, exist_ok=True)
    data = {
        "source": "MuJoCo Menagerie franka_emika_panda (Apache-2.0), exported with MuJoCo "
                  + mujoco.__version__,
        "units": "metres, radians, z up",
        "qpos": "7 arm joints then finger_joint1, finger_joint2",
        "tcp": {"body": "hand", "offset": [0, 0, TCP_OFFSET]},
        "bodies": bodies,
    }
    (SITE / "panda.json").write_text(json.dumps(data, separators=(",", ":")))
    print("panda.json:", len(bodies), "bodies")


if __name__ == "__main__":
    require_menagerie()
    build_glb()
    build_kinematics()
