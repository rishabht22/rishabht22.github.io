"""Franka Panda helpers shared by the export and recording scripts.

Everything here works in MuJoCo's frame: z up, metres, radians.
"""
from __future__ import annotations

import pathlib

import mujoco
import numpy as np

ROOT = pathlib.Path(__file__).resolve().parent
MENAGERIE = ROOT / ".cache" / "menagerie" / "franka_emika_panda"
PANDA_XML = MENAGERIE / "panda.xml"

# Distance from the hand frame to the point between the fingertips.
TCP_OFFSET = 0.1034
# Franka's usual "ready" posture; also the null-space bias for IK.
READY = np.array([0.0, -0.785, 0.0, -2.356, 0.0, 1.571, 0.785])
ARM_BODIES = ["link0", "link1", "link2", "link3", "link4", "link5", "link6",
              "link7", "hand", "left_finger", "right_finger"]


def require_menagerie() -> None:
    if not PANDA_XML.exists():
        raise SystemExit(
            "Missing MuJoCo Menagerie. Run:\n"
            "  git clone --depth 1 --filter=blob:none --sparse "
            "https://github.com/google-deepmind/mujoco_menagerie.git sim/.cache/menagerie\n"
            "  git -C sim/.cache/menagerie sparse-checkout set franka_emika_panda")


def panda_spec() -> mujoco.MjSpec:
    """The menagerie Panda with a TCP site and gravity compensation."""
    require_menagerie()
    spec = mujoco.MjSpec.from_file(str(PANDA_XML))
    spec.body("hand").add_site(name="tcp", pos=[0, 0, TCP_OFFSET], size=[0.005, 0, 0])
    for name in ARM_BODIES:
        spec.body(name).gravcomp = 1.0
    return spec


def rz(yaw: float) -> np.ndarray:
    c, s = np.cos(yaw), np.sin(yaw)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1.0]])


def down(yaw: float) -> np.ndarray:
    """Rotation of a gripper pointing straight down, fingers closing along yaw + 90 deg."""
    return rz(yaw) @ np.diag([1.0, -1.0, -1.0])


class PandaIK:
    """Damped least-squares IK for one Panda whose base sits at the origin."""

    def __init__(self) -> None:
        self.model = panda_spec().compile()
        self.data = mujoco.MjData(self.model)
        self.site = self.model.site("tcp").id
        self.lo = self.model.jnt_range[:7, 0].copy()
        self.hi = self.model.jnt_range[:7, 1].copy()
        self.jp = np.zeros((3, self.model.nv))
        self.jr = np.zeros((3, self.model.nv))

    def fk(self, q: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        self.data.qpos[:7] = q
        mujoco.mj_kinematics(self.model, self.data)
        return (self.data.site_xpos[self.site].copy(),
                self.data.site_xmat[self.site].reshape(3, 3).copy())

    def solve(self, p: np.ndarray, R: np.ndarray, q0: np.ndarray,
              iters: int = 60, tol: float = 1e-5) -> np.ndarray:
        q = q0.copy()
        m, d = self.model, self.data
        lam = 0.02
        for _ in range(iters):
            d.qpos[:7] = q
            mujoco.mj_kinematics(m, d)
            mujoco.mj_comPos(m, d)
            x = d.site_xpos[self.site]
            Rc = d.site_xmat[self.site].reshape(3, 3)
            ep = p - x
            er = 0.5 * sum(np.cross(Rc[:, i], R[:, i]) for i in range(3))
            e = np.concatenate([ep, er * 0.6])
            if np.linalg.norm(e) < tol:
                break
            mujoco.mj_jacSite(m, d, self.jp, self.jr, self.site)
            J = np.vstack([self.jp[:, :7], self.jr[:, :7] * 0.6])
            JJt = J @ J.T + (lam ** 2) * np.eye(6)
            dq = J.T @ np.linalg.solve(JJt, e)
            # Pull gently toward the ready posture inside the null space.
            Jp = J.T @ np.linalg.solve(JJt, J)
            dq += (np.eye(7) - Jp) @ (0.08 * (READY - q))
            q = np.clip(q + dq, self.lo + 1e-3, self.hi - 1e-3)
        return q


def minjerk(s: float) -> float:
    s = min(max(s, 0.0), 1.0)
    return s * s * s * (10 - 15 * s + 6 * s * s)
